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

import type { ViewRef } from '../shared/view-refs';

/** Payload of the language server's `c4/contentUpdated` notification. */
export interface ContentUpdatedParams {
    uri: string;
    views?: ViewRef[];
}

type ContentUpdatedListener = (params: ContentUpdatedParams) => void | Promise<void>;

const listeners = new Set<ContentUpdatedListener>();

/**
 * Subscribes to the language server's `c4/contentUpdated` notification.
 *
 * The JSON-RPC connection keeps exactly ONE handler per notification method, so
 * the client registers a single dispatcher (see {@link dispatchContentUpdated})
 * and every consumer subscribes here. A second `client.onNotification` for the
 * same method silently replaces the earlier subscriber, so no consumer should
 * register its own.
 */
export function onContentUpdated(listener: ContentUpdatedListener): void {
    listeners.add(listener);
}

/** Delivers a notification to every subscriber, isolating their failures. */
export async function dispatchContentUpdated(params: ContentUpdatedParams): Promise<void> {
    for (const listener of listeners) {
        try {
            await listener(params);
        } catch (err) {
            console.warn('[C4] c4/contentUpdated listener failed:', err);
        }
    }
}
