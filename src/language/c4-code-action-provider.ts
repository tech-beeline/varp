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
import type { CodeActionProvider } from 'langium/lsp';
import { CodeActionKind, TextEdit, type CodeAction, type CodeActionParams } from 'vscode-languageserver';
import { TECHNOLOGY_SUGGESTION, type TechnologySuggestionData } from './c4-validator';

/**
 * Offers quick fixes for technology diagnostics: a technology the radar knows
 * under another label is replaced with that label in place.
 */
export class C4CodeActionProvider implements CodeActionProvider {
    getCodeActions(document: LangiumDocument, params: CodeActionParams): CodeAction[] {
        const actions: CodeAction[] = [];
        for (const diagnostic of params.context.diagnostics) {
            const data = diagnostic.data as TechnologySuggestionData | undefined;
            if (data?.code !== TECHNOLOGY_SUGGESTION || !data.suggestion) continue;

            actions.push({
                title: `Replace with '${data.suggestion}'`,
                kind: CodeActionKind.QuickFix,
                diagnostics: [diagnostic],
                isPreferred: true,
                edit: {
                    changes: {
                        [document.textDocument.uri]: [TextEdit.replace(diagnostic.range, data.suggestion)]
                    }
                }
            });
        }
        return actions;
    }
}
