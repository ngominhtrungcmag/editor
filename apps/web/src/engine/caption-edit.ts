/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Editing a caption's words. Captions are decoded from a transcript asset, so
// an edit rewrites the words on screen and points the element at a new
// transcript. The original transcript is kept.

import {
	AssetId, CaptionDecoderHandle, Computed, FrameRate, Library,
	findActiveGroup, resolveTranscript, store,
} from '@orbital/runtime';
import { toast } from 'somoto';

import { getDocumentEditor } from './editor';

import type { Transcript, WordGroup } from '@orbital/assets';
import type { Entity, World } from 'koota';

/** The words the caption shows at the playhead, or null between captions. */
export function captionGroupAt(world: World, entity: Entity): WordGroup | null {
	const groups = entity.get(CaptionDecoderHandle)?.groups ?? [];
	const time = (store(world, Computed).localTime[entity.id()] ?? 0) / (world.get(FrameRate)?.value ?? 30);
	return groups[findActiveGroup(groups, time)] ?? null;
}

export const groupText = (group: WordGroup): string => group.map((word) => word.text).join(' ');

/**
 * `transcript` with the words of `group` replaced by `text`, or null when it
 * does not hold them. A preset shows only part of a segment at a time, so the
 * segment's other words stay. Timings survive when the word count does;
 * otherwise the new words share the group's span evenly.
 */
export function replaceGroup(transcript: Transcript, group: WordGroup, text: string): Transcript | null {
	const first = group[0]!;
	const last = group.at(-1)!;
	const texts = text.split(/\s+/).filter(Boolean);
	const step = (last.end - first.start) / texts.length;
	const replacement = texts.map((word, i) => texts.length === group.length
		? { ...group[i]!, text: word }
		: { text: word, start: first.start + i * step, end: first.start + (i + 1) * step });

	let found = false;
	const next = transcript.map((segment) => {
		const at = found ? -1 : segment.words.findIndex((_, i) => group.every((word, j) => {
			const candidate = segment.words[i + j];
			return candidate?.start === word.start && candidate.end === word.end && candidate.text === word.text;
		}));
		if (at < 0) return segment;

		found = true;
		const words = segment.words.toSpliced(at, group.length, ...replacement);
		return { ...segment, text: groupText(words), words };
	});
	return found ? next : null;
}

/** Replaces the words of `group` (see `captionGroupAt`) with `text`. */
export async function commitCaptionText(world: World, entity: Entity, group: WordGroup, text: string): Promise<void> {
	const trimmed = text.trim();
	if (!trimmed || trimmed === groupText(group)) return;

	const library = world.get(Library);
	const asset = library?.get(entity.get(AssetId)?.value ?? '');
	if (!library || !asset) {
		toast.error('Could not find the caption transcript');
		return;
	}

	try {
		const transcript = replaceGroup(await resolveTranscript(asset), group, trimmed);
		if (!transcript) {
			toast.error('Could not update the caption', { description: 'The transcript changed while you were editing.' });
			return;
		}
		const blob = new Blob([JSON.stringify(transcript)], { type: 'application/json' });
		const stored = await library.store(blob, { name: 'Captions edited.json' });
		getDocumentEditor(world).editProperty(entity, 'src', stored.path);
		toast('Caption updated');
	} catch (error) {
		toast.error('Could not update the caption', { description: (error as Error).message });
	}
}
