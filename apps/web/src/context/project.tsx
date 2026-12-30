/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The open project, for everything that acts on it. A project is three names
// at once and they come apart: the id is what it *is* (the URL, the key the
// world is under), the folder is where it lives, and the display name is what
// the user calls it. Resolving the URL to a project happens once, in
// ProjectPage; this is that answer, kept current as the project is renamed
// underneath the editor, and as a draft is saved or a project is moved and its
// folder goes with it.

import { createContext, createMemo, createSignal, onCleanup, onMount, useContext, type Accessor, type JSX } from 'solid-js';
import { toast } from 'somoto';

import { flushProjectEdits, moveProject, pickSaveLocation, refreshProject, renameProject, saveProject } from '@/projects';

import type { ProjectInfo } from '@/projects';

export type ProjectContextValue = {
	/** Stable document identity, independent of its name. */
	id: Accessor<string>;
	/** Absolute project folder; empty while a draft's folder is being moved. */
	dir: Accessor<string>;
	/** Whether the project is a draft: in the app's drafts folder until it is saved. */
	draft: Accessor<boolean>;
	/** Display name in the project record. */
	name: Accessor<string>;
	/** Renames the project — the record; the folder keeps its name. */
	rename: (displayName: string) => Promise<void>;
	/** Re-reads the record, for when something else wrote it. */
	refresh: () => Promise<void>;
	/** Register the library and settings writes owned by the mounted editor. */
	setFlush: (flush?: () => Promise<void>) => void;
	/** Flushes edits, asking for a location on the first save. */
	save: () => Promise<boolean>;
	/**
	 * Moves a saved project: asks where, and moves its folder there. False
	 * when there was nothing to move (a draft, a move already running) or the
	 * user cancelled.
	 */
	move: () => Promise<boolean>;
};

const ProjectContext = createContext<ProjectContextValue>();

let activeFlush: ((unloading: boolean) => Promise<void>) | null = null;

/** Flushes the open project's pending edits in this window, before quitting. */
export async function flushActiveProject(unloading = false): Promise<void> {
	await activeFlush?.(unloading);
}

export function ProjectProvider(props: { project: ProjectInfo; children: JSX.Element }) {
	// Seeded once: the subtree is keyed on the project, so a different one
	// arrives as a new provider rather than as a new value here.
	const [info, setInfo] = createSignal(props.project);

	// While a draft's folder moves nothing may hold it: the editor keys
	// everything that does — the watcher, the library, the writer, which
	// flushes what it still owes as it goes — on `dir`, so an empty one lets
	// go of the folder, and the new one attaches it all again where it went.
	const [moving, setMoving] = createSignal(false);
	// One save or move at a time: both move the folder.
	let saving = false;
	let flushFiles: (() => Promise<void>) | undefined;
	const setFlush = (flush?: () => Promise<void>) => { flushFiles = flush; };
	const flush = async () => { await Promise.all([flushProjectEdits(dir()), flushFiles?.()]); };
	const flushActive = async (unloading: boolean) => {
		if (unloading && saving) throw new Error('A project save or move is in progress.');
		await flush();
	};
	activeFlush = flushActive;
	onCleanup(() => {
		if (activeFlush === flushActive) activeFlush = null;
	});

	// Memos, not plain reads: a refresh that found nothing new must not look
	// like a change.
	const id = createMemo(() => info().id);
	const dir = createMemo(() => (moving() ? '' : info().dir));
	const name = createMemo(() => info().displayName);
	const draft = createMemo(() => !!info().draft);

	const rename = async (displayName: string): Promise<void> => {
		setInfo(await renameProject(dir(), displayName));
	};

	const refresh = async (): Promise<void> => {
		const next = await refreshProject(dir());
		if (next) setInfo(next);
	};

	const save = async (): Promise<boolean> => {
		if (saving) return false;
		saving = true;
		const saveDraft = async () => {
			const from = info().dir;
			const target = await pickSaveLocation(from, info().displayName);
			if (!target) return false;
			await flush();
			setMoving(true);
			try {
				setInfo(await saveProject(from, target));
			} finally {
				setMoving(false);
			}
			return true;
		};
		try {
			if (!draft()) {
				await flush();
				toast.success('Project saved');
				return true;
			}
			return await saveDraft();
		} finally {
			saving = false;
		}
	};

	const move = async (): Promise<boolean> => {
		if (draft() || saving) return false;
		saving = true;
		const moveFolder = async () => {
			const from = info().dir;
			const target = await pickSaveLocation(from, info().name, 'move');
			if (!target) return false;
			await flush();
			setMoving(true);
			try {
				setInfo(await moveProject(from, target));
			} finally {
				setMoving(false);
			}
			return true;
		};
		try {
			return await moveFolder();
		} finally {
			saving = false;
		}
	};

	/** Explicit Save also drains debounced edits on an autosaved document. */
	const handleShortcut = async (event: KeyboardEvent) => {
		if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
		if (event.key.toLowerCase() !== 's') return;

		event.preventDefault();

		try {
			await save();
		} catch (error: unknown) {
			toast.error('Failed to save project', { description: (error as Error).message });
		}
	};

	onMount(() => window.addEventListener('keydown', handleShortcut));
	onCleanup(() => window.removeEventListener('keydown', handleShortcut));

	return (
		<ProjectContext.Provider value={{ id, dir, draft, name, rename, refresh, save, move, setFlush }}>
			{props.children}
		</ProjectContext.Provider>
	);
}

export function useProject(): ProjectContextValue {
	const project = useContext(ProjectContext);
	if (!project) throw new Error('useProject must be used within a ProjectProvider');
	return project;
}
