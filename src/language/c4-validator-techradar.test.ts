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
import { CodeActionKind, TextEdit, type CodeAction } from 'vscode-languageserver';
import { createC4Services } from './c4-module';
import { HttpCache } from './http-cache';
import { TechRadar } from './c4-techradar';
import { C4CodeActionProvider } from './c4-code-action-provider';

const RADAR = JSON.stringify([
	{ label: 'Kafka', ring: { id: 1, name: 'Hold', order: 1 } },
	{ label: 'COBOL', ring: { id: 1, name: 'Hold', order: 1 } },
	{ label: 'Angular', ring: { id: 2, name: 'Assess', order: 2 } },
	{ label: 'Java', ring: { id: 4, name: 'Adopt', order: 4 } },
	{ label: 'TLS', ring: { id: 4, name: 'Adopt', order: 4 } },
	{ label: 'PostgreSQL', ring: { id: 4, name: 'Adopt', order: 4 } }
]);

/** Builds the document with the given radar. */
async function buildDocument(content: string, radar?: TechRadar) {
	const services = createC4Services({ connection: undefined as any, ...EmptyFileSystem }).C4;
	if (radar) services.validation.C4Validator.techRadar = radar;
	const doc = services.shared.workspace.LangiumDocumentFactory.fromString(content, URI.parse('file:///techradar.dsl'));
	services.shared.workspace.LangiumDocuments.addDocument(doc);
	await services.shared.workspace.DocumentBuilder.build([doc], { validation: true });
	return doc;
}

function messageOf(diagnostic: { message: string | { value: string } }): string {
	return typeof diagnostic.message === 'string' ? diagnostic.message : diagnostic.message.value;
}

/** Builds the document with the given radar and returns its diagnostic messages. */
async function build(content: string, radar?: TechRadar): Promise<string[]> {
	const doc = await buildDocument(content, radar);
	return (doc.diagnostics ?? []).map(messageOf);
}

/** Builds the document and returns each message with the source text its range covers. */
async function buildRanges(content: string, radar: TechRadar): Promise<Array<{ message: string; text: string }>> {
	const doc = await buildDocument(content, radar);
	const document = doc.textDocument;
	return (doc.diagnostics ?? []).map(diagnostic => ({
		message: messageOf(diagnostic),
		text: content.slice(document.offsetAt(diagnostic.range.start), document.offsetAt(diagnostic.range.end))
	}));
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

	it('warns about each held technology of a declaration', async () => {
		const messages = await build(declared('Kafka, COBOL'), await loadedRadar(RADAR));
		expect(messages).toEqual([
			"On hold in the tech radar: 'Kafka'.",
			"On hold in the tech radar: 'COBOL'."
		]);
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

	it('reports each restricted technology on its own', async () => {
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

describe('technology on dynamic view steps', () => {
	const step = (technology: string) => `workspace {
    model {
        a = softwareSystem "A" {
            c = container "C"
        }
        b = softwareSystem "B" {
            d = container "D"
        }
        c -> d "Sends"
    }
    views {
        dynamic a "Scenario" {
            c -> d "Step" "${technology}"
        }
    }
}`;

	const stepWithProperty = (technology: string) => `workspace {
    model {
        a = softwareSystem "A" {
            c = container "C"
        }
        b = softwareSystem "B" {
            d = container "D"
        }
        c -> d "Sends"
    }
    views {
        dynamic a "Scenario" {
            c -> d "Step" {
                technology "${technology}"
            }
        }
    }
}`;

	it('checks the positional technology of a step', async () => {
		const messages = await build(step('Kafka'), await loadedRadar(RADAR));
		expect(messages).toEqual(["On hold in the tech radar: 'Kafka'."]);
	});

	it('looks up the protocol of a step technology written with a port', async () => {
		const messages = await build(step('TLS:1521'), await loadedRadar(RADAR));
		expect(messages).toEqual([]);
	});

	it('reports an unknown protocol of a step technology', async () => {
		const messages = await build(step('Unknown:1521'), await loadedRadar(RADAR));
		expect(messages).toEqual(["Not found in the tech radar: 'Unknown:1521'."]);
	});

	it('checks the technology declared as a property of a step', async () => {
		const messages = await build(stepWithProperty('Kafka'), await loadedRadar(RADAR));
		expect(messages).toEqual(["On hold in the tech radar: 'Kafka'."]);
	});

	it('suggests a radar label for a step property technology', async () => {
		const messages = await build(stepWithProperty('Postgress'), await loadedRadar(RADAR));
		expect(messages).toEqual(["Not found in the tech radar: 'Postgress'. Did you mean 'PostgreSQL'?"]);
	});

	it('looks up the protocol of a step property technology', async () => {
		const messages = await build(stepWithProperty('TLS:1521'), await loadedRadar(RADAR));
		expect(messages).toEqual([]);
	});
});

describe('technology highlight', () => {
	it('underlines only the offending name of a technology list', async () => {
		const ranges = await buildRanges(declared('Kafka, Java'), await loadedRadar(RADAR));
		expect(ranges).toEqual([
			{ message: "On hold in the tech radar: 'Kafka'.", text: 'Kafka' }
		]);
	});

	it('underlines the positional technology without its quotes', async () => {
		const ranges = await buildRanges(declared('Kafka'), await loadedRadar(RADAR));
		expect(ranges).toEqual([
			{ message: "On hold in the tech radar: 'Kafka'.", text: 'Kafka' }
		]);
	});

	it('underlines a technology declared as a property', async () => {
		const content = `workspace {
    model {
        system = softwareSystem "System" {
            container "Container" {
                technology "Kafka"
            }
        }
    }
}`;
		const ranges = await buildRanges(content, await loadedRadar(RADAR));
		expect(ranges).toEqual([
			{ message: "On hold in the tech radar: 'Kafka'.", text: 'Kafka' }
		]);
	});

	it('underlines the technology of a relationship with a port', async () => {
		const content = `workspace {
    model {
        a = softwareSystem "A"
        b = softwareSystem "B"
        a -> b "Uses" "Kafka:9092"
    }
}`;
		const ranges = await buildRanges(content, await loadedRadar(RADAR));
		expect(ranges).toEqual([
			{ message: "On hold in the tech radar: 'Kafka:9092'.", text: 'Kafka:9092' }
		]);
	});

	it('underlines every part of a comma-separated relationship technology', async () => {
		const content = `workspace {
    model {
        a = softwareSystem "A"
        b = softwareSystem "B"
        a -> b "Uses" "Kafka", "COBOL"
    }
}`;
		const ranges = await buildRanges(content, await loadedRadar(RADAR));
		expect(ranges).toEqual([
			{ message: "On hold in the tech radar: 'Kafka'.", text: 'Kafka' },
			{ message: "On hold in the tech radar: 'COBOL'.", text: 'COBOL' }
		]);
	});
});

describe('technology quick fix', () => {
	async function actions(technology: string): Promise<CodeAction[]> {
		const doc = await buildDocument(declared(technology), await loadedRadar(RADAR));
		const diagnostic = (doc.diagnostics ?? [])[0];
		const provider = new C4CodeActionProvider();
		return await provider.getCodeActions(doc, {
			textDocument: { uri: doc.textDocument.uri },
			range: diagnostic.range,
			context: { diagnostics: [diagnostic] }
		}) as CodeAction[];
	}

	it('replaces the technology with the radar label', async () => {
		const doc = await buildDocument(declared('PostgreSQL 14'), await loadedRadar(RADAR));
		const diagnostic = (doc.diagnostics ?? [])[0];
		const provider = new C4CodeActionProvider();
		const result = await provider.getCodeActions(doc, {
			textDocument: { uri: doc.textDocument.uri },
			range: diagnostic.range,
			context: { diagnostics: [diagnostic] }
		}) as CodeAction[];

		expect(result).toHaveLength(1);
		expect(result[0].title).toBe("Replace with 'PostgreSQL'");
		expect(result[0].kind).toBe(CodeActionKind.QuickFix);
		expect(result[0].edit?.changes?.[doc.textDocument.uri]).toEqual([
			TextEdit.replace(diagnostic.range, 'PostgreSQL')
		]);
	});

	it('offers no replacement when no radar label is close', async () => {
		expect(await actions('SomeNewTech')).toEqual([]);
	});
});
