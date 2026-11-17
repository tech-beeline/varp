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
 * Fetches automation-server resources on behalf of the language server.
 *
 * The language server has no access to the user settings and to the server
 * secret, so it asks the extension host for a resource by path and caches the
 * answer. Secrets never leave the extension host.
 */

import { workspace } from 'vscode';
import { ARCHOPS_URL, archopsConfigured } from '../shared/archops';
import { generateHmac } from './hmac';

/** Result shape the language server's HTTP cache expects. */
export interface ArchopsResource {
	text: string;
	response: {
		ok: boolean;
		status: number;
	};
	/** Set when the request failed locally (network error or timeout). */
	error?: string;
}

/** The request is best-effort: a slow server must not hold the answer forever. */
const REQUEST_TIMEOUT_MS = 5000;

/**
 * Requests a resource from the automation server. Returns a failed result
 * instead of throwing, so a transient network problem is cached as "unavailable"
 * rather than surfacing as an LSP error.
 */
export async function fetchArchopsResource(path: string): Promise<ArchopsResource> {
	const configuration = workspace.getConfiguration();
	if (!archopsConfigured(configuration)) {
		return { text: '', response: { ok: false, status: 0 } };
	}

	const apiUrl = configuration.get<string>(ARCHOPS_URL)?.replace(/\/+$/, '');
	if (!apiUrl || !/^https?:\/\//i.test(apiUrl)) {
		return { text: '', response: { ok: false, status: 0 } };
	}

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
	try {
		const response = await fetch(`${apiUrl}${path}`, {
			headers: generateHmac('GET', path),
			signal: controller.signal
		});
		return {
			text: await response.text(),
			response: { ok: response.ok, status: response.status }
		};
	} catch (error) {
		return {
			text: '',
			response: { ok: false, status: 0 },
			error: error instanceof Error ? error.message : String(error)
		};
	} finally {
		clearTimeout(timer);
	}
}

/** The subset of the language client needed to answer server requests. */
export interface ArchopsRequestClient {
	onRequest(method: string, handler: (params: any) => any): void;
	readonly outputChannel: { appendLine(value: string): void };
}

/**
 * Serves the language server's resource requests. Registered before the client
 * starts, so the first document build already finds the handler.
 */
export function registerArchopsRequests(client: ArchopsRequestClient): void {
	client.onRequest('c4/fetchArchops', async (params: { path?: string } | undefined) => {
		const path = params?.path;
		if (typeof path !== 'string' || !path.startsWith('/')) {
			return { text: '', response: { ok: false, status: 0 } };
		}
		const resource = await fetchArchopsResource(path);
		if (resource.error) {
			client.outputChannel.appendLine(`[C4 Tech Radar] ${path}: ${resource.error}`);
		}
		return resource;
	});
}
