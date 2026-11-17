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

import { DocumentState, LangiumDocument, WorkspaceCache } from 'langium';
import { isWorkspace, C4Document, isC4Document } from '../generated/ast';
import { URI } from 'vscode-uri';
import * as includeResolver from './c4-include-resolver';
import type { C4Services } from './c4-module';
import { C4JsonEnricher, type EnrichOptions } from './c4-json-enricher';
import { applyDrawioLayoutToView } from './c4-drawio-layout';
import type { ViewRef } from '../shared/view-refs';

/**
 * A generated workspace JSON together with the generation of the build it was
 * produced from. `generation` is a monotonically increasing counter, incremented
 * once per generated JSON, so the client can tell whether a payload is a NEW
 * build (full Workspace rebuild needed) or the SAME build it already rendered
 * (only a changeView is needed). The pair is stored in the cache, but the counter
 * itself lives module-level, so the cached JSON object is never mutated.
 */
export interface GeneratedJson {
    /** The Structurizr-compatible workspace JSON (immutable for consumers). */
    json: any;
    /** Generation of the build this payload was produced from. */
    generation: number;
}

/**
 * Global, monotonically increasing generation counter. Incremented once per
 * generated workspace JSON, so a build keeps its generation across deliveries
 * and the client can tell a new build (full rebuild) from the same build it has
 * already rendered (changeView only).
 */
let jsonGeneration = 0;

/**
 * Handles JSON generation lifecycle: listens to document build phases (post-validation),
 * generates Structurizr-compatible JSON for each workspace document, and caches the results.
 * Provides URI-based lookup for the extension to retrieve cached JSON for diagram rendering.
 */
export class C4GeneratorHandler {
    private jsonCache: WorkspaceCache<string, GeneratedJson>;
    private services: C4Services;
    /**
     * Root workspace URIs that currently have cached JSON. Kept in sync with
     * jsonCache: on every workspace update the WorkspaceCache is wiped wholesale,
     * so this set must be reset as well (see the onUpdate hook in the
     * constructor) - otherwise it accumulates phantom projects (deleted,
     * renamed or closed files) that list-projects would report as available.
     */
    private cachedUris: Set<string> = new Set();
    /**
     * Roots already reported as "declares no workspace, cannot be generated".
     * Keeps the diagnostic to one line per broken episode instead of repeating it
     * on every build cycle while the file stays broken.
     */
    private ungeneratableRoots: Set<string> = new Set();
    /**
     * Every URI that was successfully generated at least once. Unlike cachedUris
     * this is never cleared, so a project that stops being generatable is reported
     * instead of only leaving the project list.
     */
    private everGenerated: Set<string> = new Set();
    /**
     * Set when a workspace update invalidated jsonCache. The next
     * updateMemoryCache() then rebuilds cachedUris from scratch and regenerates
     * every still-live root, so editing one project does not silently drop the
     * cached JSON of the other open projects.
     */
    private pendingReset = false;
    /** Enriches the render JSON with the documentation fields the render pipeline does not produce. */
    private enricher: C4JsonEnricher;
    /** In-flight generate() promises keyed by root workspace URI. Coalesces the
     *  duplicate generate() calls that a single build cycle produces (one per
     *  fragment document), so a root workspace is generated exactly once and its
     *  external themes are fetched once - not once per fragment. */
    private readonly pendingGenerate = new Map<string, Promise<void>>();
    /** Last per-view payload generated for a root URI, for text-measurement relayouts. */
    private readonly lastViewPayload = new Map<string, GeneratedJson & { viewKey: string }>();
    /**
     * Newest workspace node that arrived for a URI whose generation was still in
     * flight. The in-flight build may have started from an older AST, so this one
     * is regenerated as soon as it finishes instead of being dropped.
     */
    private readonly queuedWorkspaces = new Map<string, any>();

    /**
     * Optional callback invoked after a workspace's JSON has been generated and
     * cached on demand. The generation identifies the build this (uri, json) pair
     * came from (it is not mutated into the json).
     */
    public onJsonGenerated?: (uri: string, json: any, generation: number) => void;

    /**
     * Optional callback invoked after each build with the workspace's view list.
     * The client uses it to refresh the preview without generating the workspace
     * JSON; the per-view payload is generated on demand.
     */
    public onViewsUpdated?: (uri: string, views: ViewRef[]) => void;

    constructor(services: C4Services) {
        this.services = services;
        this.jsonCache = new WorkspaceCache<string, any>(services.shared);
        this.enricher = new C4JsonEnricher(services.shared);

        // Mirror the WorkspaceCache lifecycle for cachedUris: jsonCache is wiped
        // wholesale on every update, so the URI list must be dropped at the same
        // moment, otherwise it drifts (phantom projects) and its first entry, used
        // as the default project by the MCP tools, may point at a document that no
        // longer exists. Dropping it here rather than lazily in updateMemoryCache
        // also means list-projects never reports a project whose JSON was just
        // invalidated; the list is repopulated as generation succeeds.
        services.shared.workspace.DocumentBuilder.onUpdate(() => {
            this.cachedUris.clear();
            this.pendingReset = true;
            // A view payload belongs to the AST it was built from; a document
            // update makes it stale for text-measurement relayouts.
            this.lastViewPayload.clear();
            // A fragment edit does not bump the root's text version, so the view
            // refs memo cannot notice it on its own.
            this.services.generation.C4JsonGenerator.invalidateViewRefs();
        });

        // Regenerate JSON once documents are validated. The state is referenced by
        // name rather than by value, and generation (fire-and-forget) starts only
        // after the validation phase has completed.
        services.shared.workspace.DocumentBuilder.onBuildPhase(
            DocumentState.Validated,
            (documents) => this.updateMemoryCache(documents)
        );
    }

    /**
     * Called after each build cycle. Collects the UNIQUE root workspace documents
     * reachable from the validated `documents` and notifies the client about their
     * views. The full workspace JSON is generated lazily, only when a consumer
     * (export, MCP, fitness checks) asks for it, so an edit does not pay for it.
     *
     * A build cycle passes every changed document (the workspace file AND each
     * !include fragment). Without dedup, the client would be notified once per
     * fragment (1 + N fragments) for the same root. Here each root is notified
     * once: documents that ARE workspaces map to themselves, fragments resolve to
     * their owning root via findRootWorkspace(), and duplicate roots collapse by
     * the Map key.
     *
     * When the preceding update invalidated the JSON cache (pendingReset), every
     * loaded root is checked for a broken AST so a project that stops parsing is
     * reported even when the build cycle does not touch it.
     */
    private updateMemoryCache(documents: LangiumDocument[]) {
        const roots = new Map<string, any>();
        for (const doc of documents) {
            const direct = this.getWorkspaceNode(doc);
            if (direct) {
                roots.set(doc.uri.toString(), direct);
            } else {
                // Fragment (include/extends target, or a bare C4Document): resolve
                // the owning root workspace and mark it for (re)generation.
                const rootDoc = this.findRootWorkspace(doc.uri.toString());
                const rootNode = rootDoc ? this.getWorkspaceNode(rootDoc) : undefined;
                if (rootDoc && rootNode) {
                    roots.set(rootDoc.uri.toString(), rootNode);
                }
            }
        }

        if (this.pendingReset) {
            this.pendingReset = false;
            for (const doc of this.services.shared.workspace.LangiumDocuments.all.toArray()) {
                const uri = doc.uri.toString();
                if (!this.getWorkspaceNode(doc)) {
                    // A loaded document that declares no workspace cannot be
                    // generated: its AST is not a parsed workspace (syntax error, an
                    // empty/unreadable file, or several workspace blocks). Reported
                    // once per broken episode, so the reason a project is not served
                    // is visible at build time.
                    this.reportUngeneratableRoot(doc);
                    continue;
                }
                this.clearUngeneratableRoot(uri);
            }
        }

        for (const [uri, workspaceNode] of roots) {
            this.onViewsUpdated?.(uri, this.services.generation.C4JsonGenerator.getViewRefs(workspaceNode));
        }
    }

    /**
     * Logs once, per URI, that a loaded root document cannot be generated because
     * its AST declares no workspace. Parse errors are included in the message.
     */
    private reportUngeneratableRoot(doc: LangiumDocument): void {
        const uri = doc.uri.toString();
        if (this.ungeneratableRoots.has(uri)) {
            return;
        }
        // Only projects that were generated before are reported: a fragment or a
        // never-working file would otherwise log on every build cycle.
        if (!this.everGenerated.has(uri)) {
            return;
        }
        this.ungeneratableRoots.add(uri);
        const parserErrors = doc.parseResult.parserErrors ?? [];
        const detail = parserErrors.length > 0
            ? parserErrors.slice(0, 3).map(e => e.message.replace(/\s+/g, ' ')).join(' | ')
            : 'no workspace block found in the document';
        console.warn(`[C4 Build] Root ${uri} declares no workspace and cannot be generated: ${detail}`);
    }

    /** Forgets a previously reported ungeneratable root once it parses again. */
    private clearUngeneratableRoot(uri: string): void {
        this.ungeneratableRoots.delete(uri);
    }

    /**
     * Waits for a running build/update pass to finish before reading the model.
     *
     * A pass indexes the !include fragments it discovers as it goes and links them only
     * when it drains them at the end. Reading the model in between resolves references
     * against that incomplete index, which silently leaves the affected elements and
     * relationships out of the JSON. The client asks for the JSON as soon as the build
     * reports its views, so generation regularly lands in that window.
     */
    private async waitForBuild(): Promise<void> {
        const builder = this.services.shared.workspace.DocumentBuilder as { whenIdle?: () => Promise<void> };
        await builder.whenIdle?.();
    }

    /**
     * Generates Structurizr-compatible JSON for a workspace node and stores it in the cache.
     * Logs errors if generation fails but does not throw (non-critical for the build pipeline).
     *
     * Coalesces concurrent calls for the same URI: when a build cycle registers the same
     * root workspace once per fragment document, all those calls share ONE generation
     * promise. This both avoids wasted full JSON rebuilds and guarantees the external
     * theme files are fetched once per rebuild instead of once per fragment.
     */
    private generateAndCache(uri: string, workspace: any): Promise<void> {
        const pending = this.pendingGenerate.get(uri);
        if (pending) {
            // A generation is already running. Its result is based on the AST it
            // started from, so queue the newest node and return the running
            // promise: the drain loop below regenerates from it afterwards.
            this.queuedWorkspaces.set(uri, workspace);
            return pending;
        }
        const promise = this.drainGenerations(uri, workspace);
        this.pendingGenerate.set(uri, promise);
        return promise;
    }

    /**
     * Generates JSON for a root URI, then keeps regenerating while newer workspace
     * nodes were queued during a generation. Queued calls are only recorded while
     * a generation is in flight, so this loop drains them without spinning.
     */
    private async drainGenerations(uri: string, workspace: any): Promise<void> {
        let current = workspace;
        try {
            for (;;) {
                await this.doGenerateAndCache(uri, current);
                const next = this.queuedWorkspaces.get(uri);
                if (next === undefined) {
                    return;
                }
                this.queuedWorkspaces.delete(uri);
                current = next;
            }
        } finally {
            this.queuedWorkspaces.delete(uri);
            this.pendingGenerate.delete(uri);
        }
    }

    private async doGenerateAndCache(uri: string, workspace: any): Promise<void> {
        try {
            const generator = this.services.generation.C4JsonGenerator;
            const json = await generator.generate(workspace, uri);
            // Cache the json WITHOUT mutating it. The generation identifies this
            // build and stays stable across every delivery of the same payload.
            jsonGeneration += 1;
            const generation = jsonGeneration;
            this.jsonCache.set(uri, { json, generation });
            this.cachedUris.add(uri);
            this.everGenerated.add(uri);
            // Notify the client only after the JSON was generated successfully.
            this.onJsonGenerated?.(uri, json, generation);
        } catch (err) {
            console.error(`[C4 Build] Generation failed for ${uri}:`, err);
        }
    }

    /**
     * Returns the root workspace document for the given URI: the document itself
     * when it contains a Workspace node, otherwise the topmost ancestor of its
     * !include/extendsUri chain. The ancestor chain is resolved deterministically
     * via the shared include resolver (single source of truth), so fragment files
     * resolve to the workspace document that owns the generated JSON.
     */
    private findRootWorkspace(currentUri: string): LangiumDocument | undefined {
        // Check if the file itself is a workspace (bare Workspace or C4Document wrapping one)
        const self = this.services.shared.workspace.LangiumDocuments.getDocument(URI.parse(currentUri));
        if (self && this.getWorkspaceNode(self)) {
            return self;
        }

        // Walk the !include / extendsUri ancestor chain via the shared resolver.
        const chain = includeResolver.getAncestorChain(this.services.shared, currentUri);
        if (chain.length === 0) {
            // A loaded document with no workspace node and no owning workspace is
            // not a root: reads must not resolve to a document that has no
            // workspace to generate (see reportUngeneratableRoot).
            return undefined;
        }
        const rootUri = chain[chain.length - 1];
        const root = this.services.shared.workspace.LangiumDocuments.getDocument(URI.parse(rootUri));
        return root && this.getWorkspaceNode(root) ? root : undefined;
    }

    /**
     * Returns the Workspace AST node of a document (bare root or wrapped inside a
     * C4Document), or undefined if the document has no workspace.
     */
    private getWorkspaceNode(doc: LangiumDocument): any | undefined {
        const root = doc.parseResult.value;
        if (isWorkspace(root)) {
            return root;
        }
        if (isC4Document(root) && Array.isArray(root.workspaces) && root.workspaces.length > 0) {
            return root.workspaces[0];
        }
        return undefined;
    }

    /**
     * Returns the root workspace document URIs that currently have cached JSON.
     * Used by MCP to enumerate the available projects/workspaces.
     */
    public getCachedUris(): string[] {
        // Sorted so the list (and in particular its first entry, which the MCP
        // tools use as the default project) is stable across build cycles and does
        // not depend on document insertion order.
        return Array.from(this.cachedUris).sort();
    }

    /**
     * Root workspace documents that can be served: every loaded document declaring
     * a workspace (whether or not its JSON is cached right now) plus the URIs with
     * generated JSON. Project discovery is kept independent of the cache, which any
     * document update wipes, so a project stays discoverable while its JSON is
     * regenerated on the next read or build.
     */
    public getProjectUris(): string[] {
        const uris = new Set<string>(this.cachedUris);
        for (const doc of this.services.shared.workspace.LangiumDocuments.all.toArray()) {
            if (this.getWorkspaceNode(doc)) {
                uris.add(doc.uri.toString());
            }
        }
        return Array.from(uris).sort();
    }

    /**
     * Resolves the root workspace document URI for the given URI.
     * Walks up !include / extendsUri chains so that fragment files resolve
     * to the workspace document that owns the generated JSON.
     */
    public getRootUri(uri: string): string {
        const rootDoc = this.findRootWorkspace(uri);
        return rootDoc ? rootDoc.uri.toString() : uri;
    }

    /**
     * Public API: retrieves the cached (json, generation) PAIR for a document URI.
     * Finds the root workspace for the URI and returns its cached JSON content
     * together with the generation of the build it came from. The pair is
     * returned as cached, so repeated reads of the same build report the same
     * generation and the client can tell a view switch from a rebuild. Returns
     * null if no cached content is found.
     */
    public getContentForUri(uri: string): GeneratedJson | null {
        const rootUri = this.getRootUri(uri);
        const entry = this.jsonCache.get(rootUri);

        if (!entry) {
            console.warn(`[C4 Build] No cached content found for root: ${rootUri}`);
            return null;
        }

        return entry;
    }

    /**
     * Same as {@link getContentForUri}, but regenerates the JSON when the cache has
     * no entry for the requested root. A root can be missing from the cache while
     * its document is loaded and valid: every document update wipes the whole cache
     * (Langium WorkspaceCache) and the entry is restored by the build phase that
     * follows. Regenerating here keeps reads working when that build did not run to
     * completion. Returning null means the URI does not resolve to a generatable
     * workspace (no workspace block, syntax error, or an unknown document).
     */
    public async ensureContentForUri(uri: string): Promise<GeneratedJson | null> {
        await this.waitForBuild();
        const rootDoc = this.findRootWorkspace(uri);
        const workspaceNode = rootDoc ? this.getWorkspaceNode(rootDoc) : undefined;
        if (!rootDoc || !workspaceNode) {
            return null;
        }
        const rootUri = rootDoc.uri.toString();
        const cached = this.jsonCache.get(rootUri);
        if (cached) {
            return cached;
        }
        // Coalesced with any in-flight generation for the same root.
        await this.generateAndCache(rootUri, workspaceNode);
        const generated = this.jsonCache.get(rootUri);
        if (!generated) {
            console.warn(`[C4 Build] Could not generate content for root: ${rootUri}`);
            return null;
        }
        return generated;
    }

    /**
     * Generates the JSON limited to one view for the root workspace of the given
     * URI. The payload is remembered as the last view payload of that root, so a
     * text-measurement pass can re-lay it out, while the full workspace JSON in
     * the cache stays untouched. Returns null when the URI has no generatable
     * workspace or the view key is unknown.
     */
    public async getViewContentForUri(uri: string, viewKey: string): Promise<GeneratedJson | null> {
        await this.waitForBuild();
        const rootDoc = this.findRootWorkspace(uri);
        const workspaceNode = rootDoc ? this.getWorkspaceNode(rootDoc) : undefined;
        if (!rootDoc || !workspaceNode) {
            return null;
        }
        const rootUri = rootDoc.uri.toString();
        const json = await this.services.generation.C4JsonGenerator.generateView(workspaceNode, viewKey, rootUri);
        if (!json) {
            return null;
        }
        jsonGeneration += 1;
        const generation = jsonGeneration;
        this.everGenerated.add(rootUri);
        this.lastViewPayload.set(rootUri, { json, generation, viewKey });
        return { json, generation };
    }

    /** Texts the renderer measures to size frames for a per-view payload. */
    public getViewTextMeasurements(uri: string, viewKey: string): Record<string, any> {
        const rootUri = this.getRootUri(uri);
        return this.services.generation.C4JsonGenerator.getViewTextMeasurements(rootUri, viewKey);
    }

    /** Keys and titles of every view of the root workspace, in declaration order. */
    public getViewRefs(uri: string): ViewRef[] {
        const rootDoc = this.findRootWorkspace(uri);
        const workspace = rootDoc ? this.getWorkspaceNode(rootDoc) : undefined;
        return workspace ? this.services.generation.C4JsonGenerator.getViewRefs(workspace) : [];
    }

    /**
     * Returns the cached generated JSON for the root workspace of the given URI,
     * or undefined when no JSON has been generated yet. Unlike getContentForUri,
     * this performs no logging - it is intended for read-only inspections such as
     * the code-lens provider, where a missing cache entry is an expected state.
     */
    public getCachedContentForUri(uri: string): any {
        const rootUri = this.getRootUri(uri);
        return this.jsonCache.get(rootUri)?.json;
    }

    /**
     * Texts the renderer measures to size frames, for the cached workspace of the
     * given URI, keyed by view key. Empty when the workspace has no auto-laid-out
     * view or no JSON cached yet.
     */
    public getTextMeasurements(uri: string): Record<string, any> {
        const rootUri = this.getRootUri(uri);
        if (!this.jsonCache.get(rootUri)) return {};
        return this.services.generation.C4JsonGenerator.getTextMeasurements(rootUri);
    }

    /**
     * Re-runs the auto-layout of the cached workspace with the text widths the
     * renderer measured. The generator writes the refined coordinates back into the
     * cached JSON itself; the generation advances only when the layout actually
     * changed, so the client rebuilds from the cache only then. Returns undefined when
     * the generation does not match the cached build, so a stale measurement pass can
     * never overwrite a newer layout.
     */
    public async applyTextMeasurements(uri: string, generation: number, widths: Record<string, number>): Promise<{ views: any[]; changed: boolean; generation: number } | undefined> {
        const rootUri = this.getRootUri(uri);
        // The preview renders one view at a time: when a view payload was generated
        // last, its measurements apply to that payload, not to the full workspace
        // JSON in the cache. A view payload of a different generation is stale and
        // must not fall through to the full JSON.
        const view = this.lastViewPayload.get(rootUri);
        if (view) {
            if (view.generation !== generation) return undefined;
            const { views, changed } = await this.services.generation.C4JsonGenerator.applyViewTextMeasurements(rootUri, view.viewKey, view.json, widths ?? {});
            if (changed) {
                jsonGeneration += 1;
                view.generation = jsonGeneration;
            }
            return { views, changed, generation: view.generation };
        }
        const entry = this.jsonCache.get(rootUri);
        if (!entry || entry.generation !== generation) return undefined;
        const { views, changed } = await this.services.generation.C4JsonGenerator.applyTextMeasurements(rootUri, entry.json, widths ?? {});
        if (changed) {
            jsonGeneration += 1;
            entry.generation = jsonGeneration;
        }
        // The refined views are returned so the client patches only them instead of
        // refetching the whole workspace JSON.
        return { views, changed, generation: entry.generation };
    }

    /**
     * Applies a drawio file's layout to the cached view with the given key, changing the
     * element coordinates and relationship vertices in the cached JSON itself. The
     * generation is bumped so the client rebuilds the workspace with the imported
     * coordinates instead of only switching the view. Returns the updated view, or
     * undefined when no JSON is cached yet or the view is unknown.
     */
    public applyDrawioLayout(uri: string, viewKey: string, xml: string): { view: any } | undefined {
        const rootUri = this.getRootUri(uri);
        const entry = this.jsonCache.get(rootUri);
        if (!entry) return undefined;

        const view = applyDrawioLayoutToView(entry.json, viewKey, xml);
        if (!view) return undefined;

        // Size the paper to the imported content the same way the graphviz layout does,
        // including the auto-drawn frames (deployment nodes, groups, scope boundaries).
        this.services.generation.C4JsonGenerator.fitImportedView(rootUri, viewKey, view);

        jsonGeneration += 1;
        entry.generation = jsonGeneration;
        return { view };
    }

    /**
     * Returns the FULL Structurizr-compatible JSON for the given URI: the cached
     * render JSON enriched with the fields the render pipeline does not produce
     * (currently `documentation.decisions` from `!adrs`/`!decisions`).
     *
     * The render JSON is used as-is for the diagram preview; this method layers
     * the additional documentation content on top without re-generating the
     * model/views, so the enrichment is cheap. Returns undefined when no render
     * JSON is cached yet.
     *
     * `options` selects the optional enrichment steps (see {@link EnrichOptions});
     * the fitness checks ask for the unused elements to be pruned, the export does not.
     */
    public async getFullContentForUri(uri: string, options?: EnrichOptions): Promise<any> {
        // ensureContentForUri regenerates on demand, so the full/export JSON heals
        // the same way the render JSON does when the cache was invalidated without
        // a successful build.
        const entry = await this.ensureContentForUri(uri);
        if (!entry) return undefined;
        const rootUri = this.getRootUri(uri);

        // Deep-clone the render JSON so the cached copy stays untouched and the
        // enricher can freely inject nested `documentation` into model elements.
        const fullJson = structuredClone(entry.json);
        await this.enricher.enrich(rootUri, fullJson, options);
        return fullJson;
    }
}
