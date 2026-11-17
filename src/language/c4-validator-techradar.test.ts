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
import { HttpCache } from './http-cache';
import { TechRadar } from './c4-techradar';

const RADAR = JSON.stringify([
	{ label: 'Kafka', ring: { id: 1, name: 'Hold', order: 1 } },
	{ label: 'COBOL', ring: { id: 1, name: 'Hold', order: 1 } },
	{ label: 'Angular', ring: { id: 2, name: 'Assess', order: 2 } },
	{ label: 'Java', ring: { id: 4, name: 'Adopt', order: 4 } },
	{ label: 'TLS', ring: { id: 4, name: 'Adopt', order: 4 } },
	{ label: 'PostgreSQL', ring: { id: 4, name: 'Adopt', order: 4 } }
]);

/** Builds the document with the given radar and returns its diagnostic messages. */
async function build(content: string, radar?: TechRadar): Promise<string[]> {
	const services = createC4Services({ connection: undefined as any, ...EmptyFileSystem }).C4;
	if (radar) services.validation.C4Validator.techRadar = radar;
	const doc = services.shared.workspace.LangiumDocumentFactory.fromString(content, URI.parse('file:///techradar.dsl'));
	services.shared.workspace.LangiumDocuments.addDocument(doc);
	await services.shared.workspace.DocumentBuilder.build([doc], { validation: true });
	return (doc.diagnostics ?? []).map(d => (typeof d.message === 'string' ? d.message : d.message.value));
}

/** A radar instance whose data is already cached. */
async function loadedRadar(data: string): Promise<TechRadar> {
	const radar = new TechRadar();
	radar.configure(new HttpCache(async () => ({ text: data, response: { ok: true, status: 200 } }), 60_000));
	await radar.load();
	return radar;
}

const declared = (technology: string) => `workspace {
    model {
        system = softwareSystem "System" {
            container "Container" "Description" {
                technology "${technology}"
            }
        }
    }
}`;

describe('technology on hold', () => {
	it('warns about a technology in the hold ring', async () => {
		const messages = await build(declared('Kafka, Java'), await loadedRadar(RADAR));
		expect(messages).toEqual(["On hold in the tech radar: 'Kafka'."]);
	});

	it('lists every held technology of a declaration in one warning', async () => {
		const messages = await build(declared('Kafka, COBOL'), await loadedRadar(RADAR));
		expect(messages).toEqual(["On hold in the tech radar: 'Kafka', 'COBOL'."]);
	});

	it('warns about a technology under assessment', async () => {
		const messages = await build(declared('Angular'), await loadedRadar(RADAR));
		expect(messages).toEqual(["Under assessment in the tech radar: 'Angular'."]);
	});

	it('warns about a technology the radar does not list', async () => {
		const messages = await build(declared('SomeNewTech'), await loadedRadar(RADAR));
		expect(messages).toEqual(["Not found in the tech radar: 'SomeNewTech'."]);
	});

	it('suggests the closest radar label for an unknown technology', async () => {
		const messages = await build(declared('PostgreSQL 14'), await loadedRadar(RADAR));
		expect(messages).toEqual([
			"Not found in the tech radar: 'PostgreSQL 14'. Did you mean 'PostgreSQL'?"
		]);
	});

	it('groups the technologies by status in one warning per status', async () => {
		const messages = await build(declared('Kafka, Angular, SomeNewTech'), await loadedRadar(RADAR));
		expect(messages).toEqual([
			"On hold in the tech radar: 'Kafka'.",
			"Under assessment in the tech radar: 'Angular'.",
			"Not found in the tech radar: 'SomeNewTech'."
		]);
	});

	it('stays silent when every technology is not on hold', async () => {
		const messages = await build(declared('Java'), await loadedRadar(RADAR));
		expect(messages).toEqual([]);
	});

	it('stays silent when the radar is empty', async () => {
		const messages = await build(declared('Kafka'), await loadedRadar('[]'));
		expect(messages).toEqual([]);
	});

	it('stays silent when no radar is configured', async () => {
		const messages = await build(declared('Kafka'));
		expect(messages).toEqual([]);
	});

	it('checks the positional technology of an element', async () => {
		const content = `workspace {
    model {
        system = softwareSystem "System" {
            container "Container" "Description" Kafka
        }
    }
}`;
		const messages = await build(content, await loadedRadar(RADAR));
		expect(messages).toEqual(["On hold in the tech radar: 'Kafka'."]);
	});

	it('checks the technology of a relationship', async () => {
		const content = `workspace {
    model {
        a = softwareSystem "A"
        b = softwareSystem "B"
        a -> b "Uses" "Kafka"
    }
}`;
		const messages = await build(content, await loadedRadar(RADAR));
		expect(messages).toEqual(["On hold in the tech radar: 'Kafka'."]);
	});

	it('looks up the protocol of a relationship technology written with a port', async () => {
		const content = `workspace {
    model {
        a = softwareSystem "A"
        b = softwareSystem "B"
        a -> b "Uses" "TLS:1521"
    }
}`;
		const messages = await build(content, await loadedRadar(RADAR));
		expect(messages).toEqual([]);
	});

	it('checks the protocol of a relationship technology against the ring', async () => {
		const content = `workspace {
    model {
        a = softwareSystem "A"
        b = softwareSystem "B"
        a -> b "Uses" "Kafka:9092"
    }
}`;
		const messages = await build(content, await loadedRadar(RADAR));
		expect(messages).toEqual(["On hold in the tech radar: 'Kafka:9092'."]);
	});

	it('prefers a full match over the protocol of a relationship technology', async () => {
		const content = `workspace {
    model {
        a = softwareSystem "A"
        b = softwareSystem "B"
        a -> b "Uses" "TLS:1521"
    }
}`;
		const radar = await loadedRadar(JSON.stringify([
			{ label: 'TLS:1521', ring: { name: 'Hold' } },
			{ label: 'TLS', ring: { name: 'Adopt' } }
		]));
		const messages = await build(content, radar);
		expect(messages).toEqual(["On hold in the tech radar: 'TLS:1521'."]);
	});

	it('reports an unknown protocol of a relationship technology', async () => {
		const content = `workspace {
    model {
        a = softwareSystem "A"
        b = softwareSystem "B"
        a -> b "Uses" "Unknown:1521"
    }
}`;
		const messages = await build(content, await loadedRadar(RADAR));
		expect(messages).toEqual(["Not found in the tech radar: 'Unknown:1521'."]);
	});

	it('does not look up the protocol of an element technology', async () => {
		const messages = await build(declared('TLS:1521'), await loadedRadar(RADAR));
		expect(messages).toEqual(["Not found in the tech radar: 'TLS:1521'."]);
	});
});
