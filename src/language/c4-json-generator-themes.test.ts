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
import { C4JsonGenerator } from './c4-json-generator';
import { DEFAULT_THEME_JSON, DEFAULT_THEME_URL } from './c4-default-theme';
import { isWorkspace } from '../generated/ast';

async function generate(dsl: string): Promise<any> {
    const services = createC4Services({ connection: undefined as any, ...EmptyFileSystem }).C4;
    return generateWithServices(services, dsl);
}

async function generateWithServices(services: any, dsl: string): Promise<any> {
    const doc = services.shared.workspace.LangiumDocumentFactory.fromString(dsl, URI.parse('file:///themes.dsl'));
    services.shared.workspace.LangiumDocuments.addDocument(doc);
    await services.shared.workspace.DocumentBuilder.build([doc]);
    const root = doc.parseResult.value;
    if (isWorkspace(root)) {
        return new C4JsonGenerator(services).generate(root);
    }
    const anyRoot = root as any;
    if (anyRoot.$type === 'C4Document' && anyRoot.workspaces?.length > 0) {
        return new C4JsonGenerator(services).generate(anyRoot.workspaces[0]);
    }
    throw new Error('No workspace found');
}

/** Returns the workspace a built document declares, unwrapping the document root. */
function unwrapWorkspace(doc: { parseResult: { value: unknown } }): any {
    const root = doc.parseResult.value as any;
    return isWorkspace(root) ? root : root.workspaces[0];
}

/** Creates services whose file system provider answers from the given in-memory files. */
function createFileServices(files: Record<string, string>, binary: Record<string, Uint8Array> = {}): any {
    const services = createC4Services({ connection: undefined as any, ...EmptyFileSystem }).C4;
    const provider = services.shared.workspace.FileSystemProvider as any;
    provider.readFile = async (uri: URI) => {
        const key = uri.toString();
        if (key in files) return files[key];
        throw new Error(`file not found: ${key}`);
    };
    provider.readBinary = async (uri: URI) => {
        const key = uri.toString();
        if (key in binary) return binary[key];
        throw new Error(`file not found: ${key}`);
    };
    return services;
}

function workspaceWithViews(views: string): string {
    return `workspace {
    model {
        a = softwareSystem "A"
    }
    views {
${views}
    }
}
`;
}

describe('themes', () => {
    it('resolves the default theme name to its canonical URL', async () => {
        const json = await generate(workspaceWithViews('        theme default'));
        expect(json.views.configuration.themes).toEqual([DEFAULT_THEME_URL]);
    });

    it.each(['default', 'Default', 'DEFAULT'])('resolves %s to the canonical URL', async (name) => {
        const json = await generate(workspaceWithViews(`        theme ${name}`));
        expect(json.views.configuration.themes).toEqual([DEFAULT_THEME_URL]);
    });

    it('keeps explicit theme URLs unchanged', async () => {
        const json = await generate(workspaceWithViews('        theme https://example.com/theme.json'));
        expect(json.views.configuration.themes).toEqual(['https://example.com/theme.json']);
    });

    it('resolves the default name inside a themes list and keeps the declaration order', async () => {
        const json = await generate(workspaceWithViews('        themes https://example.com/one.json default'));
        expect(json.views.configuration.themes).toEqual(['https://example.com/one.json', DEFAULT_THEME_URL]);
    });

    it('bundles element styles for the default theme', () => {
        const theme = JSON.parse(DEFAULT_THEME_JSON);
        expect(Array.isArray(theme.elements)).toBe(true);
        expect(theme.elements.length).toBeGreaterThan(0);
        expect(theme.elements).toContainEqual({ tag: 'Person', background: '#08427b', color: '#ffffff', shape: 'Person' });
    });

    it('inlines a file-based theme into the styles and drops it from the themes', async () => {
        const theme = {
            name: 'Base',
            elements: [
                { tag: 'Element', background: '#010203', shape: 'RoundedBox' },
                { tag: 'Custom', color: '#111213' }
            ],
            relationships: [{ tag: 'Relationship', thickness: 4 }]
        };
        const services = createFileServices({ 'file:///themes/base.json': JSON.stringify(theme) });
        const json = await generateWithServices(services, `workspace {
    model {
        a = softwareSystem "A"
    }
    views {
        themes themes/base.json
        styles {
            element "Element" {
                color #ffffff
            }
        }
        systemContext a {
            include *
        }
    }
}
`);
        expect(json.views.configuration.themes).toBeUndefined();
        const styles = json.views.configuration.styles;
        expect(styles.elements).toContainEqual({ tag: 'Element', background: '#010203', color: '#ffffff', shape: 'RoundedBox' });
        expect(styles.elements).toContainEqual({ tag: 'Custom', color: '#111213' });
        expect(styles.relationships).toContainEqual({ tag: 'Relationship', thickness: 4 });
    });

    it('keeps a file-based theme in the themes when it cannot be read', async () => {
        const services = createFileServices({});
        const json = await generateWithServices(services, workspaceWithViews('        themes themes/missing.json'));
        expect(json.views.configuration.themes).toEqual(['themes/missing.json']);
    });

    it('inlines a relative theme icon as a data URI', async () => {
        const theme = { elements: [{ tag: 'Custom', icon: 'icons/logo.png' }] };
        const services = createFileServices(
            { 'file:///themes/base.json': JSON.stringify(theme) },
            { 'file:///themes/icons/logo.png': new Uint8Array([0x66, 0x6f, 0x6f]) }
        );
        const json = await generateWithServices(services, workspaceWithViews('        themes themes/base.json'));
        expect(json.views.configuration.styles.elements).toContainEqual({
            tag: 'Custom',
            icon: 'data:image/png;base64,Zm9v'
        });
    });

    it('inlines a theme declared in a file included from a views block', async () => {
        const theme = { elements: [{ tag: 'Custom', background: '#010203' }] };
        const services = createFileServices({ 'file:///themes/base.json': JSON.stringify(theme) });
        const workspaceDoc = services.shared.workspace.LangiumDocumentFactory.fromString(`workspace {
    model {
        a = softwareSystem "A"
    }
    views {
        !include styles.dsl
        systemContext a {
            include *
        }
    }
}
`, URI.parse('file:///themes/workspace.dsl'));
        const stylesDoc = services.shared.workspace.LangiumDocumentFactory.fromString('themes base.json\n', URI.parse('file:///themes/styles.dsl'));
        for (const doc of [workspaceDoc, stylesDoc]) {
            services.shared.workspace.LangiumDocuments.addDocument(doc);
        }
        await services.shared.workspace.DocumentBuilder.build([workspaceDoc, stylesDoc]);

        const json = await new C4JsonGenerator(services).generate(unwrapWorkspace(workspaceDoc));

        expect(json.views.configuration.themes).toBeUndefined();
        expect(json.views.configuration.styles.elements).toContainEqual({ tag: 'Custom', background: '#010203' });
    });
});
