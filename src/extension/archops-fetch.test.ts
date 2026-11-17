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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const settings = vi.hoisted(() => ({
	url: 'https://archops.example',
	key: 'the-key',
	secret: 'the-secret'
}));

vi.mock('vscode', () => ({
	env: { uiKind: 1 },
	extensions: { getExtension: () => ({ packageJSON: { version: '9.9.9' } }) },
	UIKind: { Web: 1, Desktop: 2 },
	workspace: {
		getConfiguration: () => ({
			get: (key: string) => {
				switch (key) {
					case 'archops.api.url': return settings.url;
					case 'archops.api.key': return settings.key;
					case 'archops.api.secret': return settings.secret;
					default: return undefined;
				}
			}
		})
	}
}));

const { fetchArchopsResource, registerArchopsRequests } = await import('./archops-fetch');

const TECH = '/techradar/api/v1/tech';

function okResponse(text: string) {
	return { ok: true, status: 200, text: async () => text };
}

beforeEach(() => {
	settings.url = 'https://archops.example';
	settings.key = 'the-key';
	settings.secret = 'the-secret';
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('fetchArchopsResource', () => {
	it('requests the joined URL with the authentication headers', async () => {
		const fetchSpy = vi.fn(async () => okResponse('[]'));
		vi.stubGlobal('fetch', fetchSpy);

		const result = await fetchArchopsResource(TECH);

		expect(result).toEqual({ text: '[]', response: { ok: true, status: 200 } });
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [url, init] = fetchSpy.mock.calls[0] as any[];
		expect(url).toBe('https://archops.example' + TECH);
		expect(init.headers['X-Authorization']).toMatch(/^the-key:/);
		expect(init.headers['X-Agent']).toBe('varp-web-9.9.9');
	});

	it('returns a failed result instead of throwing on a network error', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => {
			throw new Error('boom');
		}));

		const result = await fetchArchopsResource(TECH);

		expect(result.response).toEqual({ ok: false, status: 0 });
		expect(result.error).toBe('boom');
	});

	it('reports a failed HTTP status as-is', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, text: async () => '' })));

		const result = await fetchArchopsResource(TECH);

		expect(result.response).toEqual({ ok: false, status: 401 });
		expect(result.error).toBeUndefined();
	});

	it('does not go to the network when the server is not configured', async () => {
		const fetchSpy = vi.fn();
		vi.stubGlobal('fetch', fetchSpy);

		for (const missing of ['url', 'key', 'secret'] as const) {
			settings[missing] = '';
			const result = await fetchArchopsResource(TECH);
			expect(result.response.ok).toBe(false);
			settings[missing] = missing === 'url' ? 'https://archops.example' : 'the-' + missing;
		}
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});

describe('registerArchopsRequests', () => {
	function client() {
		const handlers = new Map<string, (params: any) => any>();
		const log: string[] = [];
		return {
			handlers,
			log,
			client: {
				onRequest: (method: string, handler: (params: any) => any) => handlers.set(method, handler),
				outputChannel: { appendLine: (value: string) => log.push(value) }
			}
		};
	}

	it('serves the requested path', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => okResponse('[]')));
		const { handlers, client: languageClient } = client();
		registerArchopsRequests(languageClient);

		const handler = handlers.get('c4/fetchArchops');
		expect(handler).toBeDefined();
		await expect(handler!({ path: TECH })).resolves.toEqual({ text: '[]', response: { ok: true, status: 200 } });
	});

	it('rejects a missing or non-absolute path without a request', async () => {
		const fetchSpy = vi.fn();
		vi.stubGlobal('fetch', fetchSpy);
		const { handlers, client: languageClient } = client();
		registerArchopsRequests(languageClient);

		const handler = handlers.get('c4/fetchArchops')!;
		expect((await handler({})).response.ok).toBe(false);
		expect((await handler({ path: 'techradar' })).response.ok).toBe(false);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('logs a local failure into the output channel', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => {
			throw new Error('timeout');
		}));
		const { handlers, log, client: languageClient } = client();
		registerArchopsRequests(languageClient);

		await handlers.get('c4/fetchArchops')!({ path: TECH });

		expect(log).toEqual([`[C4 Tech Radar] ${TECH}: timeout`]);
	});
});
