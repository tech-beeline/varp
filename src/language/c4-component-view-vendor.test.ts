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

const MODEL = `    model {
        s1 = softwareSystem "System A" {
            c1 = container "Container A1" {
                comp1 = component "Component A1"
            }
            c2 = container "Container A2" {
                comp2 = component "Component A2"
            }
        }
        s2 = softwareSystem "System B" {
            c3 = container "Container B1" {
                comp3 = component "Component B1"
            }
        }
        comp1 -> comp3 "uses"
        c2 -> comp1 "invokes"
    }`;

async function generate(views: string, model = MODEL): Promise<any> {
    const content = `workspace {\n${model}\n    views {\n${views}\n    }\n}\n`;
    const services = createC4Services({ connection: undefined as any, ...EmptyFileSystem }).C4;
    const document = services.shared.workspace.LangiumDocumentFactory.fromString(content, URI.parse('file:///component-views.dsl'));
    services.shared.workspace.LangiumDocuments.addDocument(document);
    await services.shared.workspace.DocumentBuilder.build([document]);
    const root: any = document.parseResult.value;
    const workspace = isWorkspace(root) ? root : root.workspaces[0];
    return new C4JsonGenerator(services).generate(workspace);
}

/** All model elements and relationships keyed by id, whatever level they sit on. */
function indexModel(json: any) {
    const names = new Map<string, string>();
    const relationships = new Map<string, any>();
    const visit = (items: any[]) => {
        for (const item of items ?? []) {
            names.set(item.id, item.name);
            for (const relationship of item.relationships ?? []) {
                relationships.set(relationship.id, relationship);
            }
            visit(item.containers);
            visit(item.components);
        }
    };
    visit(json.model.softwareSystems);
    visit(json.model.people);
    visit(json.model.customElements);
    return { names, relationships };
}

function elementNames(json: any, view: any): string[] {
    const { names } = indexModel(json);
    return (view.elements ?? []).map((element: any) => names.get(element.id)).sort();
}

function relationshipNames(json: any, view: any): string[] {
    const { names, relationships } = indexModel(json);
    return (view.relationships ?? [])
        .map((reference: any) => {
            const relationship = relationships.get(reference.id);
            if (!relationship) return reference.id;
            return `${names.get(relationship.sourceId)}->${names.get(relationship.destinationId)}`;
        })
        .sort();
}

describe('component view and components of another container', () => {
    it('adds a component of a sibling container through an explicit include', async () => {
        const json = await generate(`        component c1 "V" {
            include comp2
        }`);
        const view = json.views.componentViews[0];

        expect(elementNames(json, view)).toEqual(['Component A2']);
    });

    it('adds a component of another software system through an explicit include', async () => {
        const json = await generate(`        component c1 "V" {
            include comp3
        }`);
        const view = json.views.componentViews[0];

        expect(elementNames(json, view)).toEqual(['Component B1']);
    });

    it('adds the scope components and the containers related to them with the wildcard', async () => {
        const json = await generate(`        component c1 "V" {
            include *
        }`);
        const view = json.views.componentViews[0];

        // System B comes from the implied relationship Component A1 -> System B, which
        // the wildcard adds as one of the component's nearest neighbours.
        expect(elementNames(json, view)).toEqual(['Component A1', 'Container A2', 'System B']);
        expect(relationshipNames(json, view)).toEqual(['Component A1->System B', 'Container A2->Component A1']);
    });

    it('does not add a sibling container that has no relationship with a scope component', async () => {
        const unlinked = `    model {
        s1 = softwareSystem "System A" {
            c1 = container "Container A1" {
                comp1 = component "Component A1"
            }
            c2 = container "Container A2" {
                comp2 = component "Component A2"
            }
        }
    }`;
        const json = await generate(`        component c1 "V" {
            include *
        }`, unlinked);
        const view = json.views.componentViews[0];

        expect(elementNames(json, view)).toEqual(['Component A1']);
        expect(relationshipNames(json, view)).toEqual([]);
    });

    it('does not pull a related component of another container through the wildcard', async () => {
        const json = await generate(`        component c1 "V" {
            include *
        }`);
        const view = json.views.componentViews[0];

        // Component B1 is related to Component A1, but the wildcard only adds
        // containers, people, software systems and custom elements as neighbours.
        expect(elementNames(json, view)).not.toContain('Component B1');
    });

    it('keeps a container that was included before the wildcard', async () => {
        const json = await generate(`        component c1 "V" {
            include c2
            include *
        }`);
        const view = json.views.componentViews[0];

        expect(elementNames(json, view)).toEqual(['Component A1', 'Container A2', 'System B']);
        expect(relationshipNames(json, view)).toEqual(['Component A1->System B', 'Container A2->Component A1']);
    });
});
