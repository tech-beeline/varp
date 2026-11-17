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
import { EmptyFileSystem, type LangiumDocument } from 'langium';
import { URI } from 'vscode-uri';
import type { FormattingOptions, Range, TextEdit } from 'vscode-languageserver';
import { createC4Services } from './c4-module';

const SPACES: FormattingOptions = { tabSize: 4, insertSpaces: true };

async function open(text: string) {
    const services = createC4Services({ connection: undefined as any, ...EmptyFileSystem }).C4;
    const uri = URI.parse('file:///format.dsl');
    const document = services.shared.workspace.LangiumDocumentFactory.fromString(text, uri);
    services.shared.workspace.LangiumDocuments.addDocument(document);
    await services.shared.workspace.DocumentBuilder.build([document]);
    return { services, document, uri };
}

function applyEdits(document: LangiumDocument, edits: TextEdit[]): string {
    const sorted = [...edits].sort((a, b) =>
        document.textDocument.offsetAt(b.range.start) - document.textDocument.offsetAt(a.range.start));
    let result = document.textDocument.getText();
    for (const edit of sorted) {
        const start = document.textDocument.offsetAt(edit.range.start);
        const end = document.textDocument.offsetAt(edit.range.end);
        result = result.slice(0, start) + edit.newText + result.slice(end);
    }
    return result;
}

async function format(text: string, options: FormattingOptions = SPACES): Promise<string> {
    const { services, document, uri } = await open(text);
    const edits = await services.lsp.Formatter!.formatDocument(document, {
        textDocument: { uri: uri.toString() },
        options,
    });
    return applyEdits(document, edits);
}

async function formatRange(text: string, range: Range, options: FormattingOptions = SPACES): Promise<string> {
    const { services, document, uri } = await open(text);
    const edits = await services.lsp.Formatter!.formatDocumentRange(document, {
        textDocument: { uri: uri.toString() },
        range,
        options,
    });
    return applyEdits(document, edits);
}

async function onType(text: string, line: number, ch: string, options: FormattingOptions = SPACES): Promise<string> {
    const { services, document, uri } = await open(text);
    const edits = await services.lsp.Formatter!.formatDocumentOnType(document, {
        textDocument: { uri: uri.toString() },
        position: { line, character: 0 },
        ch,
        options,
    });
    return applyEdits(document, edits);
}

const UNFORMATTED = [
    'workspace {',
    'model {',
    's = softwareSystem "S" {',
    'tags "x"   ',
    '}',
    '}',
    '}',
].join('\n');

const FORMATTED = [
    'workspace {',
    '    model {',
    '        s = softwareSystem "S" {',
    '            tags "x"',
    '        }',
    '    }',
    '}',
].join('\n');

describe('C4 formatter', () => {

    it('indents lines to their brace nesting level and trims trailing whitespace', async () => {
        expect(await format(UNFORMATTED)).toBe(FORMATTED);
    });

    it('leaves an already formatted document unchanged', async () => {
        const { services, document, uri } = await open(FORMATTED);
        const edits = await services.lsp.Formatter!.formatDocument(document, {
            textDocument: { uri: uri.toString() },
            options: SPACES,
        });
        expect(edits).toEqual([]);
    });

    it('ignores braces inside strings and comments', async () => {
        const text = [
            'workspace {',
            '  model {',
            '      s = softwareSystem "A { B }" {',
            '          tags "}"',
            '          // }',
            '          /* { */',
            '      }',
            '  }',
            '}',
        ].join('\n');

        expect(await format(text)).toBe([
            'workspace {',
            '    model {',
            '        s = softwareSystem "A { B }" {',
            '            tags "}"',
            '            // }',
            '            /* { */',
            '        }',
            '    }',
            '}',
        ].join('\n'));
    });

    it('does not re-indent lines that continue a string literal', async () => {
        const text = [
            'workspace {',
            '  model {',
            '      s = softwareSystem "Software \\',
            'System" {',
            '          tags "x"',
            '      }',
            '  }',
            '}',
        ].join('\n');

        expect(await format(text)).toBe([
            'workspace {',
            '    model {',
            '        s = softwareSystem "Software \\',
            'System" {',
            '            tags "x"',
            '        }',
            '    }',
            '}',
        ].join('\n'));
    });

    it('leaves a document with lexical errors unchanged', async () => {
        const text = [
            'workspace {',
            '    model {',
            '        s = softwareSystem "S',
            '    }',
            '}',
        ].join('\n');

        expect(await format(text)).toBe(text);
    });

    it('formats only the requested range but indents it from the document start', async () => {
        const text = [
            'workspace {',
            '    model {',
            's = softwareSystem "S"',
            '        t = softwareSystem "T"',
            '    }',
            '}',
        ].join('\n');

        const result = await formatRange(text, {
            start: { line: 2, character: 0 },
            end: { line: 2, character: 0 },
        });

        expect(result).toBe([
            'workspace {',
            '    model {',
            '        s = softwareSystem "S"',
            '        t = softwareSystem "T"',
            '    }',
            '}',
        ].join('\n'));
    });

    it('uses tabs when the editor does not insert spaces', async () => {
        expect(await format(UNFORMATTED, { tabSize: 4, insertSpaces: false })).toBe([
            'workspace {',
            '\tmodel {',
            '\t\ts = softwareSystem "S" {',
            '\t\t\ttags "x"',
            '\t\t}',
            '\t}',
            '}',
        ].join('\n'));
    });

    it('outdents a closing brace together with a trailing comment', async () => {
        const text = [
            'workspace {',
            '    model {',
            '        s = softwareSystem "S"',
            '            } // end of model',
            '}',
        ].join('\n');

        expect(await format(text)).toBe([
            'workspace {',
            '    model {',
            '        s = softwareSystem "S"',
            '    } // end of model',
            '}',
        ].join('\n'));
    });

    describe('on type', () => {

        it('advertises the closing brace and newline as triggers', async () => {
            const { services } = await open(FORMATTED);
            expect(services.lsp.Formatter!.formatOnTypeOptions).toEqual({
                firstTriggerCharacter: '}',
                moreTriggerCharacter: ['\n'],
            });
        });

        it('outdents the closing brace on its own line', async () => {
            const text = [
                'workspace {',
                '    model {',
                '        s = softwareSystem "S"',
                '            }',
                '}',
            ].join('\n');

            expect(await onType(text, 3, '}')).toBe([
                'workspace {',
                '    model {',
                '        s = softwareSystem "S"',
                '    }',
                '}',
            ].join('\n'));
        });

        it('indents a new empty line to the block level', async () => {
            const text = [
                'workspace {',
                '    model {',
                '',
                '        s = softwareSystem "S"',
                '    }',
                '}',
            ].join('\n');

            expect(await onType(text, 2, '\n')).toBe([
                'workspace {',
                '    model {',
                '        ', // the new line keeps only its indentation
                '        s = softwareSystem "S"',
                '    }',
                '}',
            ].join('\n'));
        });

        it('does nothing when the line is already indented correctly', async () => {
            const text = [
                'workspace {',
                '    model {',
                '        s = softwareSystem "S"',
                '    }',
                '}',
            ].join('\n');

            expect(await onType(text, 3, '}')).toBe(text);
        });

        it('leaves a line that continues a string literal untouched', async () => {
            const text = [
                'workspace {',
                '    model {',
                '        s = softwareSystem "Software \\',
                'System"',
                '    }',
                '}',
            ].join('\n');

            expect(await onType(text, 3, '\n')).toBe(text);
        });
    });
});
