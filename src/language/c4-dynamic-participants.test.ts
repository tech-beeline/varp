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

const MODEL = `    model {
        a = softwareSystem "System A" {
            c1 = container "Container A1" {
                comp1 = component "Component A1"
            }
            c2 = container "Container A2" {
                comp2 = component "Component A2"
            }
            c3 = container "Container A3"
        }
        b = softwareSystem "System B"
        c1 -> c2 "calls"
        comp1 -> comp2 "writes"
        c2 -> c3 "first"
        c3 -> comp2 "second"
        a -> b "sends"
    }`;

async function run(views: string, model = MODEL) {
    const content = `workspace {\n${model}\n    views {\n${views}\n    }\n}\n`;
    const services = createC4Services({ connection: undefined as any, ...EmptyFileSystem }).C4;
    const uri = URI.parse('file:///dynamic-participants.dsl');
    const document = services.shared.workspace.LangiumDocumentFactory.fromString(content, uri);
    services.shared.workspace.LangiumDocuments.addDocument(document);
    await services.shared.workspace.DocumentBuilder.build([document], { validation: true });
    const json: any = await new C4JsonGenerator(services).generate((document.parseResult.value as any).workspaces[0], uri.toString());
    return {
        json,
        view: json.views.dynamicViews[0],
        diagnostics: (document.diagnostics ?? []).map(d => (typeof d.message === 'string' ? d.message : d.message.value))
    };
}

/** All model elements keyed by id, whatever level they sit on. */
function indexModel(json: any) {
    const names = new Map<string, string>();
    const visit = (items: any[]) => {
        for (const item of items ?? []) {
            names.set(item.id, item.name);
            visit(item.containers);
            visit(item.components);
        }
    };
    visit(json.model.softwareSystems);
    visit(json.model.people);
    visit(json.model.customElements);
    return { names };
}

function elementNames(json: any, view: any): string[] {
    const { names } = indexModel(json);
    return (view.elements ?? []).map((element: any) => names.get(element.id)).sort();
}

function relationships(view: any): Array<{ order: string; description?: string }> {
    return (view.relationships ?? []).map((rel: any) => ({ order: rel.order, description: rel.description }));
}

describe('dynamic view participants', () => {
    it('reports every rejected endpoint of a step instead of stopping at the first', async () => {
        const { json, view, diagnostics } = await run(`        dynamic a "V" {
            comp1 -> comp2 "writes"
        }`);

        expect(elementNames(json, view)).toEqual([]);
        expect(relationships(view)).toEqual([]);
        expect(diagnostics).toEqual([
            "Components can't be added to a dynamic view when the scope is a software system.",
            "Components can't be added to a dynamic view when the scope is a software system."
        ]);
    });

    it('keeps a step between components when the scope is a container', async () => {
        const { json, view, diagnostics } = await run(`        dynamic c1 "V" {
            comp1 -> comp2 "writes"
        }`);

        expect(elementNames(json, view)).toEqual(['Component A1', 'Component A2']);
        expect(relationships(view)).toEqual([{ order: '1', description: 'writes' }]);
        expect(diagnostics).toEqual([]);
    });

    it('drops a step that names the container in scope', async () => {
        const { view, diagnostics } = await run(`        dynamic c1 "V" {
            c1 -> c2 "calls"
        }`);

        expect(relationships(view)).toEqual([]);
        expect(diagnostics).toEqual(['Container A1 is already the scope of this view and cannot be added to it.']);
    });

    it('keeps a step between containers when the scope is a software system', async () => {
        const { json, view, diagnostics } = await run(`        dynamic a "V" {
            c1 -> c2 "calls"
        }`);

        expect(elementNames(json, view)).toEqual(['Container A1', 'Container A2']);
        expect(relationships(view)).toEqual([{ order: '1', description: 'calls' }]);
        expect(diagnostics).toEqual([]);
    });

    it('accepts software systems in a dynamic view without a scope', async () => {
        const { json, view, diagnostics } = await run(`        dynamic * "V" {
            a -> b "sends"
        }`);

        expect(elementNames(json, view)).toEqual(['System A', 'System B']);
        expect(relationships(view)).toEqual([{ order: '1', description: 'sends' }]);
        expect(diagnostics).toEqual([]);
    });

    it('drops containers in a dynamic view without a scope', async () => {
        const { view, diagnostics } = await run(`        dynamic * "V" {
            c1 -> c2 "calls"
        }`);

        expect(relationships(view)).toEqual([]);
        expect(diagnostics).toEqual([
            'Only people and software systems can be added to this dynamic view.',
            'Only people and software systems can be added to this dynamic view.'
        ]);
    });

    it('drops a step whose participant already has its parent in the view', async () => {
        const { view, diagnostics } = await run(`        dynamic c1 "V" {
            c2 -> c3 "first"
            c3 -> comp2 "second"
        }`);

        expect(relationships(view)).toEqual([{ order: '1', description: 'first' }]);
        expect(diagnostics).toEqual(['A parent of Component A2 is already in this view.']);
    });

    it('drops a step whose participant already has its child in the view', async () => {
        const { view, diagnostics } = await run(`        dynamic c1 "V" {
            comp1 -> comp2 "writes"
            c2 -> c3 "first"
        }`);

        expect(relationships(view)).toEqual([{ order: '1', description: 'writes' }]);
        expect(diagnostics).toEqual(['A child of Container A2 is already in this view.']);
    });
});
