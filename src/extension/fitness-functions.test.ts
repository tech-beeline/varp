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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const config = vi.hoisted(() => ({
    url: 'https://archops.example/gateway/' as string | undefined,
    key: 'the-key' as string | undefined,
    secret: 'the-secret' as string | undefined
}));

vi.mock('vscode', () => ({
    env: { uiKind: 1 },
    UIKind: { Web: 1, Desktop: 2 },
    extensions: { getExtension: () => ({ packageJSON: { version: '9.9.9' } }) },
    workspace: {
        getConfiguration: () => ({
            get: (name: string) => name === 'archops.api.url'
                ? config.url
                : name === 'archops.api.key' ? config.key : config.secret
        }),
        onDidSaveTextDocument: () => ({ dispose: () => undefined })
    }
}));

const { runFitnessChecks, runProductNfr, FitnessChecks } = await import('./fitness-functions');

const WORKSPACE = { name: 'Shop', model: { properties: { workspace_cmdb: ' shop ' } } };
const FITNESS_URL = 'https://archops.example/gateway/ff/api/v1/run-all-workspace?app=shop&branch=main';
const NFR_URL = 'https://archops.example/gateway/product/api/v1/nfr/product?alias=shop&branch=main';

/** Minimal stand-in for a fetch response: the code reads `ok`, `status` and `text()`. */
function respond(body: string, status = 200): any {
    return { ok: status >= 200 && status < 300, status, text: async () => body };
}

/** Records the requests and answers them with the given bodies per call. */
function recordFetch(...bodies: string[]): { calls: Array<[string, any]>; fetch: any } {
    const calls: Array<[string, any]> = [];
    const fetch = vi.fn(async (url: string, init: any) => {
        calls.push([url, init]);
        return respond(bodies[Math.min(calls.length - 1, bodies.length - 1)] ?? '{}');
    });
    vi.stubGlobal('fetch', fetch);
    return { calls, fetch };
}

function log(): { appendLine: any; lines: string[] } {
    const lines: string[] = [];
    return { lines, appendLine: vi.fn((line: string) => lines.push(line)) };
}

beforeEach(() => {
    config.url = 'https://archops.example/gateway/';
    config.key = 'the-key';
    config.secret = 'the-secret';
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('runFitnessChecks', () => {
    it('posts the workspace to the checks with the alias and the branch', async () => {
        const { calls } = recordFetch('{"branch":"main","docId":7,"results":{}}');

        const result = await runFitnessChecks(WORKSPACE);

        expect(calls).toHaveLength(1);
        const [url, init] = calls[0];
        expect(url).toBe(FITNESS_URL);
        expect(init.method).toBe('POST');
        expect(init.body).toBe(JSON.stringify(WORKSPACE));
        expect(init.headers['Content-Type']).toBe('application/json');
        expect(init.headers['X-Authorization']).toMatch(/^the-key:/);
        expect(result).toMatchObject({ alias: 'shop', branch: 'main', docId: 7 });
    });

    it('does nothing without the credentials', async () => {
        config.secret = undefined;
        const { fetch } = recordFetch();

        await expect(runFitnessChecks(WORKSPACE)).resolves.toBeUndefined();
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe('runProductNfr', () => {
    it('asks for the NFR of the product the checks run against', async () => {
        const { calls } = recordFetch('[{"code":"NFR-1"},{"code":"NFR-2"}]');

        const nfr = await runProductNfr(WORKSPACE);

        expect(calls).toHaveLength(1);
        const [url, init] = calls[0];
        expect(url).toBe(NFR_URL);
        expect(init.method).toBe('GET');
        expect(init.body).toBeUndefined();
        expect(init.headers['X-Authorization']).toMatch(/^the-key:/);
        expect(nfr?.map(entry => entry.code)).toEqual(['NFR-1', 'NFR-2']);
    });

    it('does nothing without the alias', async () => {
        const { fetch } = recordFetch();

        await expect(runProductNfr({ model: { properties: {} } })).resolves.toBeUndefined();
        expect(fetch).not.toHaveBeenCalled();
    });

    it('reports an unsuccessful response', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => respond('unavailable', 503)));

        await expect(runProductNfr(WORKSPACE)).rejects.toThrow('HTTP 503: unavailable');
    });
});

describe('FitnessChecks', () => {
    it('starts the checks and the NFR request together', async () => {
        const { calls } = recordFetch('{"results":{}}', '[]');
        const log = { appendLine: vi.fn() };
        const results: any[] = [];
        const checks = new FitnessChecks(log, async () => WORKSPACE, result => results.push(result));

        checks.start('file:///workspace.dsl');

        await vi.waitFor(() => expect(results).toHaveLength(1));
        expect(calls.map(([url]) => url)).toEqual([FITNESS_URL, NFR_URL]);
        expect(results[0].nfr).toEqual([]);
        expect(log.appendLine).toHaveBeenCalledWith('[C4 Fitness] file:///workspace.dsl: NFR 0');
    });

    it('keeps the check results when the NFR request fails', async () => {
        vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('/nfr/')
            ? respond('unavailable', 500)
            : respond('{"branch":"main","results":{}}')));
        const log = { appendLine: vi.fn() };
        const results: any[] = [];
        const checks = new FitnessChecks(log, async () => WORKSPACE, result => results.push(result));

        checks.start('file:///workspace.dsl');

        await vi.waitFor(() => expect(results).toHaveLength(1));
        expect(results[0].alias).toBe('shop');
        expect(results[0].nfr).toBeUndefined();
        expect(log.appendLine).toHaveBeenCalledWith(
            '[C4 Fitness] file:///workspace.dsl: NFR lookup failed: HTTP 500: unavailable'
        );
    });

    it('cancels both requests when a newer workspace starts', async () => {
        const signals: AbortSignal[] = [];
        vi.stubGlobal('fetch', vi.fn((_url: string, init: any) => new Promise((_resolve, reject) => {
            signals.push(init.signal);
            init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        })));
        const checks = new FitnessChecks({ appendLine: () => undefined }, async () => WORKSPACE, () => undefined);

        checks.start('file:///first.dsl');
        await vi.waitFor(() => expect(signals).toHaveLength(2));

        checks.start('file:///second.dsl');

        expect(signals[0].aborted).toBe(true);
        expect(signals[1].aborted).toBe(true);
        await vi.waitFor(() => expect(signals).toHaveLength(4));
    });
});
