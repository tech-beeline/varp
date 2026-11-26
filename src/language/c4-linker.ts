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

import { DefaultLinker, type AstNodeDescription, type DefaultReference, type LangiumDocument, type LinkingError, type ReferenceInfo } from 'langium';
import {
    isArchetypeInstance,
    isElementExtension,
    isImplicitRelationship,
    isRelationship,
    isSingleElementExpression,
} from '../generated/ast';
import { getBlockTokens } from './c4-tokens';

/**
 * Marker for a deployment group reference that names no declared group: such a
 * reference stays targetless and produces no diagnostic.
 */
const IGNORED_DEPLOYMENT_GROUP = Symbol('ignoredDeploymentGroup');

/**
 * Linker whose messages name what the document is missing.
 *
 * The default message prints the AST type of the reference target ("RelationshipMember",
 * "NamedElement"), which says nothing about the mistake. The cases below use the wording
 * of the reference implementation, and an unresolved archetype name is reported as an
 * unexpected token: an archetype instance starts with the archetype name, so in any block
 * that accepts instances a misspelled keyword parses as one.
 */
export class C4Linker extends DefaultLinker {
    /**
     * A deployment group reference that names no declared group is ignored by the
     * reference implementation (a single value after an instance may be a tag, and
     * an environment name is accepted for backwards compatibility), so it is not an
     * error here. The marker removes the entry from the reported diagnostics, while
     * the default `unlink` resets it on the next build, so a group declared later
     * links normally.
     */
    override async link(document: LangiumDocument, cancelToken?: Parameters<DefaultLinker['link']>[1]): Promise<void> {
        await super.link(document, cancelToken);
        for (const reference of document.references) {
            if (reference.error?.info.property === 'deploymentGroups') {
                (reference as DefaultReference as any)._ref = IGNORED_DEPLOYMENT_GROUP;
            }
        }
    }
    protected override createLinkingError(refInfo: ReferenceInfo, targetDescription?: AstNodeDescription): LinkingError {
        const error = super.createLinkingError(refInfo, targetDescription);
        const message = this.describeMissingTarget(refInfo);
        return message === undefined ? error : { ...error, message };
    }

    private describeMissingTarget(refInfo: ReferenceInfo): string | undefined {
        const container = refInfo.container;
        const name = refInfo.reference.$refText;
        if (isRelationship(container) || isImplicitRelationship(container)) {
            if (refInfo.property === 'source') {
                return `The source element "${name}" does not exist`;
            }
            if (refInfo.property === 'target') {
                return `The destination element "${name}" does not exist`;
            }
        }
        if (isElementExtension(container) && refInfo.property === 'target') {
            return `An element identified by "${name}" could not be found`;
        }
        if (isSingleElementExpression(container) && refInfo.property === 'element') {
            return `The element/relationship "${name}" does not exist`;
        }
        if (isArchetypeInstance(container) && refInfo.property === 'archetype') {
            const block = container.$container;
            const tokens = block === undefined ? undefined : getBlockTokens(block.$type);
            if (tokens !== undefined) {
                return `Unexpected token '${name}' (expected: ${tokens.join(', ')}). `
                    + `No archetype named '${name}' is defined.`;
            }
        }
        return undefined;
    }
}
