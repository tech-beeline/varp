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

import { describe, it, expect } from 'vitest';
import { EmptyFileSystem } from 'langium';
import { URI } from 'vscode-uri';
import { createC4Services } from './c4-module';

const DOCUMENT = `workspace {
    model {
        // Billing core
        billing = softwareSystem "Billing" "Charges customers" {
            tags "critical"
            url "https://billing.example.com"
            properties {
                owner "team-billing"
            }
            api = container "API" "REST API" "Java" {
                tags "db"
            }
        }
        crm = softwareSystem "CRM"
        billing -> crm "sends invoices"
        billing -> api "calls"
    }
    views {
        systemLandscape "landscape" {
            include *
            description "All systems"
        }
    }
    !const API_URL "https://api.example.com"
}`;

async function hoverAt(text: string, marker: string, delta = 0) {
    const services = createC4Services({ connection: undefined as any, ...EmptyFileSystem }).C4;
    const uri = URI.parse('file:///hover.dsl');
    const document = services.shared.workspace.LangiumDocumentFactory.fromString(text, uri);
    services.shared.workspace.LangiumDocuments.addDocument(document);
    await services.shared.workspace.DocumentBuilder.build([document]);

    const offset = text.indexOf(marker) + delta;
    const hover: any = await services.lsp.HoverProvider!.getHoverContent(document, {
        textDocument: { uri: uri.toString() },
        position: document.textDocument.positionAt(offset),
    } as any);
    return hover?.contents?.value as string | undefined;
}

/** In-memory file system: the keys are file contents by URI. */
function memoryFileSystem(files: Record<string, string>) {
    return {
        async readFile(uri: URI) {
            const content = files[uri.toString()];
            if (content === undefined) {
                const error: any = new Error(`ENOENT: ${uri.toString()}`);
                error.code = 'ENOENT';
                throw error;
            }
            return content;
        },
        async readDirectory() { return []; },
        async stat(uri: URI) {
            return { uri, isFile: files[uri.toString()] !== undefined, isDirectory: false };
        }
    } as any;
}

async function hoverInWorkspace(files: Record<string, string>, rootUri: string, marker: string, delta = 0) {
    const services = createC4Services({ connection: undefined as any, fileSystemProvider: () => memoryFileSystem(files) }).C4;
    const document = services.shared.workspace.LangiumDocumentFactory.fromString(files[rootUri], URI.parse(rootUri));
    services.shared.workspace.LangiumDocuments.addDocument(document);
    await services.shared.workspace.DocumentBuilder.build([document]);

    const offset = files[rootUri].indexOf(marker) + delta;
    const hover: any = await services.lsp.HoverProvider!.getHoverContent(document, {
        textDocument: { uri: rootUri },
        position: document.textDocument.positionAt(offset),
    } as any);
    return hover?.contents?.value as string | undefined;
}

describe('hover', () => {
    it('describes an element referenced elsewhere', async () => {
        const value = await hoverAt(DOCUMENT, 'billing -> crm', 1);

        expect(value).toContain('**software system** `billing` — Billing');
        expect(value).toContain('Charges customers');
    });

    it('lists the details of the element type', async () => {
        const value = await hoverAt(DOCUMENT, 'api "calls"', 1);

        expect(value).toContain('**container** `api` — API');
        expect(value).toContain('technology: `Java`');
        expect(value).toContain('tags: `db`');
    });

    it('shows tags, url and properties of a software system', async () => {
        const value = await hoverAt(DOCUMENT, 'billing -> crm', 1);

        expect(value).toContain('tags: `critical`');
        expect(value).toContain('url: https://billing.example.com');
        expect(value).toContain('properties: 1');
    });

    it('shows nothing over the declaration of the element itself', async () => {
        expect(await hoverAt(DOCUMENT, '"Billing"', 1)).toBeUndefined();
        expect(await hoverAt(DOCUMENT, 'softwareSystem "Billing"', 1)).toBeUndefined();
    });

    it('shows nothing inside the element body', async () => {
        expect(await hoverAt(DOCUMENT, 'owner "team-billing"', 1)).toBeUndefined();
    });

    it('shows nothing over a nested element declaration', async () => {
        expect(await hoverAt(DOCUMENT, '"API"', 1)).toBeUndefined();
        expect(await hoverAt(DOCUMENT, 'container "API"', 1)).toBeUndefined();
    });

    it('resolves a reference to the declaration', async () => {
        const value = await hoverAt(DOCUMENT, 'billing -> crm', 1);

        expect(value).toContain('**software system** `billing` — Billing');
    });

    it('appends the comment written above the element', async () => {
        const value = await hoverAt(DOCUMENT, 'billing -> crm', 1);

        expect(value).toContain('---');
        expect(value).toContain('> Billing core');
    });

    it('appends a block comment', async () => {
        const text = DOCUMENT.replace('// Billing core', '/*\n         * Billing core\n         * second line\n         */');
        const value = await hoverAt(text, 'billing -> crm', 1);

        expect(value).toContain('> Billing core');
        expect(value).toContain('> second line');
    });

    it('describes a view by its key', async () => {
        const value = await hoverAt(DOCUMENT, '"landscape"', 1);

        expect(value).toContain('**system landscape view** `landscape`');
        expect(value).toContain('All systems');
    });

    it('describes a relationship', async () => {
        const value = await hoverAt(DOCUMENT, 'sends invoices', 1);

        expect(value).toContain('**relationship**');
        expect(value).toContain('sends invoices');
    });

    it('describes a constant', async () => {
        const value = await hoverAt(DOCUMENT, 'API_URL', 1);

        expect(value).toContain('**constant** `API_URL`');
        expect(value).toContain('https://api.example.com');
    });

    it('resolves a reference to a declaration in another document', async () => {
        const root = `workspace {
    model {
        !include "fragment.dsl"
        app = softwareSystem "App"
        app -> payments "calls"
    }
}
`;
        const value = await hoverInWorkspace({
            'file:///ws/root.dsl': root,
            'file:///ws/fragment.dsl': 'payments = softwareSystem "Payments" "Money"\n'
        }, 'file:///ws/root.dsl', 'app -> payments', 7);

        expect(value).toContain('**software system** `payments` — Payments');
        expect(value).toContain('Money');
    });

    it('shows nothing over whitespace', async () => {
        const value = await hoverAt(DOCUMENT, 'model {\n        ', 1);

        expect(value).toBeUndefined();
    });
});
