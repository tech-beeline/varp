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

import { AstNode, AstUtils, GrammarUtils, isAstNode, WorkspaceCache, type ValidationAcceptor, type ValidationChecks } from 'langium';
import { URI } from 'vscode-uri';
import { Range, type DiagnosticRelatedInformation } from 'vscode-languageserver';
import { StyleDescriptionProperty, InstancesProperty, isArchetypeDefinition, isArchetypeInstance, isComponent, isComponentView, isContainer, isContainerInstance, isContainerView, isCustomElement, isCustomView, isDeploymentGroup, isGenericInstance, isDeploymentNode, isDeploymentView, isDynamicView, isDynamicStep, isParallelStepBlock, isElementExtension, isFilteredView, isImageView, isInfrastructureNode, isNamedElement, isPerson, isRelationship, isSoftwareSystem, isGroup, isSoftwareSystemInstance, isSystemContextView, isSystemLandscapeView, NamedElement, ViewsBlock, type C4AstType, type C4Document, type Workspace, PropertyItem, isDeploymentEnvironment, Include, SoftwareSystem, IconProperty, ThemeProperty, DocsDirective, AdrsDirective, PositionProperty, OpacityProperty, ThicknessProperty, FontSizeProperty, WidthProperty, HeightProperty, StrokeWidthProperty, AutoLayoutProperty, TerminologyBlock, HealthCheck, DeploymentNode, Group, isPropertiesBlock, isModelBlock, ModelBlock, isPropertyItem, IconPositionProperty, isImplicitRelationship, isImpliedRelationshipsProperty, type StringLiteralExpression, isElementEqExpression, isElementNotEqExpression, isBinaryExpression, isSingleElementExpression, isStringLiteralExpression, isExcludeProperty, type ExcludeProperty, type ViewExpression } from '../generated/ast';
import type { C4Services } from './c4-module';
import { getBlockTokens, isTypeAllowedInBlock } from './c4-tokens';
import * as includeResolver from './c4-include-resolver';
import { C4Utils, archetypeInstanceType, declaredIdentifier } from './c4-utils';
import type { ViewKeyProvider } from './c4-viewkey-provider';
import { parseQuotedFilterText } from './c4-quoted-filter';
import { canonicalElementName, findDuplicateRelationships, type DeclaredRelationship } from './c4-implied-relationships';
import type { TechRadar, TechRadarRings } from './c4-techradar';
import { suggestTechnology } from './c4-techradar';

/** Normalizes lowercase shape names to Structurizr PascalCase format (Box, RoundedBox, Cylinder, etc.) */
export const SHAPE_NORMALIZE: Record<string, string> = {
    'box': 'Box',
    'roundedbox': 'RoundedBox',
    'circle': 'Circle',
    'ellipse': 'Ellipse',
    'hexagon': 'Hexagon',
    'diamond': 'Diamond',
    'cylinder': 'Cylinder',
    'bucket': 'Bucket',
    'pipe': 'Pipe',
    'person': 'Person',
    'robot': 'Robot',
    'folder': 'Folder',
    'webbrowser': 'WebBrowser',
    'window': 'Window',
    'terminal': 'Terminal',
    'shell': 'Shell',
    'mobiledeviceportrait': 'MobileDevicePortrait',
    'mobiledevicelandscape': 'MobileDeviceLandscape',
    'component': 'Component'
};

const VALID_SHAPES = new Set(Object.keys(SHAPE_NORMALIZE));

/** Root-level document properties that stay valid next to a workspace. */
const ROOT_ALLOWED_KEYS = new Set([
    'workspaces', 'includes', 'constants', 'scripts', 'plugins', 'impliedRelationships'
]);

/** AST types a relationship can be declared against; groups and documents are containers only. */
const RELATIONSHIP_MEMBER_TYPES = new Set<string>([
    'Person', 'SoftwareSystem', 'Container', 'Component', 'DeploymentNode', 'InfrastructureNode',
    'SoftwareSystemInstance', 'ContainerInstance', 'CustomElement', 'ArchetypeInstance', 'GenericInstance'
]);

/** Normalizes lowercase border style names to PascalCase (Solid, Dashed, Dotted) */
export const BORDER_NORMALIZE: Record<string, string> = {
    'solid': 'Solid',
    'dashed': 'Dashed',
    'dotted': 'Dotted'
};

const VALID_BORDER_STYLES = new Set(Object.keys(BORDER_NORMALIZE));

/** Icon position values, normalized to the PascalCase the model serializes them as. */
export const ICON_POSITION_NORMALIZE: Record<string, string> = {
    top: 'Top',
    bottom: 'Bottom',
    left: 'Left'
};

// Positions an element style icon can be placed at, as the model supports them
const VALID_ICON_POSITIONS = new Set(Object.keys(ICON_POSITION_NORMALIZE));

/**
 * Whether implied relationships are enabled at the given offset. The directives apply from
 * their position onwards, and are enabled unless a directive turns them off.
 */
function impliedRelationshipsEnabledAt(flags: Array<{ offset: number, enabled: boolean }>, offset: number): boolean {
    let enabled = true;
    for (const flag of flags) {
        if (flag.offset > offset) break;
        enabled = flag.enabled;
    }
    return enabled;
}

/** Normalizes lowercase routing names to PascalCase (Direct, Orthogonal, Curved) */
export const ROUTING_NORMALIZE: Record<string, string> = {
    'direct': 'Direct',
    'orthogonal': 'Orthogonal',
    'curved': 'Curved'
};

/** Set of valid CSS named colors for validation of color properties */
const CSS_NAMED_COLORS = new Set([
    'aliceblue','antiquewhite','aqua','aquamarine','azure','beige','bisque','black','blanchedalmond','blue',
    'blueviolet','brown','burlywood','cadetblue','chartreuse','chocolate','coral','cornflowerblue','cornsilk',
    'crimson','cyan','darkblue','darkcyan','darkgoldenrod','darkgray','darkgrey','darkgreen','darkkhaki',
    'darkmagenta','darkolivegreen','darkorange','darkorchid','darkred','darksalmon','darkseagreen',
    'darkslateblue','darkslategray','darkslategrey','darkturquoise','darkviolet','deeppink','deepskyblue',
    'dimgray','dimgrey','dodgerblue','firebrick','floralwhite','forestgreen','fuchsia','gainsboro',
    'ghostwhite','gold','goldenrod','gray','grey','green','greenyellow','honeydew','hotpink','indianred',
    'indigo','ivory','khaki','lavender','lavenderblush','lawngreen','lemonchiffon','lightblue','lightcoral',
    'lightcyan','lightgoldenrodyellow','lightgray','lightgrey','lightgreen','lightpink','lightsalmon',
    'lightseagreen','lightskyblue','lightslategray','lightslategrey','lightsteelblue','lightyellow','lime',
    'limegreen','linen','magenta','maroon','mediumaquamarine','mediumblue','mediumorchid','mediumpurple',
    'mediumseagreen','mediumslateblue','mediumspringgreen','mediumturquoise','mediumvioletred','midnightblue',
    'mintcream','mistyrose','moccasin','navajowhite','navy','oldlace','olive','olivedrab','orange','orangered',
    'orchid','palegoldenrod','palegreen','paleturquoise','palevioletred','papayawhip','peachpuff','peru','pink',
    'plum','powderblue','purple','red','rosybrown','royalblue','saddlebrown','salmon','sandybrown','seagreen',
    'seashell','sienna','silver','skyblue','slateblue','slategray','slategrey','snow','springgreen','steelblue',
    'tan','teal','thistle','tomato','transparent','turquoise','violet','wheat','white','whitesmoke','yellow','yellowgreen'
]);

/**
 * Registers all validation checks for the C4 language with the Langium validation registry.
 * Maps each AST node type to its validation function(s).
 */
export function registerValidationChecks(services: C4Services) {
    const registry = services.validation.ValidationRegistry;
    const validator = services.validation.C4Validator;
    validator.sharedServices = services.shared;
    validator.viewKeyProvider = services.workspace.ViewKeyProvider;
    validator.techRadar = services.techRadar.TechRadar;

    const checks: ValidationChecks<C4AstType> = {
        IconPositionProperty: [
            (node, accept) => validator.checkIconPosition(node, accept)
        ],
        PropertyItem: [
            (node, accept) => validator.checkPropertyItem(node, accept),
            (node, accept) => validator.checkGroupSeparatorProperty(node, accept)
        ],

        C4Document: [
            (node, accept) => validator.checkUniqueElementsInDocument(node, accept),
            (node, accept) => validator.checkUniqueViewKeys(node, accept),
            (node, accept) => validator.checkOnlyOneDefaultView(node, accept),
            (node, accept) => validator.checkSingleWorkspace(node, accept),
            (node, accept) => validator.checkRootContentOutsideWorkspace(node, accept),
            (node, accept) => validator.checkDuplicateRelationships(node, accept),
            (node, accept) => validator.checkWorkspaceDefinition(node, accept),
            (node, accept) => validator.checkTechnologiesAgainstRadar(node, accept)
        ],
        ModelBlock: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'ModelBlock')
        ],
        SoftwareSystem: [
            (node, accept) => validator.checkUniqueContainersInSystem(node, accept),
            (node, accept) => validator.checkIncludeElements(node, accept, 'SoftwareSystem')
        ],
        Container: [
            (node, accept) => validator.checkUniqueComponentsInContainer(node, accept),
            (node, accept) => validator.checkIncludeElements(node, accept, 'Container')
        ],
        Component: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'Component')
        ],
        DeploymentEnvironment: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'DeploymentEnvironment')
        ],
        DeploymentNode: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'DeploymentNode'),
            (node, accept) => validator.checkDeploymentInstances(node, accept)
        ],
        InfrastructureNode: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'InfrastructureNode')
        ],
        Person: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'Person')
        ],
        SoftwareSystemInstance: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'SoftwareSystemInstance')
        ],
        ContainerInstance: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'ContainerInstance')
        ],
        ViewsBlock: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'ViewsBlock'),
            (node, accept) => validator.checkViewsBlock(node, accept)
        ],
        GenericInstance: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'GenericInstance'),
            (node, accept) => validator.checkGenericInstanceTarget(node, accept)
        ],
        SystemLandscapeView: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'SystemLandscapeView')
        ],
        SystemContextView: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'SystemContextView'),
            (node, accept) => validator.checkSoftwareSystemViewScope(node, accept)
        ],
        ContainerView: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'ContainerView'),
            (node, accept) => validator.checkSoftwareSystemViewScope(node, accept)
        ],
        ComponentView: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'ComponentView'),
            (node, accept) => validator.checkContainerViewScope(node, accept)
        ],
        DeploymentView: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'DeploymentView'),
            (node, accept) => validator.checkSoftwareSystemViewScope(node, accept),
            (node, accept) => validator.checkDeploymentEnvironmentScope(node, accept)
        ],
        DynamicView: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'DynamicView'),
            (node, accept) => validator.checkDynamicViewScope(node, accept)
        ],
        FilteredView: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'FilteredView'),
            (node, accept) => validator.checkFilteredViewBaseKey(node, accept)
        ],
        CustomView: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'CustomView')
        ],
        ImageView: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'ImageView'),
            (node, accept) => validator.checkImageViewScope(node, accept)
        ],
        StringLiteralExpression: [
            (node, accept) => validator.checkQuotedViewExpression(node, accept)
        ],
        ExcludeProperty: [
            (node, accept) => validator.checkExcludeExpressions(node, accept)
        ],
        PropertiesBlock: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'PropertiesBlock')
        ],
        Relationship: [
            (node, accept) => validator.checkRelationshipBlockIncludeElements(node, accept)
        ],
        ImplicitRelationship: [
            (node, accept) => validator.checkRelationshipBlockIncludeElements(node, accept)
        ],
        ArchetypesBlock: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'ArchetypesBlock')
        ],
        ArchetypeDefinition: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'ArchetypeDefinition')
        ],
        ArchetypeInstance: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'ArchetypeInstance')
        ],
        ConfigurationBlock: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'ConfigurationBlock')
        ],
        StylesBlock: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'StylesBlock')
        ],
        LightStyleBlock: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'LightStyleBlock')
        ],
        DarkStyleBlock: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'DarkStyleBlock')
        ],
        StyleDescriptionProperty: [
            (node, accept) => validator.checkStyleDescription(node, accept)
        ],
        MetadataProperty: [
            (node, accept) => validator.checkMetadataProperty(node, accept)
        ],
        ColorProperty: [
            (node, accept) => validator.checkColorValue(node, accept)
        ],
        BackgroundProperty: [
            (node, accept) => validator.checkColorValue(node, accept)
        ],
        StrokeProperty: [
            (node, accept) => validator.checkColorValue(node, accept)
        ],
        ShapeProperty: [
            (node, accept) => validator.checkShapeValue(node, accept)
        ],
        LineStyleProperty: [
            (node, accept) => validator.checkBorderStyle(node, accept)
        ],
        JumpProperty: [
            (node, accept) => validator.checkJumpValue(node, accept)
        ],
        DashedProperty: [
            (node, accept) => validator.checkDashedValue(node, accept)
        ],
        RoutingProperty: [
            (node, accept) => validator.checkRoutingValue(node, accept)
        ],
        InstancesProperty: [
            (node, accept) => validator.checkInstancesValue(node, accept)
        ],
        PositionProperty: [
            (node, accept) => validator.checkPositionProperty(node, accept)
        ],
        OpacityProperty: [
            (node, accept) => validator.checkOpacityProperty(node, accept)
        ],
        ThicknessProperty: [
            (node, accept) => validator.checkThicknessProperty(node, accept)
        ],
        FontSizeProperty: [
            (node, accept) => validator.checkFontSizeProperty(node, accept)
        ],
        WidthProperty: [
            (node, accept) => validator.checkWidthProperty(node, accept)
        ],
        HeightProperty: [
            (node, accept) => validator.checkHeightProperty(node, accept)
        ],
        StrokeWidthProperty: [
            (node, accept) => validator.checkStrokeWidthProperty(node, accept)
        ],
        AutoLayoutProperty: [
            (node, accept) => validator.checkAutoLayout(node, accept)
        ],
        HealthCheck: [
            (node, accept) => validator.checkHealthCheck(node, accept)
        ],
        TerminologyBlock: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'TerminologyBlock'),
            (node, accept) => validator.checkTerminologyMetadata(node, accept)
        ],
        RelationshipStyle: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'RelationshipStyle')
        ],
        PerspectivesBlock: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'PerspectivesBlock')
        ],
        Perspective: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'Perspective')
        ],
        ParallelStepBlock: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'ParallelStepBlock')
        ],
        DynamicStep: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'DynamicStep'),
            (node, accept) => validator.checkDynamicStepParticipants(node, accept)
        ],
        AnimationProperty: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'AnimationProperty')
        ],
        ElementExtension: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'ElementExtension'),
            (node, accept) => validator.checkElementExtensionTarget(node, accept)
        ],
        ElementsDirective: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'ElementsDirective')
        ],
        RelationshipsDirective: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'RelationshipsDirective')
        ],
        RelationshipExtension: [
            (node, accept) => validator.checkIncludeElements(node, accept, 'RelationshipExtension')
        ],
        Group: [
            (node, accept) => validator.checkGroupElements(node, accept),
            (node, accept) => validator.checkGroupIncludeElements(node, accept),
            (node, accept) => validator.checkNestedGroup(node, accept)
        ],
        Include: [
            (node, accept) => validator.checkPathCharacters(node, accept, 'file'),
            (node, accept) => validator.checkIncludeTarget(node, accept)
        ],
        DocsDirective: [
            (node, accept) => validator.checkPathCharacters(node, accept, 'path')
        ],
        AdrsDirective: [
            (node, accept) => validator.checkPathCharacters(node, accept, 'path')
        ],
        ThemeProperty: [
            (node, accept) => validator.checkPathCharacters(node, accept, 'value')
        ],
        IconProperty: [
            (node, accept) => validator.checkPathCharacters(node, accept, 'value')
        ],
        Workspace: [
            (node, accept) => validator.checkWorkspaceMetadata(node, accept),
            (node, accept) => validator.checkPathCharacters(node, accept, 'extendsUri')
        ]
    };
    registry.register(checks, validator);
}

/** A recorded name or identifier occurrence: its declaring document, its node and the node to anchor a diagnostic to. */
interface DuplicateOccurrence {
    docUri?: string;
    anchor: any;
    node: AstNode;
}

/** Related location pointing at another place in the workspace that a diagnostic refers to. */
function relatedLocation(node: AstNode, message: string): DiagnosticRelatedInformation[] | undefined {
    const range = node.$cstNode?.range;
    const uri = AstUtils.getDocument(node)?.uri.toString();
    return range && uri ? [{ location: { uri, range }, message }] : undefined;
}

const FIRST_DECLARED_HERE = 'First declared here';

/** A top-level element collected for uniqueness checks, together with its occurrence. */
interface CollectedTopLevelElement extends DuplicateOccurrence {
    element: any;
}

/** Diagnostic code of a technology the radar knows under a different label. */
export const TECHNOLOGY_SUGGESTION = 'technology-suggestion';

/** Payload of a technology diagnostic that offers a replacement label. */
export interface TechnologySuggestionData {
    code: typeof TECHNOLOGY_SUGGESTION;
    suggestion: string;
}

/** A technology name with the offsets that spell it inside its property token. */
interface TechnologySpan {
    name: string;
    /** Offsets inside the token; undefined when the name cannot be mapped to it. */
    start?: number;
    end?: number;
}

/** A `technology` value together with the AST node it was declared on. */
interface TechnologySource extends TechnologySpan {
    node: AstNode;
    property: string;
    /** Index within an array property (`technologyParts`). */
    index?: number;
}

/**
 * Looks a technology up in the radar. A relationship technology may name the
 * protocol and the port joined by a colon (`TLS:1521`): the full value is
 * checked first, and only when it is unknown is the part before the colon
 * looked up.
 */
function radarRingOf(rings: TechRadarRings, name: string, allowProtocolPort: boolean): string | undefined {
    const direct = rings.get(name.toLowerCase());
    if (direct !== undefined) return direct.ring;
    if (!allowProtocolPort) return undefined;

    const separator = name.indexOf(':');
    if (separator <= 0) return undefined;
    const protocol = name.slice(0, separator).trim();
    return protocol ? rings.get(protocol.toLowerCase())?.ring : undefined;
}

/**
 * Splits a technology value on commas and records where each name starts and
 * ends in the raw token, so a diagnostic can underline the name itself instead
 * of the whole value.
 */
function splitTechnology(raw: string): TechnologySpan[] {
    const text = C4Utils.stripQuotes(raw);
    if (!text) return [];
    // stripQuotes also unescapes, so the cleaned text is not always a substring.
    // When it is, offsets in the cleaned text translate to the token one-to-one.
    const base = raw.indexOf(text);
    const spans: TechnologySpan[] = [];
    let cursor = 0;
    for (const chunk of text.split(',')) {
        const name = chunk.trim();
        if (name) {
            const start = base < 0 ? undefined : base + cursor + chunk.indexOf(name);
            spans.push({ name, start, end: start === undefined ? undefined : start + name.length });
        }
        cursor += chunk.length + 1;
    }
    return spans;
}

/**
 * Collects the technologies an element or relationship declares, keeping the
 * origin of each value so a diagnostic can be anchored to it.
 */
function technologySources(node: AstNode): TechnologySource[] {
    const record = node as unknown as Record<string, unknown>;
    const sources: TechnologySource[] = [];

    const push = (raw: unknown, origin: AstNode, property: string, index?: number) => {
        if (typeof raw !== 'string') return;
        for (const span of splitTechnology(raw)) {
            sources.push({ ...span, node: origin, property, index });
        }
    };

    push(record.technology, node, 'technology');
    for (const items of [record.techProps, record.techProp]) {
        // A dynamic step names its property `techProp` (singular); every other
        // element and relationship uses `techProps`.
        for (const item of (items as any[] | undefined) ?? []) {
            push(item?.value, item as AstNode, 'value');
        }
    }
    ((record.technologyParts as unknown[] | undefined) ?? []).forEach((part, index) => {
        push(part, node, 'technologyParts', index);
    });
    return sources;
}

/** Range of the name inside its property token, or `undefined` when unavailable. */
function technologyRange(source: TechnologySource): Range | undefined {
    if (source.start === undefined || source.end === undefined) return undefined;
    const token = GrammarUtils.findNodeForProperty(source.node.$cstNode, source.property, source.index);
    const document = AstUtils.getDocument(source.node);
    if (!token || !document) return undefined;
    return Range.create(
        document.textDocument.positionAt(token.offset + source.start),
        document.textDocument.positionAt(token.offset + source.end)
    );
}

/** Whether the document declares any node at all; an empty or comment-only file declares none. */
function hasDeclarations(doc: C4Document): boolean {
    const record = doc as unknown as Record<string, unknown>;
    return Object.entries(record).some(([key, value]) =>
        !key.startsWith('$') && Array.isArray(value) && value.length > 0);
}

/**
 * Declared targets an `!element` identifier may resolve to, collected once per
 * workspace root: element ids and names, group ids, and whether the workspace pulls
 * in other files through `!include` or `extends`.
 */
interface ElementExtensionScope {
    elementKeys: Set<string>;
    groupIds: Set<string>;
    deploymentGroupIds: Set<string>;
    hasIncludes: boolean;
    hasExtends: boolean;
}

/**
 * Validates C4 DSL semantics: element uniqueness, include file consistency,
 * property constraints (colors, shapes, borders), view key uniqueness, etc.
 * Registered via registerValidationChecks() for all AST node types.
 */
export class C4Validator {
    public sharedServices: any;
    public viewKeyProvider?: ViewKeyProvider;
    public techRadar?: TechRadar;
    /** Workspace-wide `structurizr.groupSeparator` lookup, evicted on any workspace update. */
    private groupSeparatorCache?: WorkspaceCache<string, boolean>;
    /** `!element` target candidates per workspace root, evicted on any workspace update. */
    private elementExtensionScopeCache?: WorkspaceCache<string, ElementExtensionScope>;

    /** Formats an error message for unexpected tokens or disallowed element types in a block */
    private formatIncludeError(blockType: string, item: any): string {
        const tokens = getBlockTokens(blockType);
        if (tokens && tokens.length > 0) {
            return `Unexpected tokens (expected: ${tokens.join(', ')}).`;
        }
        const itemName = this.getElementName(item);
        return `'${item.$type}' ('${itemName}') is not allowed inside a ${blockType} block.`;
    }

    /**
     * A quoted view filter is re-parsed the way the reference implementation reads it.
     * `*` and `element==*` select the default elements of the view and are valid only as
     * the whole include filter. Text without an expression prefix is an element or
     * relationship identifier, which must exist in the model.
     */
    checkQuotedViewExpression(node: StringLiteralExpression, accept: ValidationAcceptor): void {
        const text = C4Utils.stripQuotes(node.value);
        if (!text) return;
        const parsed = parseQuotedFilterText(this.sharedServices, text);
        if (parsed.identifier !== undefined) {
            if (!this.referenceExists(parsed.identifier, node)) {
                accept('error', `The element/relationship "${parsed.identifier}" does not exist`, { node });
            }
            return;
        }
        if (parsed.all || this.containsAllElementsExpression(parsed.expressions)) {
            const standalone = parsed.all || text.trim() === 'element==*';
            if (!standalone || this.isExcludeExpression(node)) {
                accept('error', 'The element/relationship "*" does not exist', { node });
            }
            return;
        }
        if (parsed.expressions.length === 0) {
            accept('error', `The element/relationship "${text}" does not exist`, { node });
        }
    }

    /**
     * Whether an element or relationship identifier exists in the workspace that owns the
     * filter. Hierarchical paths resolve through their last segment, which keeps the check
     * from reporting names it cannot see.
     */
    private referenceExists(text: string, node: StringLiteralExpression): boolean {
        const name = C4Utils.stripQuotes(text).trim().toLowerCase();
        if (!name) return false;
        const names = this.referenceElements(node);
        return names.has(name) || names.has(name.split('.').pop() ?? name);
    }

    /** The element declared with the given identifier in the workspace that owns the node. */
    private referenceElement(text: string, node: AstNode): AstNode | undefined {
        const name = text.trim().toLowerCase();
        const elements = this.referenceElements(node);
        return elements.get(name) ?? elements.get(name.split('.').pop() ?? name);
    }

    /** Declared identifiers of the workspace root, mapped to the nodes that declare them. */
    private referenceElements(node: AstNode): Map<string, AstNode> {
        const elements = new Map<string, AstNode>();
        this.visitWorkspace(node, item => {
            const id = declaredIdentifier(item);
            if (id && !elements.has(id.toLowerCase())) {
                elements.set(id.toLowerCase(), item);
            }
        });
        return elements;
    }

    /** Keys of the views declared by the workspace root. */
    private workspaceViewKeys(node: AstNode): Set<string> {
        const keys = new Set<string>();
        this.visitWorkspace(node, item => {
            const key = this.viewKey(item);
            if (key) keys.add(key.toLowerCase());
        });
        return keys;
    }

    /** The key a view carries, explicit or generated by the same rule the JSON output uses. */
    private viewKey(node: AstNode): string | undefined {
        if (!this.isViewNode(node) || !this.viewKeyProvider) return undefined;
        return this.viewKeyProvider.getKey(node as any);
    }

    /** Visits the workspace root that owns the node together with every file it includes. */
    private visitWorkspace(node: AstNode, visit: (item: AstNode) => void): void {
        const document = AstUtils.getDocument(node);
        if (!document) return;
        const rootUri = includeResolver.getRootWorkspaceUri(this.sharedServices, document.uri.toString());
        const rootDocument = this.sharedServices.workspace.LangiumDocuments.getDocument(URI.parse(rootUri));
        const root = rootDocument?.parseResult.value ?? document.parseResult.value;
        this.visitContents(root, visit, new Set([document.uri.toString()]));
    }

    /** Visits a subtree and the parse trees of the files it includes, each file once. */
    private visitContents(node: any, visit: (item: AstNode) => void, visited: Set<string>): void {
        if (!node || typeof node !== 'object') return;
        const items = [node, ...AstUtils.streamAllContents(node)];
        for (const item of items) {
            visit(item);
        }
        for (const item of items) {
            for (const inc of (item as any).includes ?? []) {
                const includedRoot = this.resolveIncludedRoot(inc);
                if (!includedRoot) continue;
                const uri = AstUtils.getDocument(includedRoot)?.uri.toString();
                if (uri) {
                    if (visited.has(uri)) continue;
                    visited.add(uri);
                }
                this.visitContents(includedRoot, visit, visited);
            }
        }
    }

    /**
     * Checks the exclusions the reference implementation rejects: `element==*`, which only
     * an include can use, and a system context view excluding the software system it scopes.
     */
    checkExcludeExpressions(node: ExcludeProperty, accept: ValidationAcceptor): void {
        const view = node.$container;
        const scope = isSystemContextView(view) ? view.softwareSystem?.ref : undefined;
        for (const item of node.expressions ?? []) {
            const expression = item.expression;
            if (isElementEqExpression(expression) && expression.all === '*') {
                accept('error', 'The element/relationship "*" does not exist', { node: item });
                continue;
            }
            if (scope && this.excludesScopeElement(expression, scope)) {
                accept('error', `The element named '${C4Utils.stripQuotes(scope.name)}' cannot be removed from this view.`, { node: item });
            }
        }
    }

    /** True when the exclusion evaluates to the software system the view is scoped to. */
    private excludesScopeElement(expression: ViewExpression, scope: SoftwareSystem): boolean {
        if (isStringLiteralExpression(expression)) {
            const parsed = parseQuotedFilterText(this.sharedServices, C4Utils.stripQuotes(expression.value));
            if (parsed.identifier !== undefined) return this.referenceTextIsScope(parsed.identifier, scope);
            return parsed.expressions.some(item => this.containsScopeElement(item, scope, true) === true);
        }
        return this.containsScopeElement(expression, scope, false) === true;
    }

    /**
     * Whether the evaluated expression contains the scope element. `undefined` means the
     * expression depends on the model (tags, types, technologies), which this check does
     * not evaluate.
     */
    private containsScopeElement(expression: ViewExpression | undefined, scope: SoftwareSystem, quoted: boolean): boolean | undefined {
        if (!expression) return undefined;
        if (isSingleElementExpression(expression)) return this.referenceIsScope(expression.element, scope, quoted);
        if (isElementEqExpression(expression)) {
            if (expression.all === '*') return true;
            return this.containsScopeElement(expression.expr, scope, quoted);
        }
        if (isElementNotEqExpression(expression)) {
            const inner = this.containsScopeElement(expression.expr, scope, quoted);
            return inner === undefined ? undefined : !inner;
        }
        if (isBinaryExpression(expression)) {
            const left = this.containsScopeElement(expression.left, scope, quoted);
            const right = this.containsScopeElement(expression.right, scope, quoted);
            if (expression.operator === '||') {
                if (left === true || right === true) return true;
                return left === false && right === false ? false : undefined;
            }
            if (left === false || right === false) return false;
            return left === true && right === true ? true : undefined;
        }
        return undefined;
    }

    /**
     * Whether an element reference names the scope element. Quoted filters are parsed into
     * an unlinked document, so their references are matched by text.
     */
    private referenceIsScope(reference: any, scope: SoftwareSystem, quoted: boolean): boolean | undefined {
        if (!reference) return undefined;
        if (!quoted) return reference.ref === scope;
        return typeof reference.$refText === 'string' ? this.referenceTextIsScope(reference.$refText, scope) : undefined;
    }

    /** Whether an identifier text names the scope element: its identifier or path end. */
    private referenceTextIsScope(text: string, scope: SoftwareSystem): boolean {
        const name = C4Utils.stripQuotes(text).trim().toLowerCase();
        const id = declaredIdentifier(scope)?.toLowerCase();
        if (!name || !id) return false;
        return name === id || (name.split('.').pop() ?? name) === id;
    }

    /** True when the quoted filter sits in an exclude directive. */
    private isExcludeExpression(node: StringLiteralExpression): boolean {
        const element = node.$container;
        return !!element && isExcludeProperty(element.$container);
    }

    /** True when an expression contains `*` or `element==*`, which are not references. */
    private containsAllElementsExpression(expressions: ViewExpression[]): boolean {
        for (const expression of expressions) {
            if (isElementEqExpression(expression) && expression.all === '*') return true;
            for (const node of AstUtils.streamAllContents(expression)) {
                if (isElementEqExpression(node) && node.all === '*') return true;
            }
        }
        return false;
    }

    /**
     * Validates that elements inside !include directives are type-compatible with the parent block.
     * Recursively processes nested includes to check all included content.
     */
    checkIncludeElements(node: any, accept: ValidationAcceptor, blockType: string): void {
        if (!node.includes || node.includes.length === 0) return;
        const visited = new Set<string>();
        this.collectAndCheckIncludes(node.includes, visited, accept, blockType);
    }

    /** Recursively traverses include files and validates their content against the expected block type */
    private collectAndCheckIncludes(
        includes: Include[], visited: Set<string>, accept: ValidationAcceptor,
        blockType: string, depth: number = 0
    ): void {
        for (const inc of includes) {
            const includedRoot = this.resolveIncludedRoot(inc);
            if (!includedRoot) continue;
            const docUri = AstUtils.getDocument(includedRoot)?.uri.toString();
            if (docUri && visited.has(docUri)) continue;
            if (docUri) visited.add(docUri);
            const root = includedRoot as any;
            for (const key of Object.keys(includedRoot)) {
                if (key.startsWith('$')) continue;
                const val = root[key];
                if (Array.isArray(val)) {
                    for (const item of val) {
                        if (isAstNode(item) && !isTypeAllowedInBlock(item.$type, blockType)) {
                            accept('error', this.formatIncludeError(blockType, item), { node: inc, property: 'file' });
                        }
                    }
                }
            }
            if (root.includes) {
                this.collectAndCheckIncludes(root.includes, visited, accept, blockType, depth + 1);
            }
        }
    }

    /** Validates !include directives inside Relationship or ImplicitRelationship blocks */
    checkRelationshipBlockIncludeElements(rel: any, accept: ValidationAcceptor): void {
        const blockType = isImplicitRelationship(rel) ? 'ImplicitRelationship' : 'Relationship';
        this.checkIncludeElements(rel, accept, blockType);
    }

    /**
     * Reports an !include whose target is neither a loaded document nor a directory
     * of loaded documents. The message names the resolved path, because that is the
     * path the reader has to correct.
     */
    checkIncludeTarget(node: Include, accept: ValidationAcceptor): void {
        if (!node.file) return;
        const constants = (path: string, context: AstNode) =>
            includeResolver.substituteConstants(this.sharedServices, path, context);
        const loaded = includeResolver.resolveIncludedDocument(this.sharedServices, node.file, node, {
            withDslFallback: true,
            constants,
        });
        if (loaded) return;
        const uri = includeResolver.resolveTargetUri(node.file, node, { constants });
        if (!uri || this.documentLoadedFrom(uri)) return;
        // Canonical paths of the reference implementation start with an upper-case
        // drive letter; a file URI keeps whatever case the path was written in.
        const path = uri.scheme === 'file'
            ? uri.fsPath.replace(/^([a-z]):/, (_, drive: string) => `${drive.toUpperCase()}:`)
            : uri.toString();
        accept('error', `${path} could not be found`, { node, property: 'file' });
    }

    /** Whether the URI names a loaded document, or a directory whose direct children are loaded. */
    private documentLoadedFrom(uri: URI): boolean {
        const documents = this.sharedServices.workspace.LangiumDocuments;
        if (documents.hasDocument(uri)) return true;
        const directory = uri.toString().replace(/\/$/, '');
        return documents.all.some((document: any) => {
            const target = document.uri.toString();
            const slash = target.lastIndexOf('/');
            return slash > 0 && target.slice(0, slash) === directory;
        });
    }

    /**
     * Validates that a group's direct children are allowed in the block that
     * encloses the group. The grammar accepts the union of all element kinds and
     * directives inside a group, so the enclosing context is enforced here.
     */
    checkGroupElements(group: any, accept: ValidationAcceptor): void {
        const parentBlockType = this.getParentBlockType(group);
        if (!parentBlockType) return;

        const childCollections = [
            group.elements, group.relationships, group.identifiers, group.includes,
            group.scripts, group.plugins, group.constants, group.impliedRelationships,
            group.docs, group.adrs, group.elementsDirectives, group.relationshipsDirectives
        ];
        for (const collection of childCollections) {
            if (!Array.isArray(collection)) continue;
            for (const item of collection) {
                if (!item || typeof item !== 'object' || !item.$type) continue;
                if (!isTypeAllowedInBlock(item.$type, parentBlockType)) {
                    accept('error', this.formatIncludeError(parentBlockType, item), { node: item });
                }
            }
        }
    }

    /**
     * Validates !include directives inside Group blocks by resolving the parent block
     * type through the AST container chain and checking included elements against it.
     */
    checkGroupIncludeElements(group: any, accept: ValidationAcceptor): void {
        if (!group.includes || group.includes.length === 0) return;
        const parentBlockType = this.getParentBlockType(group);
        if (!parentBlockType) return;
        const visited = new Set<string>();
        this.collectAndCheckGroupIncludes(group.includes, visited, accept, parentBlockType);
    }

    /** Validates that instanceof only references SoftwareSystem or Container elements */
    checkGenericInstanceTarget(node: any, accept: ValidationAcceptor): void {
        if (node.element && node.element.ref) {
            const ref = node.element.ref;
            if (!isContainer(ref) && !isSoftwareSystem(ref)) {
                accept('error', 'instanceof can only reference a SoftwareSystem or Container element.', { node: node, property: 'element' });
            }
        }
    }

    /**
     * Validates that !element only targets model elements. The vendor resolves
     * the target against elements only and errors when it is not one, so mirror
     * that for both grammar forms.
     *
     * Form 1 (`<id> = !element <QualifiedName>`) carries a linked `target`
     * reference, so the resolved node is checked directly. Form 2
     * (`!element <id>`) carries only a plain identifier that the generator
     * resolves at generation time, so it is resolved here against the declared
     * ids of the document's element / group / deployment-group nodes.
     */
    checkElementExtensionTarget(node: any, accept: ValidationAcceptor): void {
        const targetRef = node.target?.ref;
        // Form 1 (`<id> = !element <QualifiedName>`) always carries a `target`
        // reference. An unresolved reference is already reported by Langium, so we
        // only add the "not a model element" diagnostic when the reference resolves
        // to a non-element; a dangling form-1 reference must not fall through to the
        // form-2 path (which would name the left-hand assignment, not the target).
        if (node.target) {
            if (targetRef) {
                if (isRelationship(targetRef)) {
                    accept('error', '!element cannot target a relationship. Use the !relationship directive instead.', { node: node.target, property: 'ref' });
                } else if (isGroup(targetRef) || isDeploymentGroup(targetRef)) {
                    accept('error', `!element cannot target a ${isGroup(targetRef) ? 'group' : 'deployment group'}.`, { node: node.target, property: 'ref' });
                }
            }
            return;
        }
        // Form 2 (`!element <id>`, no reference): the id is a plain identifier that
        // the generator resolves at generation time.
        if (!node.id) return;
        const raw = C4Utils.stripQuotes(String(node.id));
        // Canonical (`Type://path`) and hierarchical (`a.b.c`) targets are resolved
        // by the generator through canonical-name / qualified-identifier matching,
        // which is not reproduced here; skip to avoid false positives.
        if (raw.includes('://') || raw.includes('.')) return;

        const scope = this.collectElementExtensionScope(node);
        // A declared element id or name is a valid target.
        if (scope.elementKeys.has(raw)) return;
        // An unresolved `!include` or `extends` target may declare the element in a
        // file this walk did not reach, so stay silent rather than risk a false
        // positive.
        if (scope.hasIncludes || scope.hasExtends) return;

        // Self-contained workspace: the generator would skip the extension, but the
        // vendor errors, so flag it.
        if (scope.groupIds.has(raw)) {
            accept('error', '!element cannot target a group.', { node, property: 'id' });
        } else if (scope.deploymentGroupIds.has(raw)) {
            accept('error', '!element cannot target a deployment group.', { node, property: 'id' });
        } else {
            accept('error', `An element identified by "${raw}" could not be found`, { node, property: 'id' });
        }
    }

    /**
     * Collects the declared ids of the element / group / deployment-group nodes the
     * identifier of an `!element` directive could resolve to, plus whether the
     * workspace pulls in files through `!include` or `extends`.
     *
     * The directive may sit in an included fragment while the target is declared in
     * the including workspace or in the workspace it extends, so the walk spans every
     * loaded document that belongs to the same workspace root instead of only the
     * document that carries the directive.
     */
    private collectElementExtensionScope(ext: any): ElementExtensionScope {
        const empty: ElementExtensionScope = {
            elementKeys: new Set(), groupIds: new Set(), deploymentGroupIds: new Set(), hasIncludes: false, hasExtends: false
        };
        const document = AstUtils.getDocument(ext);
        if (!document) return empty;

        const rootUri = includeResolver.getRootWorkspaceUri(this.sharedServices, document.uri.toString());
        this.elementExtensionScopeCache ??= new WorkspaceCache<string, ElementExtensionScope>(this.sharedServices);
        return this.elementExtensionScopeCache.get(rootUri, () => {
            const scope: ElementExtensionScope = {
                elementKeys: new Set(), groupIds: new Set(), deploymentGroupIds: new Set(), hasIncludes: false, hasExtends: false
            };
            const documents = this.sharedServices.workspace.LangiumDocuments.all.toArray();
            for (const candidate of documents) {
                if (includeResolver.getRootWorkspaceUri(this.sharedServices, candidate.uri.toString()) !== rootUri) continue;
                const root = candidate.parseResult.value;
                if (!root) continue;
                for (const node of AstUtils.streamAllContents(root)) {
                    if (isGroup(node) && node.id) {
                        scope.groupIds.add(String(node.id));
                    } else if (isDeploymentGroup(node) && node.id) {
                        scope.deploymentGroupIds.add(String(node.id));
                    } else if (this.isElementExtensionElement(node)) {
                        const el = node as any;
                        if (el.id) scope.elementKeys.add(String(el.id));
                        const name = C4Utils.stripQuotes(String(el.name ?? ''));
                        if (name) scope.elementKeys.add(name);
                    }
                    const record = node as any;
                    if (Array.isArray(record.includes) && record.includes.length > 0) scope.hasIncludes = true;
                    if (record.extendsUri) scope.hasExtends = true;
                }
            }
            return scope;
        });
    }

    /** True for the model-element node types an `!element` directive may target. */
    private isElementExtensionElement(node: any): boolean {
        return isPerson(node) || isSoftwareSystem(node) || isContainer(node) || isComponent(node)
            || isCustomElement(node) || isDeploymentEnvironment(node) || isDeploymentNode(node)
            || isInfrastructureNode(node) || isSoftwareSystemInstance(node) || isContainerInstance(node)
            || isGenericInstance(node);
    }

    /**
     * Climbs the AST $container chain from a Group node to determine its enclosing block type.
     * For groups in !include files, follows the Include directive's container chain.
     */
    private getParentBlockType(node: any, visited: Set<string> = new Set()): string | undefined {
        let current: AstNode | undefined = node.$container;
        while (current) {
            if (isGroup(current)) {
                current = current.$container;
                continue;
            }
            const $type = current.$type;
            if ($type !== 'C4Document' && $type !== 'Workspace') {
                if (getBlockTokens($type)) return $type;
            }
            if ($type === 'C4Document' || $type === 'Workspace') {
                const docUri = AstUtils.getDocument(current)?.uri.toString();
                if (docUri && !visited.has(docUri)) {
                    visited.add(docUri);
                    const foundInclude = this.findIncludeForDoc(docUri);
                    if (foundInclude) {
                        const result = this.getParentBlockType(foundInclude, visited);
                        if (result) return result;
                    }
                }
                return undefined;
            }
            current = current.$container;
        }
        return undefined;
    }

    /** Recursively validates !include content inside groups against the parent block type */
    private collectAndCheckGroupIncludes(
        includes: Include[], visited: Set<string>, accept: ValidationAcceptor,
        parentBlockType: string, depth: number = 0
    ): void {
        for (const inc of includes) {
            const includedRoot = this.resolveIncludedRoot(inc);
            if (!includedRoot) continue;
            const docUri = AstUtils.getDocument(includedRoot)?.uri.toString();
            if (docUri && visited.has(docUri)) continue;
            if (docUri) visited.add(docUri);
            const root = includedRoot as any;
            for (const key of Object.keys(includedRoot)) {
                if (key.startsWith('$')) continue;
                const val = root[key];
                if (Array.isArray(val)) {
                    for (const item of val) {
                        if (isAstNode(item)) {
                            if (item.$type === 'Group' || item.$type === 'Relationship' || item.$type === 'ImplicitRelationship') continue;
                            if (!isTypeAllowedInBlock(item.$type, parentBlockType)) {
                                accept('error', this.formatIncludeError(parentBlockType, item), { node: inc, property: 'file' });
                            }
                        }
                    }
                }
            }
            if (root.includes) {
                this.collectAndCheckGroupIncludes(root.includes, visited, accept, parentBlockType, depth + 1);
            }
        }
    }

    /**
     * Returns the `!include` directive that pulls the given document into the
     * workspace, or undefined when no loaded document includes it.
     *
     * Served by the shared reverse reference index (one AST pass per build).
     * Path resolution goes through the shared pipeline as well, so quoted paths,
     * ${CONST} placeholders, http(s) targets and the ".dsl" fallback resolve
     * exactly as they do in the document builder.
     */
    private findIncludeForDoc(targetDocUri: string): Include | undefined {
        return includeResolver.findIncludeDirective(this.sharedServices, targetDocUri);
    }

    /** Resolves the root AST node of an included file; skips documents with parse errors (fragments). */
    private resolveIncludedRoot(inc: Include): AstNode | undefined {
        // Single shared resolution pipeline (quotes, ${CONST}, http(s), relative paths,
        // .dsl fallback) - matches the document builder so remote and ${CONST} includes
        // are validated instead of being silently skipped.
        return includeResolver.resolveIncludedRoot(this.sharedServices, inc.file, inc, {
            withDslFallback: true,
            skipParseErrors: true,
            constants: (path, node) => includeResolver.substituteConstants(this.sharedServices, path, node),
        });
    }

    /** Validates that property items have the correct format: <name> <value> pair */
    checkPropertyItem(item: PropertyItem, accept: ValidationAcceptor): void {
        if (!item.name || !item.value) return;
        if (item.value.startsWith('"') || item.value.startsWith("'")) return;
        const node = item.$cstNode;
        if (node) {
            const fullRawText = node.text;
            const nameIndex = fullRawText.indexOf(item.name);
            if (nameIndex !== -1) {
                const afterName = fullRawText.substring(nameIndex + item.name.length).trim();
                const tokens = afterName.split(/\s+/);
                if (tokens.length > 1) {
                    accept('error', 'Too many tokens, expected: <name> <value>', { node: item, property: 'value' });
                }
            }
        }
    }

    /** Returns a human-readable name for any NamedElement or relationship for error messages */
    private getElementName(element: NamedElement): string {
        if (isArchetypeDefinition(element)) {
            const name = (element as any).name;
            if (name) return name;
            if (element.baseType) return element.baseType;
            if (element.baseArrow) return element.baseArrow;
            return 'Unnamed Archetype';
        }
        if (isPerson(element) || isSoftwareSystem(element) || isContainer(element) || 
            isComponent(element) || isDeploymentNode(element) || isInfrastructureNode(element) || 
            isCustomElement(element) || isGroup(element) || isDeploymentGroup(element)) {
            return element.name;
        }
        if (isRelationship(element)) {
            let sourceName = 'unknown';
            if (element.sourceThis) {
                const container = AstUtils.getContainerOfType(element, isNamedElement);
                sourceName = container ? this.getElementName(container) : 'this';
            } else if (element.source?.ref) {
                sourceName = this.getElementName(element.source.ref);
            }
            let targetName = 'unknown';
            if (element.targetThis) {
                const container = AstUtils.getContainerOfType(element, isNamedElement);
                targetName = container ? this.getElementName(container) : 'this';
            } else if (element.target?.ref) {
                targetName = this.getElementName(element.target.ref);
            }
            return element.description || `${sourceName} -> ${targetName}`;
        }
        if (isSoftwareSystemInstance(element) || isContainerInstance(element)) {
            const baseName = isSoftwareSystemInstance(element)
                ? element.softwareSystem?.ref?.name
                : element.container?.ref?.name;
            return element.id || (baseName ? `Instance of ${baseName}` : 'Unnamed Instance');
        }
        const record = element as any;
        return record.id || record.name || `Unnamed ${element.$type}`;
    }

    /** Warns when a views block declares both theme and themes */
    checkViewsBlock(viewsBlock: ViewsBlock, accept: ValidationAcceptor): void {
        if (viewsBlock.themeProps.length > 0 && viewsBlock.themesProps.length > 0) {
            const message = "It's recommended to use either 'theme' or 'themes', but not both.";
            const theme = viewsBlock.themeProps[0];
            const themes = viewsBlock.themesProps[0];
            // Each warning is anchored to the declaration it concerns and points at the
            // one it conflicts with, so the two are reachable from each other.
            accept('warning', message, {
                node: theme,
                relatedInformation: relatedLocation(themes, "The 'themes' declaration is here")
            });
            accept('warning', message, {
                node: themes,
                relatedInformation: relatedLocation(theme, "The 'theme' declaration is here")
            });
        }
    }

    /** Validates the software system a system context, container or deployment view is scoped to. */
    checkSoftwareSystemViewScope(node: any, accept: ValidationAcceptor): void {
        this.checkViewScopeReference(node.softwareSystem, node, 'softwareSystem',
            'software system', 'software system',
            element => isSoftwareSystem(element) || isArchetypeInstance(element), accept);
    }

    /** Validates the container a component view is scoped to. */
    checkContainerViewScope(node: any, accept: ValidationAcceptor): void {
        this.checkViewScopeReference(node.container, node, 'container',
            'container', 'container',
            element => isContainer(element) || isArchetypeInstance(element), accept);
    }

    /** Validates the deployment environment a deployment view is scoped to. */
    checkDeploymentEnvironmentScope(node: any, accept: ValidationAcceptor): void {
        this.checkViewScopeReference(node.environment, node, 'environment',
            'environment', undefined,
            element => isDeploymentEnvironment(element), accept);
    }

    /** Validates the element a dynamic view is scoped to: a software system or a container. */
    checkDynamicViewScope(node: any, accept: ValidationAcceptor): void {
        this.checkViewScopeReference(node.element, node, 'element',
            'software system or container', 'software system or container',
            element => isSoftwareSystem(element) || isContainer(element) || isArchetypeInstance(element), accept);
    }

    /**
     * Validates the participants of a dynamic view step the way DynamicView
     * checkElementCanBeAdded does: the view's scope element and its parent system are
     * boundaries, components are not permitted in a system-scoped dynamic view, a view
     * without a scope accepts only people and software systems, and a participant never
     * joins its own parent or child.
     */
    checkDynamicStepParticipants(node: any, accept: ValidationAcceptor): void {
        const view = this.enclosingDynamicView(node);
        if (!view) return;
        // An unresolved scope reference is already reported by the linker; the
        // participant rules cannot be evaluated without it.
        if (view.element && !view.element.ref) return;
        const scope = view.element?.ref as NamedElement | undefined;

        // The reference checks each step against the elements added by the steps
        // before it, so replay them in source order first. A step is atomic there: a
        // rejected endpoint aborts the whole step, so none of its endpoints joins the
        // view and later steps are checked against the same state as in the reference.
        const inView = new Set<AstNode>();
        for (const step of this.dynamicSteps(view)) {
            if (step === node) break;
            const endpoints = this.dynamicStepEndpoints(step);
            const accepted = endpoints.every(({ element }) => this.dynamicStepParticipantAllowed(element, scope, inView));
            if (accepted) for (const { element } of endpoints) inView.add(element);
        }

        // The reference aborts at the first rejected endpoint; report every one so the
        // whole step can be fixed in one pass.
        const checked = new Set<AstNode>();
        for (const { element, property } of this.dynamicStepEndpoints(node)) {
            if (checked.has(element)) continue;
            checked.add(element);
            this.dynamicStepParticipantAllowed(element, scope, inView, (message) =>
                accept('error', message, { node, property }));
        }
    }

    /**
     * Mirrors DynamicView.checkElementCanBeAdded. Returns whether the element can join
     * the view, and reports the reference message when it cannot.
     */
    private dynamicStepParticipantAllowed(
        element: NamedElement,
        scope: NamedElement | undefined,
        inView: Set<AstNode>,
        report?: (message: string) => void
    ): boolean {
        const name = C4Utils.stripQuotes(String((element as any).name ?? ''));
        const reject = (message: string): boolean => {
            report?.(message);
            return false;
        };

        if (this.isCustomElementLike(element) || this.isPersonLike(element)) return true;
        if (!this.isSoftwareSystemLike(element) && !this.isContainerLike(element) && !this.isComponentLike(element)) {
            return reject('Only people, software systems, containers and components can be added to dynamic views.');
        }

        if (scope === undefined) {
            return this.isSoftwareSystemLike(element) ? true
                : reject('Only people and software systems can be added to this dynamic view.');
        }

        if (this.isSoftwareSystemLike(scope)) {
            if (element === scope) return reject(`${name} is already the scope of this view and cannot be added to it.`);
            if (this.isComponentLike(element)) return reject("Components can't be added to a dynamic view when the scope is a software system.");
        } else if (this.isContainerLike(scope)) {
            if (element === scope || element === this.modelAncestor(scope, isSoftwareSystem)) {
                return reject(`${name} is already the scope of this view and cannot be added to it.`);
            }
        } else {
            // The reference restricts the scope types above only.
            return true;
        }

        // Mirrors ModelView.checkParentAndChildrenHaveNotAlreadyBeenAdded.
        for (let ancestor = this.modelParent(element); ancestor; ancestor = this.modelParent(ancestor)) {
            if (inView.has(ancestor)) return reject(`A parent of ${name} is already in this view.`);
        }
        for (const visible of inView) {
            for (let ancestor = this.modelParent(visible); ancestor; ancestor = this.modelParent(ancestor)) {
                if (ancestor === element) return reject(`A child of ${name} is already in this view.`);
            }
        }
        return true;
    }

    /** The enclosing dynamic view of a step, walking out of parallel step blocks. */
    private enclosingDynamicView(node: AstNode): any {
        for (let current: AstNode | undefined = node.$container; current; current = current.$container) {
            if (isDynamicView(current)) return current;
        }
        return undefined;
    }

    /** The steps of a dynamic view in source order, including those in parallel blocks. */
    private dynamicSteps(view: any): any[] {
        const steps: any[] = [];
        const visit = (members: any[]) => {
            for (const member of members ?? []) {
                if (isDynamicStep(member)) steps.push(member);
                else if (isParallelStepBlock(member)) visit(member.members);
            }
        };
        visit(view.members);
        return steps;
    }

    /**
     * The model elements a dynamic step adds: its two endpoints, or the endpoints of the
     * relationship it names. `property` is the CST property a diagnostic anchors to.
     */
    private dynamicStepEndpoints(step: any): Array<{ element: NamedElement; property: string }> {
        const from = step.from?.ref;
        const target = step.target?.ref;
        if (isRelationship(from) && !target) {
            const endpoints: Array<{ element: NamedElement; property: string }> = [];
            const source = from.source?.ref;
            const destination = from.target?.ref;
            if (isNamedElement(source)) endpoints.push({ element: source, property: 'from' });
            if (isNamedElement(destination)) endpoints.push({ element: destination, property: 'from' });
            return endpoints;
        }
        const endpoints: Array<{ element: NamedElement; property: string }> = [];
        if (isNamedElement(from)) endpoints.push({ element: from, property: 'from' });
        if (isNamedElement(target)) endpoints.push({ element: target, property: 'target' });
        return endpoints;
    }

    /** The model parent of an element: a component's container, a container's software system. */
    private modelParent(element: AstNode): AstNode | undefined {
        if (this.isComponentLike(element)) return this.modelAncestor(element, node => this.isContainerLike(node));
        if (this.isContainerLike(element)) return this.modelAncestor(element, node => this.isSoftwareSystemLike(node));
        return undefined;
    }

    /**
     * Element kinds below take archetype instances into account: an instance declares no
     * container/component keyword itself, it materialises the type of its archetype.
     */
    private isArchetypeOf(element: AstNode | undefined, type: string): boolean {
        return !!element && isArchetypeInstance(element) && archetypeInstanceType(element) === type;
    }

    private isContainerLike(element: AstNode | undefined): boolean {
        return isContainer(element) || this.isArchetypeOf(element, 'Container');
    }

    private isComponentLike(element: AstNode | undefined): boolean {
        return isComponent(element) || this.isArchetypeOf(element, 'Component');
    }

    private isSoftwareSystemLike(element: AstNode | undefined): boolean {
        return isSoftwareSystem(element) || this.isArchetypeOf(element, 'SoftwareSystem');
    }

    private isPersonLike(element: AstNode | undefined): boolean {
        return isPerson(element) || this.isArchetypeOf(element, 'Person');
    }

    private isCustomElementLike(element: AstNode | undefined): boolean {
        return isCustomElement(element) || this.isArchetypeOf(element, 'CustomElement');
    }

    /**
     * Closest ancestor of the requested kind, climbing the AST `$container` chain and
     * continuing through the !include that pulls a document in, so an element declared
     * in an included fragment finds the parent declared in the including file and the
     * reverse. An element contributed by `!element` belongs to the extended element, so
     * the extension target is checked as well.
     */
    private modelAncestor(element: AstNode, isKind: (node: any) => boolean, visited = new Set<AstNode>()): AstNode | undefined {
        let current: AstNode | undefined = element.$container;
        while (current) {
            if (isElementExtension(current)) {
                const target = current.target?.ref;
                if (target && isKind(target)) return target;
            }
            if (isKind(current)) return current;
            if (current.$container) {
                current = current.$container;
                continue;
            }
            const docUri = AstUtils.getDocument(current)?.uri.toString();
            if (!docUri || visited.has(current)) return undefined;
            visited.add(current);
            const include = this.findIncludeForDoc(docUri);
            if (!include) return undefined;
            current = include.$container;
        }
        return undefined;
    }

    /** Validates the element an image view is scoped to. */
    checkImageViewScope(node: any, accept: ValidationAcceptor): void {
        this.checkViewScopeReference(node.element, node, 'element', 'element', undefined, () => true, accept);
    }

    /** Validates that a filtered view is based on a view that the workspace declares. */
    checkFilteredViewBaseKey(node: any, accept: ValidationAcceptor): void {
        const baseKey = C4Utils.stripQuotes(node.baseKey);
        if (!baseKey) return;
        if (this.workspaceViewKeys(node).has(baseKey.toLowerCase())) return;
        accept('error', `The view "${baseKey}" does not exist`, { node, property: 'baseKey' });
    }

    /**
     * Reports a view scope reference the way the reference implementation does: an
     * identifier that names nothing is missing under its own noun, while an identifier
     * that names another element kind is reported as an element of the wrong kind.
     */
    private checkViewScopeReference(
        reference: any,
        node: AstNode,
        property: string,
        noun: string,
        kind: string | undefined,
        accepts: (element: NamedElement) => boolean,
        accept: ValidationAcceptor
    ): void {
        if (!reference || typeof reference.$refText !== 'string') return;
        const name = C4Utils.stripQuotes(reference.$refText);
        if (!name) return;
        const found = reference.ref ?? this.referenceElement(name, node);
        const target = found && this.isViewTarget(found) ? found : undefined;
        if (target && accepts(target)) return;
        if (target && kind) {
            accept('error', `The element "${name}" is not a ${kind}`, { node, property });
        } else {
            accept('error', `The ${noun} "${name}" does not exist`, { node, property });
        }
    }

    /** Whether the node is a model element that a view can be scoped to. */
    private isViewTarget(node: AstNode): boolean {
        return isPerson(node) || isSoftwareSystem(node) || isContainer(node) || isComponent(node)
            || isDeploymentNode(node) || isInfrastructureNode(node) || isSoftwareSystemInstance(node)
            || isContainerInstance(node) || isGenericInstance(node) || isCustomElement(node)
            || isGroup(node) || isDeploymentGroup(node) || isDeploymentEnvironment(node)
            || isArchetypeInstance(node);
    }

    /**
     * Validates name and identifier uniqueness of top-level elements across the whole
     * document, covering root-level elements, elements nested in groups, every
     * workspace's model block and !include fragments.
     *
     * Mirrors the model rules: people and software systems share one name namespace,
     * custom elements and deployment environments have their own, and identifiers are
     * unique across the model.
     */
    checkUniqueElementsInDocument(doc: C4Document, accept: ValidationAcceptor): void {
        const rootUri = AstUtils.getDocument(doc)?.uri.toString();
        const visitedDocuments = new Set<string>();
        if (rootUri) visitedDocuments.add(rootUri);

        const collected: CollectedTopLevelElement[] = [];
        this.collectTopLevelElements(doc, collected, visitedDocuments, undefined);

        const personOrSystemNames = new Map<string, DuplicateOccurrence>();
        const customElementNames = new Map<string, DuplicateOccurrence>();
        const deploymentEnvironmentNames = new Map<string, DuplicateOccurrence>();
        const identifiers = new Map<string, DuplicateOccurrence>();

        for (const { element, docUri, anchor } of collected) {
            const current: DuplicateOccurrence = { docUri, anchor, node: element };
            const name = C4Utils.stripQuotes(element.name);
            if (name) {
                if (isCustomElement(element)) {
                    this.reportDuplicate(customElementNames, name, current, rootUri, accept, `A top-level element named '${name}' already exists`, 'name');
                } else if (isDeploymentEnvironment(element)) {
                    this.reportDuplicate(deploymentEnvironmentNames, name, current, rootUri, accept, `A deployment environment named '${name}' already exists`, 'name');
                } else if (isPerson(element) || isSoftwareSystem(element)) {
                    this.reportDuplicate(personOrSystemNames, name, current, rootUri, accept, `A person or software system named '${name}' already exists`, 'name');
                }
            }
            if (element.id) {
                this.reportDuplicate(identifiers, element.id, current, rootUri, accept, `The identifier "${element.id}" is already in use`, 'id');
            }
        }
    }

    /**
     * Records a name or identifier occurrence and reports a duplicate once. The diagnostic is
     * anchored to a node of the validated document, so collisions inside a single included
     * fragment are left to that fragment's own validation, while collisions between two
     * different included documents are reported by the document that pulls both in.
     */
    private reportDuplicate(
        seen: Map<string, DuplicateOccurrence>, value: string, current: DuplicateOccurrence,
        rootUri: string | undefined, accept: ValidationAcceptor, message: string, property: string
    ): void {
        const previous = seen.get(value);
        if (!previous) {
            seen.set(value, current);
            return;
        }
        const involvesRoot = current.docUri === rootUri || previous.docUri === rootUri;
        if (!involvesRoot && previous.docUri === current.docUri) return;
        accept('error', message, {
            node: current.anchor,
            property,
            relatedInformation: relatedLocation(previous.node, FIRST_DECLARED_HERE)
        });
    }

    /**
     * Collects top-level elements reachable from a document, a model block, a group or an
     * included fragment: direct elements, elements nested in groups, elements inside model
     * blocks and workspaces, and content pulled in through !include directives. Containers
     * and components are collected as well so their identifiers are checked, but they are
     * skipped by the name checks because they are scoped to their software system or
     * container. `anchor` is the node inside the validated document that a diagnostic for
     * included content is attached to.
     */
    private collectTopLevelElements(
        node: any, collected: CollectedTopLevelElement[], visitedDocuments: Set<string>, anchor: any
    ): void {
        if (!node || typeof node !== 'object') return;
        for (const element of node.elements ?? []) {
            if (isGroup(element)) this.collectTopLevelElements(element, collected, visitedDocuments, anchor);
            else collected.push({ element, docUri: AstUtils.getDocument(element)?.uri.toString(), anchor: anchor ?? element, node: element });
        }
        for (const group of node.groups ?? []) {
            this.collectTopLevelElements(group, collected, visitedDocuments, anchor);
        }
        for (const modelBlock of node.modelBlocks ?? []) {
            this.collectTopLevelElements(modelBlock, collected, visitedDocuments, anchor);
        }
        for (const workspace of node.workspaces ?? []) {
            this.collectTopLevelElements(workspace, collected, visitedDocuments, anchor);
        }
        for (const inc of node.includes ?? []) {
            const includedRoot = this.resolveIncludedRoot(inc);
            if (!includedRoot) continue;
            const docUri = AstUtils.getDocument(includedRoot)?.uri.toString();
            if (docUri) {
                if (visitedDocuments.has(docUri)) continue;
                visitedDocuments.add(docUri);
            }
            this.collectTopLevelElements(includedRoot, collected, visitedDocuments, anchor ?? inc);
        }
    }

    /**
     * Validates the icon position of an element style against the positions the model
     * supports.
     */
    checkIconPosition(node: IconPositionProperty, accept: ValidationAcceptor): void {
        const value = C4Utils.stripQuotes(node.value);
        if (!VALID_ICON_POSITIONS.has(value.toLowerCase())) {
            accept('error', `The icon position "${value}" is not valid`, { node, property: 'value' });
        }
    }

    /**
     * Validates the model's 'structurizr.groupSeparator' property: the separator is a
     * single character, and the property only carries that meaning on the model.
     */
    checkGroupSeparatorProperty(item: PropertyItem, accept: ValidationAcceptor): void {
        const properties = item.$container;
        if (!isPropertiesBlock(properties) || !isModelBlock(properties.$container)) return;
        if (C4Utils.stripQuotes(item.name).toLowerCase() !== 'structurizr.groupseparator') return;
        if (C4Utils.stripQuotes(item.value).length !== 1) {
            accept('error', 'Group separator must be a single character', { node: item, property: 'value' });
        }
    }

    /**
     * Validates that a group nested inside another group can be composed into a path,
     * which the enclosing model provides through a 'structurizr.groupSeparator' property.
     */
    checkNestedGroup(node: Group, accept: ValidationAcceptor): void {
        // A group only nests when declared directly inside another group: an element body
        // (softwareSystem, container, deploymentNode, ...) starts a group-less context, so
        // groups inside it are independent of the group the element itself belongs to.
        if (!isGroup(node.$container)) return;
        if (this.hasGroupSeparator(node)) return;
        accept('warning', "To use nested groups, please define a model property named 'structurizr.groupSeparator'.", {
            node,
            property: 'name',
            relatedInformation: relatedLocation(node.$container, 'The enclosing group is here')
        });
    }

    /**
     * Returns true when the workspace that owns the node declares a
     * 'structurizr.groupSeparator' property on its model. The property configures the
     * model as a whole, so it may sit in the root workspace document or in any file
     * the model includes - not only next to the group it applies to.
     */
    private hasGroupSeparator(node: AstNode): boolean {
        const document = AstUtils.getDocument(node);
        if (!document) return false;
        const rootUri = includeResolver.getRootWorkspaceUri(this.sharedServices, document.uri.toString());
        this.groupSeparatorCache ??= new WorkspaceCache<string, boolean>(this.sharedServices);
        return this.groupSeparatorCache.get(rootUri, () => {
            const documents = this.sharedServices.workspace.LangiumDocuments;
            const root = documents.getDocument(URI.parse(rootUri))?.parseResult.value ?? document.parseResult.value;
            let declared = false;
            this.visitContents(root, (item) => {
                if (declared || !isPropertyItem(item)) return;
                const properties = item.$container;
                if (!isPropertiesBlock(properties) || !isModelBlock(properties.$container)) return;
                if (C4Utils.stripQuotes(item.name) === 'structurizr.groupSeparator') declared = true;
            }, new Set<string>());
            return declared;
        });
    }

    /** Validates uniqueness of container names and identifiers within a SoftwareSystem */
    checkUniqueContainersInSystem(softwareSystem: SoftwareSystem, accept: ValidationAcceptor): void {
        const containerNames = new Map<string, AstNode>();
        const containerIds = new Map<string, AstNode>();
        const containers = softwareSystem.elements;
        for (const container of containers) {
            const name = C4Utils.stripQuotes(container.name);
            if (name) {
                const previous = containerNames.get(name);
                if (previous) {
                    accept('error', `A container named '${name}' already exists for this software system`, {
                        node: container,
                        property: 'name',
                        relatedInformation: relatedLocation(previous, FIRST_DECLARED_HERE)
                    });
                } else {
                    containerNames.set(name, container);
                }
            }
            if (container.id) {
                const previous = containerIds.get(container.id);
                if (previous) {
                    accept('error', `The identifier "${container.id}" is already in use`, {
                        node: container,
                        property: 'id',
                        relatedInformation: relatedLocation(previous, FIRST_DECLARED_HERE)
                    });
                } else {
                    containerIds.set(container.id, container);
                }
            }
        }
    }

    /** Validates uniqueness of component names and identifiers within a Container */
    checkUniqueComponentsInContainer(container: any, accept: ValidationAcceptor): void {
        const componentNames = new Map<string, AstNode>();
        const componentIds = new Map<string, AstNode>();
        const components = container.elements || [];
        for (const component of components) {
            const name = C4Utils.stripQuotes(component.name);
            if (name) {
                const previous = componentNames.get(name);
                if (previous) {
                    accept('error', `A component named '${name}' already exists for this container`, {
                        node: component,
                        property: 'name',
                        relatedInformation: relatedLocation(previous, FIRST_DECLARED_HERE)
                    });
                } else {
                    componentNames.set(name, component);
                }
            }
            if (component.id) {
                const previous = componentIds.get(component.id);
                if (previous) {
                    accept('error', `The identifier "${component.id}" is already in use`, {
                        node: component,
                        property: 'id',
                        relatedInformation: relatedLocation(previous, FIRST_DECLARED_HERE)
                    });
                } else {
                    componentIds.set(component.id, component);
                }
            }
        }
    }

    /**
     * Validates workspace metadata: a repeated name/description - whether from the header or
     * from a body property - overwrites the previous value, so only the counts that break the
     * document structure are rejected.
     */
    checkWorkspaceMetadata(workspace: Workspace, accept: ValidationAcceptor): void {
        const modelBlocks = workspace.modelBlocks;
        if (modelBlocks.length > 1) {
            for (let index = 1; index < modelBlocks.length; index++) {
                accept('error', "Multiple models are not permitted in a DSL definition.", {
                    node: workspace,
                    property: 'modelBlocks',
                    index,
                    relatedInformation: relatedLocation(modelBlocks[0], FIRST_DECLARED_HERE)
                });
            }
        }
        const viewsBlocks = workspace.viewsBlocks;
        if (viewsBlocks.length > 1) {
            for (let index = 1; index < viewsBlocks.length; index++) {
                accept('error', "Multiple view sets are not permitted in a DSL definition.", {
                    node: workspace,
                    property: 'viewsBlocks',
                    index,
                    relatedInformation: relatedLocation(viewsBlocks[0], FIRST_DECLARED_HERE)
                });
            }
        }
    }

    /**
     * Validates path-bearing values ('file' for !include, 'extendsUri' on
     * Workspace, 'path' for !docs/!adrs, 'value' for theme/icon). The grammar
     * accepts a broad set of path characters, so the character policy lives
     * here: reject control characters, NUL and stray quote characters in the
     * unquoted portion of the path. Quoted paths (STRING) and the marker
     * characters used for file paths/URLs (& + % ~ # ? = etc.) are allowed.
     */
    checkPathCharacters(node: any, accept: ValidationAcceptor, property: string): void {
        const raw = node?.[property];
        if (typeof raw !== 'string' || raw.length === 0) return;
        // Quoted paths are legal — skip validation when the value starts with a quote.
        if (raw.startsWith('"') || raw.startsWith("'")) return;

        const invalid = /[\x00-\x1F\x7F"']/;
        if (invalid.test(raw)) {
            const bad = raw.match(invalid)?.[0];
            accept('error',
                `Invalid character '${bad}' in ${property === 'file' ? 'include path' : property === 'extendsUri' ? 'extends path' : 'path'}. Only legal filesystem/URL characters are allowed.`,
                { node, property });
        }
    }

    /**
     * Validates that a relationship does not repeat one that already exists between the same
     * elements with the same description, counting the implied relationships the model creates
     * between enclosing elements.
     */
    checkDuplicateRelationships(doc: C4Document, accept: ValidationAcceptor): void {
        const flags = AstUtils.streamAllContents(doc)
            .filter(isImpliedRelationshipsProperty)
            .map(property => ({
                offset: property.$cstNode?.offset ?? 0,
                enabled: C4Utils.stripQuotes(property.value ?? '').toLowerCase() === 'true'
            }))
            .toArray()
            .sort((a, b) => a.offset - b.offset);

        const declared: DeclaredRelationship[] = [];
        for (const node of AstUtils.streamAllContents(doc)) {
            if (!isRelationship(node) && !isImplicitRelationship(node)) continue;
            const source = this.relationshipEndpoint(node, 'source');
            const destination = this.relationshipEndpoint(node, 'target');
            if (!source || !destination) continue;
            declared.push({
                node,
                source,
                destination,
                impliedEnabled: impliedRelationshipsEnabledAt(flags, node.$cstNode?.offset ?? 0)
            });
        }

        for (const { declaration, original } of findDuplicateRelationships(declared)) {
            const message = `A relationship between "${canonicalElementName(declaration.source)}" and "${canonicalElementName(declaration.destination)}" already exists`;
            accept('error', message, {
                node: declaration.node,
                relatedInformation: relatedLocation(original, FIRST_DECLARED_HERE)
            });
        }
    }

    /** Resolves one end of a relationship declaration, resolving 'this' to the enclosing element. */
    private relationshipEndpoint(node: any, end: 'source' | 'target'): NamedElement | undefined {
        if (end === 'source' && isImplicitRelationship(node)) {
            return this.enclosingRelationshipMember(node);
        }
        const refersToThis = end === 'source' ? node.sourceThis === true : node.targetThis === true;
        if (refersToThis) {
            return this.enclosingRelationshipMember(node);
        }
        return node[end]?.ref as NamedElement | undefined;
    }

    /** Nearest enclosing element that a relationship can be declared against, skipping groups and documents. */
    private enclosingRelationshipMember(node: any): NamedElement | undefined {
        let current: any = node.$container;
        while (current) {
            if (RELATIONSHIP_MEMBER_TYPES.has(current.$type)) return current as NamedElement;
            current = current.$container;
        }
        return undefined;
    }

    /**
     * Rejects model content declared at the document root next to a workspace. The root
     * accepts loose content so that !include targets parse on their own, but a document that
     * declares a workspace keeps its model content inside it.
     */
    checkRootContentOutsideWorkspace(doc: C4Document, accept: ValidationAcceptor): void {
        if (doc.workspaces.length === 0) return;
        // Error recovery closes the workspace at the first syntax error, so the rest of
        // the file is parsed as root content. Skip this check then: the parse error is
        // already reported on its own.
        if (AstUtils.getDocument(doc)?.parseResult?.parserErrors?.length) return;
        const record = doc as unknown as Record<string, readonly AstNode[] | undefined>;
        for (const key of Object.keys(doc)) {
            if (ROOT_ALLOWED_KEYS.has(key) || key.startsWith('$')) continue;
            const value = record[key];
            if (!Array.isArray(value)) continue;
            for (const node of value) {
                if (!isAstNode(node)) continue;
                accept('error', 'Unexpected tokens outside the workspace block.', { node });
            }
        }
    }

    /**
     * Validates that a document declares at most one workspace. Multiple models and view
     * sets are rejected per workspace by checkWorkspaceMetadata.
     */
    checkSingleWorkspace(doc: C4Document, accept: ValidationAcceptor): void {
        for (let index = 1; index < doc.workspaces.length; index++) {
            accept('error', 'Multiple workspaces are not permitted in a DSL definition.', {
                node: doc,
                property: 'workspaces',
                index,
                relatedInformation: relatedLocation(doc.workspaces[0], FIRST_DECLARED_HERE)
            });
        }
    }

    /**
     * Collects every view declared by a document: views blocks that sit at the document
     * root and views blocks nested inside workspaces.
     */
    private collectDocumentViews(doc: C4Document): any[] {
        const views: any[] = [];
        const collect = (node: any) => {
            for (const viewsBlock of node?.viewsBlocks ?? []) {
                views.push(...(viewsBlock.views ?? []));
            }
        };
        collect(doc);
        for (const workspace of doc.workspaces) {
            collect(workspace);
        }
        return views;
    }

    /** Validates that all view keys within a document are unique; a repeated key is reported on the later view. */
    checkUniqueViewKeys(doc: C4Document, accept: ValidationAcceptor): void {
        const seenKeys = new Map<string, AstNode>();
        for (const view of this.collectDocumentViews(doc)) {
            const key = this.safeGetKey(view);
            if (!key) continue;
            const previous = seenKeys.get(key);
            if (previous) {
                accept('error', `A view with the key ${key} already exists`, {
                    node: view,
                    property: 'key',
                    relatedInformation: relatedLocation(previous, FIRST_DECLARED_HERE)
                });
            } else {
                seenKeys.set(key, view);
            }
        }
    }

    /** Safely extracts the key from a view, returning undefined for view types without keys */
    private safeGetKey(view: any): string | undefined {
        if (!this.isViewNode(view)) return undefined;
        // Keys are compared without their surrounding quotes.
        return C4Utils.stripQuotes(view.key) || undefined;
    }

    /** Whether the node is one of the view types that can carry a key. */
    private isViewNode(view: any): boolean {
        return isSystemContextView(view) || isContainerView(view) || isComponentView(view) ||
            isSystemLandscapeView(view) || isDeploymentView(view) || isDynamicView(view) ||
            isFilteredView(view) || isCustomView(view) || isImageView(view);
    }

    /**
     * Reports a workspace file that declares nothing at all. A file included as a
     * fragment has no workspace of its own, so only files nothing includes are checked.
     */
    checkWorkspaceDefinition(doc: C4Document, accept: ValidationAcceptor): void {
        const document = AstUtils.getDocument(doc);
        if (!document) return;
        if (document.parseResult.parserErrors.length > 0 || document.parseResult.lexerErrors.length > 0) return;
        if (hasDeclarations(doc)) return;
        if (includeResolver.getParentUri(this.sharedServices, document.uri.toString())) return;
        accept('error', 'No workspace definition was found - please check your DSL', { node: doc });
    }

    /** Placeholder for workspace-level validation (currently unused) */
    checkWorkspace(workspace: Workspace, accept: ValidationAcceptor): void {}

    /**
     * Warns about technologies the tech radar restricts or does not know: the ones
     * in the hold and assess rings, and the ones the radar does not list at all.
     * The radar is read from the cache only: while it is unknown (first open,
     * refresh in flight) the check stays silent instead of delaying the diagnostics.
     */
    checkTechnologiesAgainstRadar(root: C4Document, accept: ValidationAcceptor): void {
        const radar = this.techRadar;
        if (!radar) return;
        const rings = radar.current();
        if (!rings || rings.size === 0) return;

        const report = (source: TechnologySource, message: string, suggestion?: string) => {
            const range = technologyRange(source);
            accept('warning', message, {
                node: source.node,
                property: source.property,
                index: source.index,
                ...(range ? { range } : {}),
                // The quick fix replaces the exact name, so it is only offered
                // when the diagnostic covers that name and not the whole value.
                ...(suggestion && range ? { data: { code: TECHNOLOGY_SUGGESTION, suggestion } } : {})
            });
        };

        const nodes: AstNode[] = [root, ...AstUtils.streamAllContents(root)];
        for (const node of nodes) {
            const sources = technologySources(node);
            if (sources.length === 0) continue;

            // A relationship and a dynamic step both describe communication, so
            // either may name the protocol and the port together.
            const relationshipNode = isRelationship(node) || isImplicitRelationship(node) || isDynamicStep(node);
            const seen = new Set<string>();
            for (const source of sources) {
                const key = source.name.toLowerCase();
                if (seen.has(key)) continue;
                seen.add(key);

                const ring = radarRingOf(rings, source.name, relationshipNode);
                if (radar.isHold(ring)) {
                    report(source, `On hold in the tech radar: '${source.name}'.`);
                } else if (radar.isAssess(ring)) {
                    report(source, `Under assessment in the tech radar: '${source.name}'.`);
                } else if (ring === undefined) {
                    const suggestion = suggestTechnology(rings, source.name);
                    const hint = suggestion ? ` Did you mean '${suggestion}'?` : '';
                    report(source, `Not found in the tech radar: '${source.name}'.${hint}`, suggestion);
                }
            }
        }
    }

    /** Validates that a style description property is true or false */
    checkStyleDescription(prop: StyleDescriptionProperty, accept: ValidationAcceptor): void {
        const val = prop.value;
        if (!val) return;
        const trimmed = val.replace(/^["']|["']$/g, '').toLowerCase();
        if (trimmed !== 'true' && trimmed !== 'false') {
            accept('error', 'Description must be true or false.', { node: prop, property: 'value' });
        }
    }

    /** Validates that border style is one of: solid, dashed, dotted */
    checkBorderStyle(prop: any, accept: ValidationAcceptor): void {
        const val = prop.value;
        if (val && !VALID_BORDER_STYLES.has(val.toLowerCase())) {
            accept('error', `The border "${val}" is not valid. Expected: solid, dashed, dotted.`, { node: prop, property: 'value' });
        }
    }

    /** Validates that routing value is one of: direct, orthogonal, curved */
    checkRoutingValue(prop: any, accept: ValidationAcceptor): void {
        const val = prop.value;
        if (val && val.toLowerCase() !== 'direct' && val.toLowerCase() !== 'orthogonal' && val.toLowerCase() !== 'curved') {
            accept('error', `The routing "${val}" is not valid. Expected: direct, orthogonal, curved.`, { node: prop, property: 'value' });
        }
    }

    /** Validates that jump value is true or false */
    checkJumpValue(prop: any, accept: ValidationAcceptor): void {
        const val = prop.value;
        if (val && val.toLowerCase() !== 'true' && val.toLowerCase() !== 'false') {
            accept('error', 'Jump must be true or false.', { node: prop, property: 'value' });
        }
    }

    /** Validates that dashed value is true or false */
    checkDashedValue(prop: any, accept: ValidationAcceptor): void {
        const val = prop.value;
        if (!val) return;
        const trimmed = val.replace(/^["']|["']$/g, '').toLowerCase();
        if (trimmed !== 'true' && trimmed !== 'false') {
            accept('error', 'Dashed must be true or false.', { node: prop, property: 'value' });
        }
    }

    /** Validates that shape value is one of the known shapes (Box, Cylinder, Person, etc.) */
    checkShapeValue(prop: any, accept: ValidationAcceptor): void {
        const val = prop.value;
        if (!val) return;
        const trimmed = val.replace(/^["']|["']$/g, '').toLowerCase();
        const display = val.replace(/^["']|["']$/g, '');
        if (trimmed && !VALID_SHAPES.has(trimmed)) {
            accept('error', `The shape "${display}" is not valid.`, { node: prop, property: 'value' });
        }
    }

    /** Validates that metadata property is true or false */
    checkMetadataProperty(prop: any, accept: ValidationAcceptor): void {
        const val = prop.value;
        if (!val) return;
        const trimmed = val.replace(/^["']|["']$/g, '').toLowerCase();
        if (trimmed !== 'true' && trimmed !== 'false') {
            accept('error', 'Metadata must be true or false.', { node: prop, property: 'value' });
        }
    }

    /** Validates that color value is a valid hex code (#fff, #ffffff) or CSS named color */
    checkColorValue(prop: any, accept: ValidationAcceptor): void {
        const val = prop.value;
        if (!val) return;
        const trimmed = val.replace(/^["']|["']$/g, '');
        if (!trimmed) return;
        if (/^#[a-fA-F0-9]{3}([a-fA-F0-9]{3})?$/.test(trimmed)) return;
        if (CSS_NAMED_COLORS.has(trimmed.toLowerCase())) return;
        accept('error', `Invalid color '${trimmed}'. Expected a hex code (e.g. #ffff00) or a CSS named color (e.g. yellow).`, { node: prop, property: 'value' });
    }

    /** Strips surrounding quotes from a raw token value. */
    private unquote(value: string | undefined): string {
        return (value ?? '').replace(/^["']|["']$/g, '');
    }

    /**
     * Validates that a token value is an integer, mirroring the Integer.parseInt
     * checks of the Structurizr DSL parsers. Quoted values are skipped when the
     * grammar allows STRING at that position.
     */
    private checkIntegerToken(
        node: AstNode,
        raw: string | undefined,
        accept: ValidationAcceptor,
        property: string,
        message: string,
        options: { min?: number; max?: number; allowQuoted?: boolean } = {}
    ): void {
        const trimmed = (raw ?? '').trim();
        if (!trimmed) return;
        if (/^["']/.test(trimmed) && /["']$/.test(trimmed)) {
            if (options.allowQuoted) return;
            accept('error', message, { node, property });
            return;
        }
        const value = this.unquote(trimmed);
        if (!/^[+-]?\d+$/.test(value)) {
            accept('error', message, { node, property });
            return;
        }
        const numeric = Number(value);
        if ((options.min !== undefined && numeric < options.min) ||
            (options.max !== undefined && numeric > options.max)) {
            accept('error', message, { node, property });
        }
    }

    /** Validates relationship position (0-100). */
    checkPositionProperty(prop: PositionProperty, accept: ValidationAcceptor): void {
        this.checkIntegerToken(prop, prop.value, accept, 'value', 'Position must be an integer between 0 and 100.');
    }

    /** Validates opacity (0-100). */
    checkOpacityProperty(prop: OpacityProperty, accept: ValidationAcceptor): void {
        this.checkIntegerToken(prop, prop.value, accept, 'value', 'Opacity must be an integer between 0 and 100.');
    }

    /** Validates relationship line thickness. */
    checkThicknessProperty(prop: ThicknessProperty, accept: ValidationAcceptor): void {
        this.checkIntegerToken(prop, prop.value, accept, 'value', 'Thickness must be a positive integer.');
    }

    /** Validates font size (integer, or a quoted value where the grammar allows one). */
    checkFontSizeProperty(prop: FontSizeProperty, accept: ValidationAcceptor): void {
        this.checkIntegerToken(prop, prop.value, accept, 'value', 'Font size must be a positive integer.', { allowQuoted: true });
    }

    /** Validates element/relationship width (integer, or a quoted value where the grammar allows one). */
    checkWidthProperty(prop: WidthProperty, accept: ValidationAcceptor): void {
        this.checkIntegerToken(prop, prop.value, accept, 'value', 'Width must be a positive integer.', { allowQuoted: true });
    }

    /** Validates element height (integer, or a quoted value where the grammar allows one). */
    checkHeightProperty(prop: HeightProperty, accept: ValidationAcceptor): void {
        this.checkIntegerToken(prop, prop.value, accept, 'value', 'Height must be a positive integer.', { allowQuoted: true });
    }

    /** Validates element stroke width (integer, or a quoted value where the grammar allows one). */
    checkStrokeWidthProperty(prop: StrokeWidthProperty, accept: ValidationAcceptor): void {
        this.checkIntegerToken(prop, prop.value, accept, 'value', 'Stroke width must be an integer between 1 and 10.', { allowQuoted: true });
    }

    /** Validates the terminology metadata symbols. */
    checkTerminologyMetadata(node: TerminologyBlock, accept: ValidationAcceptor): void {
        for (const symbol of node.metadata ?? []) {
            if (!['square', 'round', 'curly', 'angle', 'double-angle', 'none'].includes(symbol.toLowerCase())) {
                accept('error', 'Expected: metadata <square|round|curly|angle|double-angle|none>', { node, property: 'metadata' });
            }
        }
    }

    /** Validates autolayout rank direction and separations (positive integers in pixels). */
    checkAutoLayout(node: AutoLayoutProperty, accept: ValidationAcceptor): void {
        if (node.direction !== undefined && !['tb', 'bt', 'lr', 'rl'].includes(node.direction)) {
            accept('error', 'Valid rank directions are: tb|bt|lr|rl', { node, property: 'direction' });
        }
        this.checkIntegerToken(node, node.rankSeparation, accept, 'rankSeparation', 'Rank separation must be a positive integer in pixels.');
        this.checkIntegerToken(node, node.nodeSeparation, accept, 'nodeSeparation', 'Node separation must be a positive integer in pixels.');
    }

    /** Validates health check interval (positive) and timeout (zero or positive). */
    checkHealthCheck(node: HealthCheck, accept: ValidationAcceptor): void {
        this.checkIntegerToken(node, node.interval, accept, 'interval', 'The interval must be a positive integer (number of seconds).', { min: 1 });
        this.checkIntegerToken(node, node.timeout, accept, 'timeout', 'The timeout must be zero or a positive integer (number of milliseconds).', { min: 0 });
    }

    /** Validates that instances value is a positive integer or a range (e.g. 1..5, 1..N, 1..*) */
    checkInstancesValue(prop: InstancesProperty, accept: ValidationAcceptor): void {
        const error = this.instancesValueError(prop.value);
        if (error) {
            accept('error', error, { node: prop, property: 'value' });
        }
    }

    /** Validates the positional instances token of a deployment node. */
    checkDeploymentInstances(node: DeploymentNode, accept: ValidationAcceptor): void {
        const error = this.instancesValueError(node.instances);
        if (error) {
            accept('error', error, { node, property: 'instances' });
        }
    }

    /**
     * Mirrors DeploymentNode.setInstances: a positive integer, or a range with an
     * upper bound that is not below the lower bound.
     */
    private instancesValueError(raw: string | undefined): string | undefined {
        const value = this.unquote((raw ?? '').trim());
        if (!value) return undefined;
        if (/^\d+$/.test(value)) {
            return Number(value) >= 1 ? undefined : 'Number of instances must be a positive integer or a range.';
        }
        const range = /^(\d*)\.\.(\d*|N|\*)$/.exec(value);
        if (!range) {
            return 'Number of instances must be a positive integer or a range.';
        }
        const [, lower, upper] = range;
        if (lower && upper && /^\d+$/.test(upper) && Number(lower) > Number(upper)) {
            return 'Range upper bound must be greater than the lower bound.';
        }
        return undefined;
    }

    /** Validates that only one view across the entire document is marked as 'default' */
    checkOnlyOneDefaultView(doc: C4Document, accept: ValidationAcceptor): void {
        const detectedDefaultMarkers: any[] = [];
        for (const view of this.collectDocumentViews(doc)) {
            // Filtered views carry the marker as `defaultView`, every other view type as `defaultViews`.
            for (const marker of [...(view.defaultViews ?? []), ...(view.defaultView ?? [])]) {
                detectedDefaultMarkers.push(marker);
            }
        }
        if (detectedDefaultMarkers.length > 1) {
            // The last marker wins; the earlier ones are the ones that never take effect.
            const winner = detectedDefaultMarkers[detectedDefaultMarkers.length - 1];
            detectedDefaultMarkers.slice(0, -1).forEach(marker => {
                accept('warning', "Only one view can be marked as 'default' across the entire workspace.", {
                    node: marker,
                    property: 'value',
                    relatedInformation: relatedLocation(winner, 'This view is marked as default')
                });
            });
        }
    }
}
