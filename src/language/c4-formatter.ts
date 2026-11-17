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

import type { LangiumDocument } from 'langium';
import type { Formatter } from 'langium/lsp';
import type {
    DocumentFormattingParams,
    DocumentOnTypeFormattingOptions,
    DocumentOnTypeFormattingParams,
    DocumentRangeFormattingParams,
    FormattingOptions,
    Range,
    TextEdit,
} from 'vscode-languageserver';

/**
 * Formats C4 DSL documents by aligning every line to its brace nesting level and
 * trimming trailing whitespace. Formatting is line based, so a whole document and
 * a selected range follow the same rules; lines that continue a string literal or
 * a block comment are left untouched because their whitespace is content. The
 * on-type entry point applies the same indentation to the current line only.
 */
export class C4Formatter implements Formatter {

    formatDocument(document: LangiumDocument, params: DocumentFormattingParams): TextEdit[] {
        return formatLines(document, params.options);
    }

    formatDocumentRange(document: LangiumDocument, params: DocumentRangeFormattingParams): TextEdit[] {
        return formatLines(document, params.options, params.range);
    }

    /**
     * Re-indents the current line after a trigger character is typed: a closing brace
     * outdents its own line, and a new line is indented to the block it starts in.
     * Only leading whitespace changes, so text being typed is never rewritten.
     */
    formatDocumentOnType(document: LangiumDocument, params: DocumentOnTypeFormattingParams): TextEdit[] {
        if ((document.parseResult.lexerErrors ?? []).length > 0) {
            return [];
        }

        const lines = document.textDocument.getText().split(/\r\n|\r|\n/);
        const lineNumber = Math.max(0, Math.min(params.position.line, lines.length - 1));
        const line = lines[lineNumber];
        const before = scanStateBefore(lines, lineNumber);
        if (before.inString || before.inBlockComment) {
            return [];
        }

        const scan = scanLine(line, before.inString, before.inBlockComment);
        const indent = indentUnit(params.options).repeat(Math.max(0, before.depth - scan.leadingClosers));
        const leading = /^[ \t]*/.exec(line)![0];
        if (leading === indent) {
            return [];
        }
        return [{
            range: {
                start: { line: lineNumber, character: 0 },
                end: { line: lineNumber, character: leading.length },
            },
            newText: indent,
        }];
    }

    get formatOnTypeOptions(): DocumentOnTypeFormattingOptions | undefined {
        return { firstTriggerCharacter: '}', moreTriggerCharacter: ['\n'] };
    }
}

interface LineScan {
    /** Opening braces outside strings and comments. */
    opens: number;
    /** Closing braces outside strings and comments. */
    closes: number;
    /** Closing braces before any other content, which outdent their own line. */
    leadingClosers: number;
    inString: boolean;
    inBlockComment: boolean;
}

/**
 * Re-indents the lines of `document`, or only the lines that intersect `range`.
 * Nesting depth is always scanned from the start of the document, so a range is
 * indented as it would be by a full-document format.
 */
function formatLines(document: LangiumDocument, options: FormattingOptions, range?: Range): TextEdit[] {
    // An unterminated string or comment makes the token boundaries unreliable, so
    // the brace scan below would be guessing where content starts and ends.
    if ((document.parseResult.lexerErrors ?? []).length > 0) {
        return [];
    }

    const lines = document.textDocument.getText().split(/\r\n|\r|\n/);
    const unit = indentUnit(options);

    const lastLine = Math.max(0, lines.length - 1);
    const from = range ? Math.max(0, Math.min(range.start.line, lastLine)) : 0;
    const to = range ? Math.max(0, Math.min(range.end.line, lastLine)) : lastLine;

    const edits: TextEdit[] = [];
    let depth = 0;
    let inString = false;
    let inBlockComment = false;

    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const startsInString = inString;
        const startsInBlockComment = inBlockComment;
        const scan = scanLine(line, inString, inBlockComment);
        inString = scan.inString;
        inBlockComment = scan.inBlockComment;

        if (index >= from && index <= to && !startsInString && !startsInBlockComment) {
            const indent = unit.repeat(Math.max(0, depth - scan.leadingClosers));
            const content = line.trimEnd().replace(/^[ \t]+/, '');
            // Blank lines are cleared instead of filled with the block indentation.
            const desired = content.length === 0 ? '' : indent + content;
            if (desired !== line) {
                edits.push({
                    range: {
                        start: { line: index, character: 0 },
                        end: { line: index, character: line.length },
                    },
                    newText: desired,
                });
            }
        }

        depth = Math.max(0, depth + scan.opens - scan.closes);
    }

    return edits;
}

/** The indentation string for one nesting level. */
function indentUnit(options: FormattingOptions): string {
    return options.insertSpaces ? ' '.repeat(Math.max(1, options.tabSize ?? 4)) : '\t';
}

/** Brace depth and open string/comment state after all lines before `line`. */
function scanStateBefore(lines: string[], line: number): { depth: number; inString: boolean; inBlockComment: boolean } {
    let depth = 0;
    let inString = false;
    let inBlockComment = false;
    for (let index = 0; index < line; index++) {
        const scan = scanLine(lines[index], inString, inBlockComment);
        inString = scan.inString;
        inBlockComment = scan.inBlockComment;
        depth = Math.max(0, depth + scan.opens - scan.closes);
    }
    return { depth, inString, inBlockComment };
}

/** Counts the structural braces of a line, ignoring strings and comments. */
function scanLine(line: string, inString: boolean, inBlockComment: boolean): LineScan {
    let string = inString;
    let comment = inBlockComment;
    let opens = 0;
    let closes = 0;
    let leadingClosers = 0;
    let contentSeen = false;

    for (let index = 0; index < line.length; index++) {
        const character = line[index];
        const next = line[index + 1];

        if (comment) {
            if (character === '*' && next === '/') {
                comment = false;
                index++;
            }
            continue;
        }

        if (string) {
            // A backslash escapes the next character, including a line break that
            // keeps the literal open.
            if (character === '\\') {
                index++;
            } else if (character === '"') {
                string = false;
            }
            continue;
        }

        if (character === '/' && next === '/') {
            break;
        }
        if (character === '/' && next === '*') {
            comment = true;
            index++;
            continue;
        }
        if (character === '"') {
            string = true;
            continue;
        }
        if (character === '{') {
            opens++;
            contentSeen = true;
        } else if (character === '}') {
            closes++;
            if (!contentSeen) {
                leadingClosers++;
            }
        } else if (character !== ' ' && character !== '\t') {
            contentSeen = true;
        }
    }

    return { opens, closes, leadingClosers, inString: string, inBlockComment: comment };
}
