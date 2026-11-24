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
            c1 = container "Container A1"
            c2 = container "Container A2"
        }
        s2 = softwareSystem "System B" {
            c3 = container "Container B1"
        }
        c1 -> c2
        c1 -> c3
    }`;

async function generate(views: string, model = MODEL): Promise<any> {
    const content = `workspace {\n${model}\n    views {\n${views}\n    }\n}\n`;
    const services = createC4Services({ connection: undefined as any, ...EmptyFileSystem }).C4;
    const document = services.shared.workspace.LangiumDocumentFactory.fromString(content, URI.parse('file:///container-views.dsl'));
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

/**
 * The frame the renderer draws around a set of elements: 50px of padding on
 * three sides and a name/metadata footer at the bottom.
 */
function frameAround(boxes: any[]): { x: number; y: number; right: number; bottom: number } {
    const minX = Math.min(...boxes.map(b => b.x));
    const minY = Math.min(...boxes.map(b => b.y));
    const maxX = Math.max(...boxes.map(b => b.x + b.width));
    const maxY = Math.max(...boxes.map(b => b.y + b.height));
    return { x: minX - 50, y: minY - 50, right: maxX + 50, bottom: maxY + 122 };
}

function intersects(a: { x: number; y: number; width: number; height: number }, frame: { x: number; y: number; right: number; bottom: number }): boolean {
    return a.x < frame.right && a.x + a.width > frame.x && a.y < frame.bottom && a.y + a.height > frame.y;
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

describe('container view and elements of another software system', () => {
    it('shows an external container pulled in by element.parent before the wildcard', async () => {
        const json = await generate(`        container s1 "V" {
            include element.parent==s2
            include *
        }`);
        const view = json.views.containerViews[0];

        expect(elementNames(json, view)).toEqual(['Container A1', 'Container A2', 'Container B1']);
        expect(relationshipNames(json, view)).toEqual(['Container A1->Container A2', 'Container A1->Container B1']);
    });

    it('keeps the parent system when the wildcard runs first, so its container is dropped', async () => {
        const json = await generate(`        container s1 "V" {
            include *
            include element.parent==s2
        }`);
        const view = json.views.containerViews[0];

        expect(elementNames(json, view)).toEqual(['Container A1', 'Container A2', 'System B']);
        expect(relationshipNames(json, view)).toEqual(['Container A1->Container A2', 'Container A1->System B']);
    });

    it('adds an explicitly included external container on its own', async () => {
        const json = await generate(`        container s1 "V" {
            include c3
        }`);
        const view = json.views.containerViews[0];

        expect(elementNames(json, view)).toEqual(['Container B1']);
        expect(view.relationships ?? []).toEqual([]);
    });

    it('never puts components on a container view', async () => {
        const json = await generate(
            `        container s1 "V" {
            include *
        }`,
            `    model {
        s1 = softwareSystem "System A" {
            c1 = container "Container A1" {
                comp = component "Component A1"
            }
            c2 = container "Container A2"
        }
        comp -> c2
    }`
        );
        const view = json.views.containerViews[0];

        expect(elementNames(json, view)).toEqual(['Container A1', 'Container A2']);
        expect(relationshipNames(json, view)).toEqual(['Container A1->Container A2']);
    });

    it('lays out a container of another system outside the scope system frame', async () => {
        const grouped = `    model {
        properties {
            structurizr.groupSeparator "/"
        }
        s1 = softwareSystem "System A" {
            group "outer" {
                group "inner" {
                    c1 = container "Container A1"
                }
                c2 = container "Container A2"
            }
            c3 = container "Container A3"
        }
        s2 = softwareSystem "System B" {
            group "other" {
                c4 = container "Container B1"
            }
        }
        c1 -> c2
        c1 -> c4
        c1 -> c3
    }`;
        const json = await generate(`        container s1 "V" {
            include element.parent==s2
            include c2
            include *
        }`, grouped);
        const view = json.views.containerViews[0];
        const { names } = indexModel(json);
        const box = (name: string) => view.elements.find((el: any) => names.get(el.id) === name);

        const ownBoxes = ['Container A1', 'Container A2', 'Container A3'].map(box);
        expect(ownBoxes.every(b => b !== undefined)).toBe(true);
        expect(intersects(box('Container B1'), frameAround(ownBoxes))).toBe(false);
    });

    it('lays out a container of another system outside the scope system frame on a dynamic view', async () => {
        const model = `    model {
        s1 = softwareSystem "System A" {
            c1 = container "Container A1"
            c3 = container "Container A3"
        }
        s2 = softwareSystem "System B" {
            c2 = container "Container B1"
        }
        c1 -> c2
        c2 -> c3
    }`;
        const json = await generate(`        dynamic s1 "D" {
            c1 -> c2 "call"
            c2 -> c3 "call"
        }`, model);
        const view = json.views.dynamicViews[0];
        const { names } = indexModel(json);
        const box = (name: string) => view.elements.find((el: any) => names.get(el.id) === name);

        const ownBoxes = ['Container A1', 'Container A3'].map(box);
        expect(ownBoxes.every(b => b !== undefined)).toBe(true);
        expect(intersects(box('Container B1'), frameAround(ownBoxes))).toBe(false);
    });
});
