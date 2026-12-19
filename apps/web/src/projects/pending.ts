/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createSignal } from 'solid-js';

type Drain = () => Promise<void>;

const drains = new Set<Drain>();
const operations = new Set<Promise<unknown>>();
const [legacyProjectBusy, setBusy] = createSignal(false);
let transition: Promise<unknown> | undefined;
let switching = false;

export { legacyProjectBusy };

export function isNativeWindowShortcut(event: Event): boolean {
	const key = event as KeyboardEvent;
	const name = key.key?.toLowerCase();
	return !!window.__orbitalWindowUi && key.metaKey && !key.ctrlKey && !key.altKey
		&& !key.shiftKey && (name === 'w' || name === 'q');
}

/** The inert editor still has shortcut listeners on the window. */
export function blockLegacyProjectShortcut(event: Event): void {
	if (!legacyProjectBusy() || isNativeWindowShortcut(event)) return;
	event.preventDefault();
	event.stopImmediatePropagation();
}

/** Keep a departing writer registered until its pending changes reach disk. */
export function registerLegacyDrain(drain: Drain): () => void {
	if (!drains.size) window.addEventListener('legacy-close-requested', onCloseRequested);
	drains.add(drain);
	return () => {
		drains.delete(drain);
		if (!drains.size) window.removeEventListener('legacy-close-requested', onCloseRequested);
	};
}

/** An operation can add manifest entries or source edits after a native call has returned. */
export async function trackLegacyOperation<T>(run: () => Promise<T>): Promise<T> {
	if (transition) throw new Error('Wait for the current project operation to finish.');
	const operation = Promise.resolve().then(run);
	operations.add(operation);
	try {
		return await operation;
	} finally {
		operations.delete(operation);
	}
}

export async function settleLegacyOperations(): Promise<void> {
	while (operations.size) await Promise.allSettled([...operations]);
}

export async function drainLegacyProject(skip?: Drain): Promise<void> {
	// Probing and registration have to finish before taking the manifest snapshot.
	if (operations.size) await settleLegacyOperations();
	const results = await Promise.allSettled([...drains].filter((drain) => drain !== skip).map((drain) => drain()));
	for (const result of results) {
		if (result.status === 'rejected') throw result.reason;
	}
}

export async function withLegacyProjectTransition<T>(run: () => Promise<T>): Promise<T> {
	while (transition) await transition.catch(() => {});
	const { promise, resolve, reject } = Promise.withResolvers<T>();
	transition = promise;
	setBusy(true);
	try {
		resolve(run());
	} catch (error) {
		reject(error);
	}
	try {
		return await promise;
	} finally {
		transition = undefined;
		setBusy(false);
	}
}

export const legacyProjectSwitching = (): boolean => switching;

export function withLegacyProjectSwitch<T>(run: () => Promise<T>): Promise<T> {
	return withLegacyProjectTransition(async () => {
		await settleLegacyOperations();
		switching = true;
		try {
			await drainLegacyProject();
			return await run();
		} finally {
			switching = false;
		}
	});
}

function onCloseRequested(event: Event): void {
	const detail = (event as CustomEvent<{ waitUntil(promise: Promise<void>): void }>).detail;
	if (typeof detail?.waitUntil === 'function') {
		detail.waitUntil(withLegacyProjectTransition(drainLegacyProject));
	}
}
