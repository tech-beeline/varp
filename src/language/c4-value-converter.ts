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

import { isLeafCstNode, ValueConverter, CstNode, ValueType, GrammarAST } from "langium";

const PROPERTY_RULES = new Set(['PropertyKey', 'PropertyValue']);

function isPropertyRule(ruleCall: { rule?: { ref?: { name?: string } } }): boolean {
    const name = ruleCall.rule?.ref?.name;
    return name !== undefined && PROPERTY_RULES.has(name);
}

/**
 * Custom value converter for C4 DSL.
 * Strips the trailing '=' from ASSIGNMENT tokens used in element ID assignments
 * (e.g., `mySystem = person "Name"` → `mySystem`), while preserving '=' in
 * property key/value assignments where it's part of the syntax.
 */
export class C4ValueConverter implements ValueConverter {
    convert(input: string, cstNode: CstNode): ValueType {
        const tokenName = isLeafCstNode(cstNode) ? cstNode.tokenType.name : undefined;

        // Ordered dynamic step: `1:` carries its delimiter in the token; the order
        // value itself is stored without it.
        if (tokenName === 'STEP_ORDER') {
            return input.replace(/[ \t]*:$/, '');
        }

        if (tokenName === 'ASSIGNMENT') {
            let current: CstNode | undefined = cstNode.container;
            while (current) {
                const source = current.grammarSource;
                // Data type rules (`PropertyKey`/`PropertyValue`) concatenate their
                // tokens without an `Assignment` node in the CST, so the enclosing
                // rule has to be recognised by name; '=' is part of the property text.
                if (GrammarAST.isRuleCall(source) && isPropertyRule(source)) {
                    return input;
                }
                if (GrammarAST.isAssignment(source)) {
                    // Preserve '=' for property key/value assignments (name=value syntax)
                    const preserve = ['name', 'value', 'items', 'propertyKey', 'propertyValue'];
                    if (preserve.includes(source.feature)) {
                        return input;
                    }
                    // For element ID assignments (feature 'id'), strip the trailing '=' only
                    if (source.feature === 'id') {
                        return input.substring(0, input.length - 1).trim();
                    }
                }
                current = current.container;
            }
            return input.substring(0, input.length - 1).trim();
        }
        return input;
    }
}