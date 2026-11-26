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
import { isWorkspace } from '../generated/ast';

async function generate(dsl: string): Promise<any> {
    const services = createC4Services({ connection: undefined as any, ...EmptyFileSystem }).C4;
    const doc = services.shared.workspace.LangiumDocumentFactory.fromString(dsl, URI.parse('file:///keyword-arguments.dsl'));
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

const dsl = `workspace {
    model {
        sys = softwareSystem "System" {
            app = container "Application" {
                keyword = component "Keyword" tags "Tag"
                block = component "Block" "Positional" {
                    description "Declared"
                }
            }
        }
    }
    views {
        styles {
            element boxed {
                background #112233
            }
            relationship linked {
                color #445566
            }
        }
        container sys {
            include *
        }
    }
}
`;

function components(json: any): any[] {
    return json.model.softwareSystems[0].containers[0].components;
}

describe('reserved words in argument positions', () => {
    // Argument positions (element headers, style tags) hold plain token text, so a
    // reserved word is an ordinary value there, as in the reference tokenizer.
    it('reads a reserved word as the positional description', async () => {
        const json = await generate(dsl);
        const keyword = components(json).find((c: any) => c.name === 'Keyword');
        expect(keyword.description).toBe('tags');
        expect(keyword.technology).toBe('Tag');
    });

    it('lets an in-block description override the positional one', async () => {
        const json = await generate(dsl);
        expect(components(json).find((c: any) => c.name === 'Block').description).toBe('Declared');
    });

    it('accepts unquoted element style tags', async () => {
        const json = await generate(dsl);
        const style = json.views.configuration.styles.elements.find((s: any) => s.tag === 'boxed');
        expect(style.background).toBe('#112233');
    });

    it('accepts unquoted relationship style tags', async () => {
        const json = await generate(dsl);
        const style = json.views.configuration.styles.relationships.find((s: any) => s.tag === 'linked');
        expect(style.color).toBe('#445566');
    });
});
