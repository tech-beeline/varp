/*
	Copyright 2026 VimpelCom PJSC

	Licensed under the Apache License, Version 2.0 (the "License");
	you may not use this file except in compliance with the License.
	You may obtain a copy of the License at

		http://www.apache.org/licenses/LICENSE-2.0

	Unless required by applicable law or agreed to in writing, software
	distributed under the License is distributed on an "AS IS" BASIS,
	WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
	See the License for the specific language governing permissions and
	limitations under the License.
*/

/**
 * Tech radar data used by the `technology` validation.
 *
 * The radar lives on the automation server, and only the extension host holds
 * the credentials, so the language server requests it over LSP and caches the
 * response. Validation never waits for the network: an unknown radar reports
 * nothing and loads in the background, and the next validation reads it from the
 * cache.
 */

import leven from 'leven';
import { HttpCache } from './http-cache';

/** Path of the tech radar on the automation server. */
export const TECH_RADAR_PATH = '/techradar/api/v1/tech';

/** Cache key; the cache instance is dedicated to the radar, so the value is arbitrary. */
export const TECH_RADAR_URL = 'archops://techradar/v1/tech';

/** The radar changes rarely, so a long TTL keeps the diagnostics off the network. */
export const TECH_RADAR_TTL = 10 * 60 * 1000;

/** Ring that marks a technology as not to be used for new work. */
const HOLD_RING = 'hold';

/** Ring that marks a technology as still being evaluated. */
const ASSESS_RING = 'assess';

/** A radar entry: the label as the radar spells it and its ring. */
export interface TechRadarEntry {
	label: string;
	ring: string;
}

/** Technology name (lowercased) to its radar entry. */
export type TechRadarRings = ReadonlyMap<string, TechRadarEntry>;

/** Minimal similarity for a fuzzy suggestion; below it the names are unrelated. */
const SUGGESTION_SIMILARITY = 0.75;

/**
 * Cached view of the tech radar. The instance is created by the dependency
 * container; the transport-specific cache is injected by the server entries.
 */
export class TechRadar {
	private cache?: HttpCache;

	public configure(cache: HttpCache): void {
		this.cache = cache;
	}

	/**
	 * Current rings, or `undefined` while the radar is unknown. Never blocks: a
	 * missing or stale cache entry schedules a background download.
	 */
	public current(): TechRadarRings | undefined {
		const text = this.cache?.readCachedOrLoadInBackground(TECH_RADAR_URL);
		return text === undefined ? undefined : parseRings(text);
	}

	/** Ring of a technology, matched case-insensitively. */
	public ringOf(technology: string): string | undefined {
		const name = technology.trim().toLowerCase();
		return name ? this.current()?.get(name)?.ring : undefined;
	}

	/** Whether the ring forbids new usage. */
	public isHold(ring: string | undefined): boolean {
		return ring !== undefined && ring.trim().toLowerCase() === HOLD_RING;
	}

	/** Whether the ring marks a technology as still being evaluated. */
	public isAssess(ring: string | undefined): boolean {
		return ring !== undefined && ring.trim().toLowerCase() === ASSESS_RING;
	}

	/** Waits for the radar to arrive; used for warm-up and by tests. */
	public async load(): Promise<void> {
		await this.cache?.readRemoteWithCache(TECH_RADAR_URL);
	}
}

/**
 * Nearest radar label for a technology the radar does not list, or `undefined`
 * when nothing is close enough.
 *
 * A radar label followed by extra words is treated as the same technology
 * (`PostgreSQL 14` → `PostgreSQL`), because version and edition suffixes are
 * common in the DSL. Otherwise the closest label by edit distance wins, as long
 * as the names are similar enough to be worth a hint.
 */
export function suggestTechnology(rings: TechRadarRings, name: string): string | undefined {
	const needle = name.trim().toLowerCase();
	if (!needle) return undefined;

	let prefix: TechRadarEntry | undefined;
	let nearest: { entry: TechRadarEntry; distance: number } | undefined;
	for (const entry of rings.values()) {
		const candidate = entry.label.toLowerCase();
		if (needle.startsWith(candidate + ' ') && (!prefix || candidate.length > prefix.label.length)) {
			prefix = entry;
		}
		const distance = leven(needle, candidate);
		if (!nearest || distance < nearest.distance) nearest = { entry, distance };
	}
	if (prefix) return prefix.label;
	if (!nearest) return undefined;

	const longest = Math.max(needle.length, nearest.entry.label.length);
	return 1 - nearest.distance / longest >= SUGGESTION_SIMILARITY ? nearest.entry.label : undefined;
}

/**
 * Parses the radar response into a label-to-ring map. The server returns a bare
 * array of technologies with `label` as the name and `ring.name` as the ring;
 * entries carrying a `deletedDate` have been removed from the radar and are
 * skipped. An object wrapping the array (`technologies`, `items`, `content`,
 * `data`) is accepted too, because the gateways in front of the API differ in
 * how they wrap lists. Returns `undefined` for anything that is not a radar.
 */
function parseRings(text: string): TechRadarRings | undefined {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return undefined;
	}
	const items = Array.isArray(data) ? data : wrappedItems(data);
	if (!items) return undefined;

	const rings = new Map<string, TechRadarEntry>();
	for (const item of items) {
		if (isDeleted(item)) continue;
		const name = technologyName(item);
		const ring = ringName(item);
		if (name && ring) rings.set(name.toLowerCase(), { label: name, ring });
	}
	return rings;
}

/** Whether the server marks the technology as deleted. */
function isDeleted(item: unknown): boolean {
	if (item === null || typeof item !== 'object') return false;
	const deleted = (item as Record<string, unknown>).deletedDate;
	return typeof deleted === 'string' && deleted.trim() !== '';
}

function wrappedItems(data: unknown): unknown[] | undefined {
	if (data === null || typeof data !== 'object') return undefined;
	for (const key of ['technologies', 'items', 'content', 'data']) {
		const value = (data as Record<string, unknown>)[key];
		if (Array.isArray(value)) return value;
	}
	return undefined;
}

function technologyName(item: unknown): string | undefined {
	if (item === null || typeof item !== 'object') return undefined;
	const label = (item as Record<string, unknown>).label;
	return typeof label === 'string' && label.trim() ? label.trim() : undefined;
}

function ringName(item: unknown): string | undefined {
	if (item === null || typeof item !== 'object') return undefined;
	const ring = (item as Record<string, unknown>).ring;
	if (typeof ring === 'string' && ring.trim()) return ring.trim();
	if (ring !== null && typeof ring === 'object') {
		const name = (ring as Record<string, unknown>).name;
		if (typeof name === 'string' && name.trim()) return name.trim();
	}
	return undefined;
}
