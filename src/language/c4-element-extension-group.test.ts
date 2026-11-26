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
    const doc = services.shared.workspace.LangiumDocumentFactory.fromString(dsl, URI.parse('file:///element-extension-group.dsl'));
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

describe('!element directives inside groups', () => {
    it('puts the extended element into the enclosing group', async () => {
        const json = await generate(`workspace {
    model {
        a = softwareSystem "A"
        group "Outer" {
            !element a
        }
    }
}
`);
        expect(json.model.softwareSystems[0].group).toBe('Outer');
    });

    it('builds the nested group path with the model separator', async () => {
        const json = await generate(`workspace {
    model {
        properties {
            structurizr.groupSeparator "/"
        }
        a = softwareSystem "A"
        group "Outer" {
            group "Inner" {
                !element a
            }
        }
    }
}
`);
        expect(json.model.softwareSystems[0].group).toBe('Outer/Inner');
    });

    it('applies the group for the form with an assignment and a body', async () => {
        const json = await generate(`workspace {
    model {
        a = softwareSystem "A"
        group "G" {
            ext = !element a {
                tags "extended"
            }
        }
    }
}
`);
        expect(json.model.softwareSystems[0].group).toBe('G');
        expect(json.model.softwareSystems[0].tags).toBe('Element,Software System,extended');
    });

    it('matches the target identifier without regard to case', async () => {
        const json = await generate(`workspace {
    model {
        Sys = softwareSystem "A"
        group "G" {
            !element sys
        }
    }
}
`);
        expect(json.model.softwareSystems[0].group).toBe('G');
    });

    it('keeps the group assigned last in the document', async () => {
        const earlier = await generate(`workspace {
    model {
        group "Earlier" {
            !element a
        }
        group "Later" {
            a = softwareSystem "A"
        }
    }
}
`);
        expect(earlier.model.softwareSystems[0].group).toBe('Later');

        const later = await generate(`workspace {
    model {
        group "First" {
            a = softwareSystem "A"
        }
        group "Second" {
            !element a
        }
    }
}
`);
        expect(later.model.softwareSystems[0].group).toBe('Second');
    });
});
