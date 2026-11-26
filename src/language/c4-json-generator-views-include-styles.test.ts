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

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EmptyFileSystem } from 'langium';
import { URI } from 'vscode-uri';
import { createC4Services } from './c4-module';
import { C4JsonGenerator } from './c4-json-generator';
import { isWorkspace } from '../generated/ast';

const ROOT = join(tmpdir(), 'c4-views-include-styles');

beforeAll(() => {
    rmSync(ROOT, { recursive: true, force: true });
    mkdirSync(ROOT, { recursive: true });
    writeFileSync(join(ROOT, 'styles.dsl'), `terminology {
    container "Application"
}
styles {
    relationship "Relationship" {
        routing Direct
    }
}
`);
    writeFileSync(join(ROOT, 'workspace.dsl'), `workspace {
    model {
        a = softwareSystem "A"
        b = softwareSystem "B"
        a -> b "Uses"
    }
    views {
        !include styles.dsl
        systemContext a "context" {
            include *
        }
    }
}
`);
});

afterAll(() => {
    rmSync(ROOT, { recursive: true, force: true });
});

async function generate(): Promise<any> {
    const services = createC4Services({ connection: undefined as any, ...EmptyFileSystem }).C4;
    const files = ['workspace.dsl', 'styles.dsl'];
    const docs = files.map(name => {
        const uri = URI.file(join(ROOT, name));
        return services.shared.workspace.LangiumDocumentFactory.fromString(readFileSync(uri.fsPath, 'utf-8'), uri);
    });
    for (const doc of docs) {
        services.shared.workspace.LangiumDocuments.addDocument(doc);
    }
    await services.shared.workspace.DocumentBuilder.build(docs);
    const root: any = docs[0].parseResult.value;
    const workspace = isWorkspace(root) ? root : root.workspaces[0];
    return new C4JsonGenerator(services).generate(workspace);
}

describe('styles included from a views block', () => {
    it('collects the relationship styles of an included file', async () => {
        const json = await generate();
        expect(json.views.configuration.styles.relationships).toEqual([
            { tag: 'Relationship', routing: 'Direct' }
        ]);
    });

    it('collects the terminology of an included file', async () => {
        const json = await generate();
        expect(json.views.configuration.terminology).toEqual({ container: 'Application' });
    });
});
