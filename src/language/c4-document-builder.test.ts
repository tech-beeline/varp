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

import { describe, it, expect, vi } from 'vitest';
import { DocumentState, type FileSystemProvider, type LangiumDocument } from 'langium';
import { URI } from 'vscode-uri';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { createC4Services } from './c4-module';

const INCLUDING = 'file:///ws/including.dsl';
const OTHER = 'file:///ws/other.dsl';
const TARGET = 'https://example.com/fragment.dsl';

const INCLUDING_CONTENT = `workspace {

    model {
        !include https://example.com/fragment.dsl
    }

}
`;

const OTHER_CONTENT = `workspace {

    model {
        other = softwareSystem "Other"
    }

}
`;

const TARGET_CONTENT = `fragment = softwareSystem "Fragment"
`;

/** In-memory file system: the keys of `files` are the file contents by URI. */
function memoryFileSystem(files: Record<string, string>): FileSystemProvider {
    const notFound = (key: string) => {
        const error: any = new Error(`ENOENT: ${key}`);
        error.code = 'ENOENT';
        return error;
    };
    const provider = {
        async readFile(uri: URI) {
            const key = uri.toString();
            const content = files[key];
            if (content === undefined) throw notFound(key);
            return content;
        },
        async readDirectory(uri: URI) {
            const prefix = uri.toString().replace(/\/$/, '') + '/';
            return Object.keys(files)
                .filter((key) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
                .map((key) => ({ uri: URI.parse(key), isFile: true, isDirectory: false }));
        },
        async stat(uri: URI) {
            return { uri, isFile: files[uri.toString()] !== undefined, isDirectory: false };
        },
        async exists(uri: URI) {
            return files[uri.toString()] !== undefined;
        }
    };
    return provider as unknown as FileSystemProvider;
}

function messages(document: LangiumDocument): string[] {
    return (document.diagnostics ?? []).map((diagnostic) =>
        typeof diagnostic.message === 'string' ? diagnostic.message : diagnostic.message.value
    );
}

/** Builds the services and indexes the two documents, as the workspace scan does. */
function indexDocuments(files: Record<string, string>) {
    const services = createC4Services({
        connection: undefined as any,
        fileSystemProvider: () => memoryFileSystem(files)
    }).C4;
    const documents = services.shared.workspace.LangiumDocuments;
    const factory = services.shared.workspace.LangiumDocumentFactory;
    documents.addDocument(factory.fromString(INCLUDING_CONTENT, URI.parse(INCLUDING)));
    documents.addDocument(factory.fromString(OTHER_CONTENT, URI.parse(OTHER)));
    return { services, documents, including: documents.getDocument(URI.parse(INCLUDING))! };
}

/** Builds the services and indexes a single workspace document in an in-memory file system. */
function projectDocuments(files: Record<string, string>, rootUri: URI) {
    const services = createC4Services({
        connection: undefined as any,
        fileSystemProvider: () => memoryFileSystem(files)
    }).C4;
    const documents = services.shared.workspace.LangiumDocuments;
    const factory = services.shared.workspace.LangiumDocumentFactory;
    const root = factory.fromString(files[rootUri.toString()], rootUri);
    documents.addDocument(root);
    return { services, documents, root };
}

/** Opens the given documents in the editor: their text wins over the file system. */
function openDocuments(services: any, documents: Record<string, string>) {
    const textDocuments = services.shared.workspace.TextDocuments;
    for (const [uri, text] of Object.entries(documents)) {
        textDocuments.set(TextDocument.create(uri, 'c4', 1, text));
    }
}

describe('workspace-wide diagnostics', () => {
    // The group separator is a workspace-wide model property: the fragment's
    // diagnostics change when the root document declares it, although the fragment
    // itself was not edited. The fragment is closed in the editor.
    const groupRoot = (properties: string) => `workspace {
    model {
${properties}        !include "fragment.dsl"
    }
}
`;
    const GROUP_FRAGMENT = `group "Outer" {
    group "Inner" {
        person "User"
    }
}
`;
    const GROUP_SEPARATOR = `        properties {
            structurizr.groupSeparator "/"
        }
`;
    const ROOT_URI = URI.parse('file:///ws/root.dsl');
    const FRAGMENT_URI = URI.parse('file:///ws/fragment.dsl');

    it('refreshes a closed included file when its workspace changes', async () => {
        const { services, documents, root } = projectDocuments({
            [ROOT_URI.toString()]: groupRoot(''),
            [FRAGMENT_URI.toString()]: GROUP_FRAGMENT
        }, ROOT_URI);
        openDocuments(services, { [ROOT_URI.toString()]: groupRoot('') });
        const builder = services.shared.workspace.DocumentBuilder;
        await builder.build([root], { validation: true });
        const fragment = documents.getDocument(FRAGMENT_URI)!;
        expect(messages(fragment).join(' ')).toContain('groupSeparator');

        openDocuments(services, { [ROOT_URI.toString()]: groupRoot(GROUP_SEPARATOR) });
        await builder.update([ROOT_URI], []);

        expect(messages(fragment).join(' ')).not.toContain('groupSeparator');
    });

    it('refreshes a closed workspace when an included file changes', async () => {
        const rootContent = `workspace {
    model {
        !include "fragment.dsl"
        softwareSystem "Shared"
    }
}
`;
        const { services, root } = projectDocuments({
            [ROOT_URI.toString()]: rootContent,
            [FRAGMENT_URI.toString()]: 'softwareSystem "Shared"\n'
        }, ROOT_URI);
        openDocuments(services, { [FRAGMENT_URI.toString()]: 'softwareSystem "Shared"\n' });
        const builder = services.shared.workspace.DocumentBuilder;
        await builder.build([root], { validation: true });
        expect(messages(root).join(' ')).toContain("named 'Shared' already exists");

        openDocuments(services, { [FRAGMENT_URI.toString()]: 'person "Other"\n' });
        await builder.update([FRAGMENT_URI], []);

        expect(messages(root).join(' ')).not.toContain("named 'Shared' already exists");
    });
});

describe('include discovery', () => {
    it('loads the includes of documents indexed by the workspace scan', async () => {
        // The documents are indexed as after the workspace scan, and the update
        // arrives for another file: scanning a document must not depend on it
        // being part of the call that triggered the build phases.
        const { services, documents, including } = indexDocuments({
            [INCLUDING]: INCLUDING_CONTENT,
            [OTHER]: OTHER_CONTENT,
            [TARGET]: TARGET_CONTENT
        });

        const builder = services.shared.workspace.DocumentBuilder;
        const validated: string[][] = [];
        builder.onDocumentPhase(DocumentState.Validated, (document) => {
            if (document.uri.toString() === INCLUDING) {
                validated.push(messages(document));
            }
        });

        await builder.update([URI.parse(OTHER)], []);

        expect(documents.hasDocument(URI.parse(TARGET))).toBe(true);
        expect(validated.length).toBeGreaterThan(0);
        for (const reported of validated) {
            expect(reported.join(' ')).not.toContain('could not be found');
        }
    });

    it('reports a target that is missing', async () => {
        const { services, documents, including } = indexDocuments({
            [INCLUDING]: INCLUDING_CONTENT,
            [OTHER]: OTHER_CONTENT
        });

        await services.shared.workspace.DocumentBuilder.update([URI.parse(OTHER)], []);

        expect(documents.hasDocument(URI.parse(TARGET))).toBe(false);
        expect(messages(including).join(' ')).toContain('could not be found');
    });
});

describe('notifications for an included fragment', () => {
    // The diagram preview is refreshed by a notification that always carries the
    // ROOT workspace URI, so a fragment edit has to notify the root.
    const ROOT_URI = URI.parse('file:///ws/view-root.dsl');
    const MODEL_URI = URI.parse('file:///ws/view-model.dsl');
    const VIEWS_URI = URI.parse('file:///ws/view-views.dsl');

    const ROOT = `workspace {
    model {
        !include "view-model.dsl"
    }
    views {
        !include "view-views.dsl"
    }
}
`;
    const MODEL = 'system = softwareSystem "System"\n';
    // No explicit key: the generated key embeds the view's offset hash.
    const views = (prefix: string) => `${prefix}systemContext system {
    include *
}
`;

    /** Builds the workspace and returns the notification target of its root. */
    function project() {
        const files = {
            [ROOT_URI.toString()]: ROOT,
            [MODEL_URI.toString()]: MODEL,
            [VIEWS_URI.toString()]: views('')
        };
        const { services, root } = projectDocuments(files, ROOT_URI);
        openDocuments(services, {
            [ROOT_URI.toString()]: ROOT,
            [MODEL_URI.toString()]: MODEL,
            [VIEWS_URI.toString()]: views('')
        });
        const notified: Array<{ uri: string; views: Array<{ key: string }> }> = [];
        const handler = services.generation.C4GeneratorHandler;
        handler.onViewsUpdated = (uri, refs) => notified.push({ uri, views: refs });
        return { services, root, handler, notified };
    }

    it('notifies the root when a model fragment changes', async () => {
        const { services, root, notified } = project();
        const builder = services.shared.workspace.DocumentBuilder;
        await builder.build([root], { validation: true });

        notified.length = 0;
        const model = services.shared.workspace.LangiumDocuments.getDocument(MODEL_URI)!;
        openDocuments(services, { [MODEL_URI.toString()]: 'system = softwareSystem "Renamed"\n' });
        await builder.update([MODEL_URI], []);

        expect(model).toBeDefined();
        expect(notified.map(entry => entry.uri)).toContain(ROOT_URI.toString());
    });

    it('reports the view keys of a changed views fragment, not the cached ones', async () => {
        const { services, root, handler, notified } = project();
        const builder = services.shared.workspace.DocumentBuilder;
        await builder.build([root], { validation: true });
        const before = handler.getViewRefs(ROOT_URI.toString()).map(ref => ref.key);
        expect(before).toHaveLength(1);

        // A leading line shifts the view, so its offset hash - and with it the key - changes.
        openDocuments(services, { [VIEWS_URI.toString()]: views('// shifted\n') });
        await builder.update([VIEWS_URI], []);

        const after = handler.getViewRefs(ROOT_URI.toString()).map(ref => ref.key);
        expect(after).toHaveLength(1);
        expect(after[0]).not.toBe(before[0]);
        expect(notified.at(-1)?.views.map(ref => ref.key)).toEqual(after);
    });
});

describe('reads during a build pass', () => {
    const ROOT = 'file:///ws/workspace.dsl';
    const SYSTEMS = 'file:///ws/systems.dsl';
    const RELATIONS = 'file:///ws/relations.dsl';

    const FILES = {
        [ROOT]: `workspace {
    model {
        !include systems.dsl
        !include relations.dsl
    }
    views {
        systemContext a "ctx" {
            include *
        }
    }
}
`,
        [SYSTEMS]: `a = softwareSystem "Alpha"
b = softwareSystem "Beta"
`,
        [RELATIONS]: `a -> b "Calls"
`
    };

    it('serves a read issued while the workspace is being built from the finished build', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const { services, root } = projectDocuments(FILES, URI.parse(ROOT));
            const builder = services.shared.workspace.DocumentBuilder;
            const handler = services.generation.C4GeneratorHandler;

            const build = builder.build([root], { validation: true });
            // The client asks for the model as soon as the build starts reporting
            // content, while the pass that loads the fragments is still running.
            const content = handler.ensureContentForUri(ROOT);
            const view = handler.getViewContentForUri(ROOT, 'ctx');

            await build;
            const [entry, payload] = await Promise.all([content, view]);

            const reported = warn.mock.calls.map((args) => args.join(' '));
            expect(reported.filter((message) => message.includes('ComputedScopes'))).toEqual([]);

            const systems = entry?.json.model.softwareSystems ?? [];
            expect(systems.map((system: any) => system.name)).toEqual(['Alpha', 'Beta']);
            expect(systems[0].relationships).toHaveLength(1);
            expect(systems[0].relationships[0].destinationId).toBe(systems[1].id);

            const elements = payload?.json.views.systemContextViews?.[0]?.elements ?? [];
            expect(elements.map((element: any) => element.id))
                .toEqual(expect.arrayContaining(systems.map((system: any) => system.id)));
        } finally {
            warn.mockRestore();
        }
    });
});
