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

import { describe, it, expect, vi } from 'vitest';
import { HttpCache } from './http-cache';
import { TechRadar, suggestTechnology, type TechRadarEntry } from './c4-techradar';

const CACHE_TTL = 60_000;

function radarWith(text: string, ttl: number = CACHE_TTL) {
	const fetcher = vi.fn(async () => ({ text, response: { ok: true, status: 200 } }));
	const radar = new TechRadar();
	radar.configure(new HttpCache(fetcher, ttl));
	return { radar, fetcher };
}

const RADAR = JSON.stringify([
	{ label: 'Kafka', ring: { id: 1, name: 'Hold', order: 1 } },
	{ label: 'Java', ring: { id: 4, name: 'Adopt', order: 4 } }
]);

describe('TechRadar', () => {
	it('reports nothing on the first lookup and loads the radar in the background', async () => {
		const { radar, fetcher } = radarWith(RADAR);

		expect(radar.current()).toBeUndefined();
		await radar.load();

		expect(fetcher).toHaveBeenCalledTimes(1);
		expect(radar.current()?.get('kafka')?.ring).toBe('Hold');
	});

	it('matches technology names regardless of case and surrounding spaces', async () => {
		const { radar } = radarWith(RADAR);
		await radar.load();

		expect(radar.ringOf(' KAFKA ')).toBe('Hold');
		expect(radar.ringOf('java')).toBe('Adopt');
		expect(radar.ringOf('unknown')).toBeUndefined();
	});

	it('recognizes the hold ring only', async () => {
		const { radar } = radarWith(RADAR);
		await radar.load();

		expect(radar.isHold('HOLD')).toBe(true);
		expect(radar.isHold('Adopt')).toBe(false);
		expect(radar.isHold(undefined)).toBe(false);
	});

	it('recognizes the assess ring only', async () => {
		const { radar } = radarWith(RADAR);
		await radar.load();

		expect(radar.isAssess('ASSESS')).toBe(true);
		expect(radar.isAssess('Adopt')).toBe(false);
		expect(radar.isAssess(undefined)).toBe(false);
	});

	it('does not retry a failed download until the cache expires', async () => {
		const fetcher = vi.fn(async () => {
			throw new Error('ECONNRESET');
		});
		const radar = new TechRadar();
		radar.configure(new HttpCache(fetcher, CACHE_TTL));

		expect(radar.current()).toBeUndefined();
		await new Promise(resolve => setTimeout(resolve, 10));

		expect(radar.current()).toBeUndefined();
		expect(fetcher).toHaveBeenCalledTimes(1);
	});

	it('parses a radar wrapped in an object', async () => {
		const { radar } = radarWith(JSON.stringify({
			technologies: [
				{ label: 'COBOL', ring: { name: 'Hold' } },
				{ label: 'Java', ring: { name: 'Trial' } }
			]
		}));
		await radar.load();

		expect(radar.ringOf('cobol')).toBe('Hold');
		expect(radar.ringOf('java')).toBe('Trial');
	});

	it('ignores technologies the server marks as deleted', async () => {
		const { radar } = radarWith(JSON.stringify([
			{ label: 'Kafka', ring: { name: 'Hold' }, deletedDate: '2024-05-01T00:00:00' },
			{ label: 'Java', ring: { name: 'Adopt' }, deletedDate: null }
		]));
		await radar.load();

		expect(radar.ringOf('Kafka')).toBeUndefined();
		expect(radar.ringOf('Java')).toBe('Adopt');
	});

	it('ignores a payload that is not a radar', async () => {
		const { radar } = radarWith('not json');

		expect(radar.current()).toBeUndefined();
		await expect(radar.load()).resolves.toBeUndefined();
		expect(radar.current()).toBeUndefined();
	});

	it('reloads a stale radar in the background', async () => {
		vi.useFakeTimers();
		try {
			const { radar, fetcher } = radarWith(RADAR, 1_000);

			radar.current();
			await vi.advanceTimersByTimeAsync(0);
			expect(radar.current()?.size).toBe(2);

			vi.advanceTimersByTime(2_000);
			expect(radar.current()).toBeUndefined();
			await vi.advanceTimersByTimeAsync(0);

			expect(radar.current()?.size).toBe(2);
			expect(fetcher).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('suggestTechnology', () => {
	const rings = new Map<string, TechRadarEntry>([
		['kafka', { label: 'Kafka', ring: 'Adopt' }],
		['postgresql', { label: 'PostgreSQL', ring: 'Adopt' }],
		['java', { label: 'Java', ring: 'Adopt' }]
	]);

	it('suggests the radar label for a name with a version suffix', () => {
		expect(suggestTechnology(rings, 'PostgreSQL 14')).toBe('PostgreSQL');
	});

	it('suggests the radar label for a typo', () => {
		expect(suggestTechnology(rings, 'Kafkka')).toBe('Kafka');
	});

	it('does not suggest an unrelated technology', () => {
		expect(suggestTechnology(rings, 'Kotlin')).toBeUndefined();
	});

	it('matches the suggestion regardless of case', () => {
		expect(suggestTechnology(rings, 'POSTGRESQL 14')).toBe('PostgreSQL');
	});
});
