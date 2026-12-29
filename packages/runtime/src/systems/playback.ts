/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Playback system (was systems/playback.ts): advances root playheads, derives
// per-entity local time + visibility, forwards decoders/hosts, keeps the
// audio bus tree in sync, and steps live mounts. In offline modes the encoder
// sets the playhead explicitly and awaits FramePromises.

import { Or } from 'koota';

import { store } from '../world/store';
import { childrenOf } from '../world/children';
import { getRevision } from '../world/revision';
import { PaintType } from '../constants';
import {
	Hidden, Culled, Dragging, AssetId, Mask,
	Geometry, Group, AdjustmentLayer, Paint, Audio, Caption, Muted, Soloed,
	Sequential, Transition, Playback, Workarea,
	AudioPlayback, Computed,
	AudioDecoderHandle, AudioBusHandle, Host,
	Mode, Silent, FrameRate, Time, AudioEngine, FramePromises, Tickers,
	Root,
} from '../traits';
import { getMaskContainers, getParentNode } from '../queries/hierarchy';
import { isNodeEntity } from '../queries/predicates';
import { getIntrinsicPaint, getSourceWindow } from '../utils/time';
import { frameIndexToSeconds, secondsToFrameIndex } from '../clock';
import { clamp } from '../math/common';
import { getTransitionWindow } from '../utils/transition';
import {
	resolveAudioDecoder, resolveCaptionDecoder, resolveImageDecoder,
	resolveShaderHost, resolveVideoDecoder, constrainPreviewSize,
} from '../media';
import { whenHtmlReady } from '../media/html';
import { AudioBus } from '../media/audio-bus';

import type { Entity, World } from 'koota';

const WARMUP_FRAMES = 15;
const AUDIO_LOOKAHEAD_SECONDS = 0.5;

/** The last error each ticker threw, so one that fails every frame is logged once. */
const tickErrors = new WeakMap<() => void, string>();

function framePromises(world: World) {
	return world.get(FramePromises)?.list ?? null;
}

function advancePlayhead(world: World, entity: Entity): void {
	// In offline mode the encoder sets the playhead explicitly per frame, so
	// skip the delta-based advance — running it would either double-step or
	// drift depending on how the caller set `Time.delta`.
	if (world.get(Mode)?.value !== 'realtime') return;

	const playback = store(world, Playback);
	const computed = store(world, Computed);
	const eid = entity.id();
	const fps = world.get(FrameRate)?.value ?? 30;
	const speed = playback.speed[eid] || 1;
	let looped = false;

	// Only advance the playhead while playing. The audio play/stop bookkeeping
	// below must still run when stopped, otherwise a manual stop (playing
	// flipped off externally) is never observed — `wasPlaying` stays stuck and
	// the next play isn't re-anchored, so scheduled buffers land in the past
	// and play silently.
	if (playback.playing[eid] === true) {
		const dt = (world.get(Time)?.delta ?? 0) / 1000;
		const previousTime = computed.localTimeInSeconds[eid]!;
		let time = previousTime + dt * speed;

		const hasWorkarea = entity.has(Workarea);
		const workarea = store(world, Workarea);
		const duration = computed.duration[eid]!;
		const durationSeconds = frameIndexToSeconds(duration, fps);

		const maxSeconds = hasWorkarea
			? frameIndexToSeconds(workarea.end[eid] ?? duration, fps)
			: durationSeconds;

		const minSeconds = hasWorkarea
			? frameIndexToSeconds(workarea.start[eid] ?? 0, fps)
			: 0;

		if (time >= maxSeconds) {
			if (playback.loop[eid] === true) {
				time = minSeconds;
				looped = true;
			} else {
				playback.playing[eid] = false;
			}
		} else if (time <= minSeconds) {
			if (playback.loop[eid] === true) {
				time = maxSeconds;
				looped = true;
			} else {
				playback.playing[eid] = false;
				time = minSeconds;
			}
		}

		computed.localTimeInSeconds[eid] = clamp(time, minSeconds, maxSeconds);
		computed.localTime[eid] = secondsToFrameIndex(computed.localTimeInSeconds[eid]!, fps);
	}

	// Handle audio play/stop transitions
	if (!entity.has(AudioPlayback)) entity.add(AudioPlayback);
	const audioPlayback = store(world, AudioPlayback);
	const ctx = world.get(AudioEngine)?.context;
	const playing = playback.playing[eid] ?? false;
	const wasPlaying = audioPlayback.wasPlaying[eid] ?? false;
	const timelineTime = computed.localTimeInSeconds[eid]!;
	const audioTime = ctx?.currentTime ?? 0;
	const drift = (audioTime - (audioPlayback.contextOffsetInSeconds[eid] ?? 0))
		- (timelineTime - (audioPlayback.timelineOffsetInSeconds[eid] ?? 0));
	// Re-anchor before the drift uses up the decoder's scheduling window.
	const drifted = ctx?.state === 'running' && playing && wasPlaying && speed === 1
		&& Math.abs(drift) >= AUDIO_LOOKAHEAD_SECONDS / 2;

	// Shuttling (J/L at anything but 1x) plays silent
	if ((playing && !wasPlaying) || looped || drifted || (playing && speed !== 1)) {
		audioPlayback.contextOffsetInSeconds[eid] = audioTime;
		audioPlayback.timelineOffsetInSeconds[eid] = timelineTime;
	}

	if ((!playing && wasPlaying) || looped || drifted) {
		resetDecoders(world, entity);
	}

	audioPlayback.wasPlaying[eid] = playing;
}

function forwardVideoDecoder(world: World, scene: Entity, entity: Entity, fill: Entity): void {
	const computed = store(world, Computed);
	const eid = entity.id();
	const fps = world.get(FrameRate)?.value ?? 30;

	const globalFrame = computed.localTime[scene.id()]!;
	const localFrame = computed.localTime[eid]!;
	const start = computed.start[eid]!;
	const end = computed.end[eid]!;
	const hasCache = world.get(Mode)?.value === 'realtime';
	const warmupDecoder = globalFrame >= start - WARMUP_FRAMES && globalFrame < end + WARMUP_FRAMES && hasCache;
	if (computed.visibility[eid] !== 1 && !warmupDecoder) return;

	const source = getSourceWindow(entity);

	const decoder = resolveVideoDecoder(world, fill);
	if (!decoder) return;

	const seekFrame = clamp(localFrame, source.in, source.out);
	const seekPromise = decoder.seekTo(seekFrame, fps);
	framePromises(world)?.push(seekPromise ?? null);
}

function forwardCaptionDecoder(world: World, _scene: Entity, entity: Entity): void {
	const localFrame = store(world, Computed).localTime[entity.id()]!;
	const fps = world.get(FrameRate)?.value ?? 30;

	const decoder = resolveCaptionDecoder(world, entity);
	decoder?.seekTo(world, entity, localFrame / fps);
}

/**
 * Forward the audio decoder for a child entity. `audioSource` optionally
 * points at the sub-entity carrying the audio (a video fill), while the
 * timing still comes from the clip entity itself.
 */
function forwardAudioDecoder(world: World, scene: Entity, entity: Entity, audioSource?: Entity): void {
	if (world.has(Silent) || entity.has(Muted)) return;

	const computed = store(world, Computed);
	const eid = entity.id();
	// Realtime preview only needs audio for clips at or near the playhead.
	// Avoid creating an AudioBufferSink and retaining its demuxer for every
	// off-screen audio node in a large scene, but warm up ahead of the clip so
	// a short sound effect is decoded before it starts. Offline render still
	// initializes every node because its clock may visit the whole workarea.
	const globalFrame = computed.localTime[scene.id()]!;
	const warm = globalFrame >= computed.start[eid]! - WARMUP_FRAMES && globalFrame < computed.end[eid]! + WARMUP_FRAMES;
	if (world.get(Mode)?.value === 'realtime' && computed.visibility[eid] !== 1 && !warm) {
		// Stop and drop the finished iterator, or a replay reuses it and stays silent.
		(audioSource ?? entity).get(AudioDecoderHandle)?.reset();
		return;
	}

	const resolvedDecoder = resolveAudioDecoder(world, audioSource ?? entity);
	if (!resolvedDecoder) return;

	const { decoder, initPromise } = resolvedDecoder;

	const audioPlayback = store(world, AudioPlayback);
	const playback = store(world, Playback);
	const sid = scene.id();
	const fps = world.get(FrameRate)?.value ?? 30;

	const currentTime = computed.localTime[sid]!;
	const localFrame = computed.localTime[eid]!;
	const source = getSourceWindow(entity);

	const playbackRate = computed.playbackRate[eid] || 1;
	const origin = computed.origin[eid]!;

	const audioOffset = audioPlayback.contextOffsetInSeconds[sid] ?? 0;
	const playbackOffset = audioPlayback.timelineOffsetInSeconds[sid] ?? 0;
	// In offline rendering the encoder pins contextOffset to 0 and playbackOffset
	// to the workarea start, so this term shifts scheduled audio back into the
	// encoded window (and resolves to 0 when there is no workarea).
	const audioDelay = audioOffset - playbackOffset;
	const bus = resolveAudioBus(world, entity);

	const playing = computed.visibility[eid] === 1 && playback.playing[sid] === true && (playback.speed[sid] || 1) === 1;
	const play = () => decoder.playTo(bus, {
		relativeFrom: localFrame / fps,
		relativeTo: localFrame / fps + AUDIO_LOOKAHEAD_SECONDS * playbackRate,
		trimStart: source.in / fps,
		trimEnd: source.out / fps,
		playbackRate,
		currentTime: currentTime / fps,
		relativeDelay: (origin / fps) + audioDelay,
	});

	if (!decoder.ready) {
		// The offline clock advances as soon as these promises settle.
		framePromises(world)?.push(playing && world.get(Mode)?.value === 'offline-audio' && initPromise
			? initPromise.then(play)
			: initPromise);
	} else if (playing) {
		const playPromise = play();
		framePromises(world)?.push(playPromise);
	} else if (world.get(Mode)?.value !== 'realtime') {
		// Offline rendering: the OfflineAudioContext runs behind the frame loop (the
		// encoder lets it lag by up to a second of samples). Stopping the nodes here would
		// cut the part of the clip the audio thread has not rendered yet, so every clip
		// that ends before the scene does would lose its tail in the export. The scheduled
		// buffers already end at the clip's out point, so let them finish.
		decoder.release();
	} else {
		decoder.reset();
	}
}

function forwardHtmlHost(world: World, scene: Entity, entity: Entity, fill: Entity): void {
	const computed = store(world, Computed);
	const root = fill.get(Host)?.element;
	if (world.get(Mode)?.value === 'realtime'
		|| computed.visibility[entity.id()] !== 1
		|| !(root instanceof HTMLElement)) return;
	framePromises(world)?.push(whenHtmlReady(root, computed.localTimeInSeconds[scene.id()] ?? 0));
}

function forwardImageDecoder(world: World, _scene: Entity, entity: Entity, fill: Entity): void {
	const computed = store(world, Computed);
	const width = computed.width[entity.id()];
	const height = computed.height[entity.id()];
	const size = world.get(Mode)?.value === 'realtime'
		? constrainPreviewSize(width, height)
		: { width, height };
	const resolvedDecoder = resolveImageDecoder(world, fill, size.width, size.height);
	if (!resolvedDecoder) return;

	const { decoder, initPromise } = resolvedDecoder;

	if (!decoder.ready) {
		framePromises(world)?.push(initPromise);
	}
}

/**
 * Seeks the frame sequences of the masks cutting the entity or its effects: a
 * mask's frame `i` belongs to source frame `offset + i` of the clip, so the
 * seek is the clip's own source frame less the offset, at the rate the
 * sequence was written at (the composition's, authored as its frameRate).
 */
function forwardMaskDecoders(world: World, scene: Entity, entity: Entity): void {
	const containers = getMaskContainers(world, entity);
	if (!containers.length) return;

	const computed = store(world, Computed);
	const maskStore = store(world, Mask);
	const eid = entity.id();
	const fps = world.get(FrameRate)?.value ?? 30;

	const globalFrame = computed.localTime[scene.id()]!;
	const localFrame = computed.localTime[eid]!;
	const start = computed.start[eid]!;
	const end = computed.end[eid]!;
	const hasCache = world.get(Mode)?.value === 'realtime';
	const warmupDecoder = globalFrame >= start - WARMUP_FRAMES && globalFrame < end + WARMUP_FRAMES && hasCache;
	if (computed.visibility[eid] !== 1 && !warmupDecoder) return;

	const source = getSourceWindow(entity);
	const sourceFrame = clamp(localFrame, source.in, source.out);

	for (const mask of containers) {
		if (!mask.has(Mask) || mask.has(Hidden) || !mask.has(AssetId)) continue;
		if (getParentNode(mask)?.has(Hidden)) continue;

		const decoder = resolveVideoDecoder(world, mask);
		if (!decoder) continue;
		const frame = Math.max(0, sourceFrame - (maskStore.offset[mask.id()] ?? 0));
		// Seek first: the editor keeps no promise list, and an optional call
		// skips its arguments along with itself.
		const seek = decoder.seekTo(frame, fps);
		framePromises(world)?.push(seek ?? null);
	}
}

/** Forwards what `entity` itself plays. False when it holds no media at all. */
function forwardOwnDecoders(world: World, scene: Entity, entity: Entity): boolean {
	const paintStore = store(world, Paint);

	const hidden = entity.has(Hidden) || entity.has(Culled);
	const visualsEnabled = !hidden && world.get(Mode)?.value !== 'offline-audio';

	let intrinsicVideo = false;
	let media = false;
	let paintAudioSource: Entity | undefined;

	if (!hidden) {
		const intrinsic = getIntrinsicPaint(entity);
		media = isMedia(intrinsic) || getMaskContainers(world, entity).length > 0;
		if (intrinsic === PaintType.VIDEO) {
			if (visualsEnabled) {
				forwardVideoDecoder(world, scene, entity, entity);
			}
			intrinsicVideo = true;
		} else if (intrinsic === PaintType.IMAGE && visualsEnabled) {
			forwardImageDecoder(world, scene, entity, entity);
		} else if (intrinsic === PaintType.HTML && visualsEnabled) {
			forwardHtmlHost(world, scene, entity, entity);
		}

		for (const fill of childrenOf(world, entity).filter(c => c.has(Paint) && !c.has(Geometry) && !c.has(Hidden))) {
			const paint = paintStore.value[fill.id()];
			media ||= isMedia(paint);

			if (paint === PaintType.VIDEO) {
				if (visualsEnabled) {
					forwardVideoDecoder(world, scene, entity, fill);
				}
				paintAudioSource = fill;
			}

			if (paint === PaintType.IMAGE && visualsEnabled) {
				forwardImageDecoder(world, scene, entity, fill);
			}

			if (paint === PaintType.HTML && visualsEnabled) {
				forwardHtmlHost(world, scene, entity, fill);
			}

			if (paint === PaintType.SHADER && visualsEnabled) {
				const ready = resolveShaderHost(world, fill)?.whenReady();
				if (ready) framePromises(world)?.push(ready);
			}
		}

		if (visualsEnabled) {
			forwardMaskDecoders(world, scene, entity);
		}
	}

	if (entity.has(Caption) && visualsEnabled) {
		forwardCaptionDecoder(world, scene, entity);
	}

	if (intrinsicVideo || entity.has(Audio) || paintAudioSource) {
		forwardAudioDecoder(world, scene, entity, paintAudioSource);
	}

	return media || entity.has(Audio) || entity.has(Caption);
}

function isMedia(paint: PaintType | null | undefined): boolean {
	return paint === PaintType.VIDEO || paint === PaintType.IMAGE || paint === PaintType.HTML || paint === PaintType.SHADER;
}

/**
 * Forward decoders for a child entity and its node descendants, noting in
 * `playing` the ones that hold media.
 */
function forwardDecoders(world: World, scene: Entity, entity: Entity, playing: [scene: Entity, entity: Entity][]): void {
	if (forwardOwnDecoders(world, scene, entity)) playing.push([scene, entity]);

	for (const child of childrenOf(world, entity).filter(c => isNodeEntity(c) && !c.has(Hidden))) {
		forwardDecoders(world, scene, child, playing);
	}

	for (const container of getMaskContainers(world, entity)) {
		if (container.has(Hidden)) continue;
		for (const child of childrenOf(world, container).filter(c => isNodeEntity(c) && !c.has(Hidden))) {
			forwardDecoders(world, scene, child, playing);
		}
	}
}

function updateVisibility(world: World, scene: Entity, entity: Entity): void {
	const computed = store(world, Computed);
	const eid = entity.id();

	// Root or dragging entity is always visible
	if (entity === scene || entity.has(Dragging)) {
		computed.visibility[eid] = 1;
	} else {
		const globalFrame = computed.localTime[scene.id()]!;
		const origin = computed.origin[eid] ?? 0;
		const playbackRate = computed.playbackRate[eid] || 1;

		const start = computed.start[eid]!;
		const end = computed.end[eid]!;

		computed.localTime[eid] = Math.round((globalFrame - origin) * playbackRate);
		computed.visibility[eid] = globalFrame >= start && globalFrame < end ? 1 : 0;
	}

	for (const child of childrenOf(world, entity).filter(isNodeEntity)) {
		updateVisibility(world, scene, child);
	}

	// A `<clipPath>` or `<mask>` runs on the clock of the node it cuts.
	for (const container of getMaskContainers(world, entity)) {
		const cid = container.id();
		computed.localTime[cid] = computed.localTime[eid]!;
		computed.visibility[cid] = computed.visibility[eid]!;
		for (const child of childrenOf(world, container).filter(isNodeEntity)) {
			updateVisibility(world, scene, child);
		}
	}
}

function resetDecoders(world: World, entity: Entity): void {
	if (entity.has(AudioDecoderHandle)) {
		entity.get(AudioDecoderHandle)?.reset();
	}

	for (const child of childrenOf(world, entity)) {
		resetDecoders(world, child);
	}
}


function collectAncestors(entity: Entity): Entity[] {
	const path: Entity[] = [];

	let current: Entity | null = entity;
	while (current) {
		path.push(current);
		current = getParentNode(current);
	}

	return path.toReversed();
}

/**
 * The entity's audio bus, building (and wiring) the ancestor bus chain on
 * first use. Null when the world has no audio context.
 */
export function resolveAudioBus(world: World, entity: Entity): AudioBus | null {
	const existing = entity.has(AudioBusHandle) ? entity.get(AudioBusHandle) : null;
	if (existing) return existing;

	const context = world.get(AudioEngine)?.context;
	if (!context) return null;

	const ancestors = collectAncestors(entity);

	// Walk root -> leaf, connecting each bus's gain into its parent's input
	// (root connects into the context destination). Reuse buses that already
	// exist; only newly created ones need wiring.
	let currentInput: AudioNode = context.destination;

	for (const ancestor of ancestors) {
		let bus = ancestor.has(AudioBusHandle) ? ancestor.get(AudioBusHandle) : null;

		if (!bus) {
			bus = new AudioBus(world, ancestor);
			ancestor.add(AudioBusHandle);
			ancestor.set(AudioBusHandle, bus);
			bus.connect(currentInput);
		}

		currentInput = bus.input;
	}

	return entity.get(AudioBusHandle) ?? null;
}

function getGlobalFrame(world: World, entity: Entity): number {
	const computed = store(world, Computed);

	let current: Entity | null = entity;
	while (current) {
		if (current.has(Playback)) {
			return computed.localTime[current.id()]!;
		}
		current = getParentNode(current);
	}

	return 0;
}

/** What the last walk was made of, and the nodes with media it came across. */
const walks = new WeakMap<World, { key: string; playing: [scene: Entity, entity: Entity][] }>();

/**
 * `reuse` keeps the visibility of the last walk while neither the playheads
 * nor the nodes have changed since, and forwards only the nodes with media.
 */
export function playbackSystem(world: World, { reuse = false } = {}): void {
	const computed = store(world, Computed);

	// handle root playback
	for (const entity of world.query(Playback)) {
		advancePlayhead(world, entity);
	}

	const roots = childrenOf(world, world.get(Root)!).filter(isNodeEntity);
	const key = [getRevision(world), world.get(FrameRate)?.value, ...roots.map(root => computed.localTime[root.id()])].join();
	const last = walks.get(world);
	if (reuse && last?.key === key) {
		for (const [scene, entity] of last.playing) forwardOwnDecoders(world, scene, entity);
	} else {
		const playing: [scene: Entity, entity: Entity][] = [];
		for (const entity of roots) {
			updateVisibility(world, entity, entity);
			forwardDecoders(world, entity, entity, playing);
		}
		walks.set(world, { key, playing });
	}

	// handle transition visibility
	for (const clip of world.query(Or(Geometry, Group, AdjustmentLayer), Transition)) {
		const parent = getParentNode(clip);

		if (parent == null || !parent.has(Sequential)) {
			console.info('Removing transition due to non-sequential parent', clip);
			// System-driven cleanup of orphaned state — not a user edit.
			clip.remove(Transition);
			continue;
		}

		const children = childrenOf(world, parent).filter(isNodeEntity);
		const partner = children.find(sibling => computed.start[sibling.id()] === computed.end[clip.id()]);
		if (!partner) continue;
		const window = getTransitionWindow(world, clip, partner);
		const globalFrame = getGlobalFrame(world, clip);
		if (globalFrame >= window.start && globalFrame < window.end) {
			computed.visibility[clip.id()] = 1;
			computed.visibility[partner.id()] = 1;
		}
	}

	// Sync audio buses
	let soloed: Set<Entity> | null = null;
	for (const entity of world.query(AudioBusHandle)) {
		entity.get(AudioBusHandle)?.sync();
		if (!entity.has(Soloed)) continue;

		if (soloed === null) {
			soloed = new Set();
		}

		for (const ancestor of collectAncestors(entity)) {
			soloed.add(ancestor);
		}
	}

	if (soloed) {
		for (const entity of world.query(AudioBusHandle)) {
			// Soloing a group or a scene keeps what is inside it audible.
			if (!soloed.has(entity) && !collectAncestors(entity).some(a => a.has(Soloed))) {
				entity.get(AudioBusHandle)?.mute();
			}
		}
	}

	for (const tick of world.get(Tickers) ?? []) {
		try {
			tick();
		} catch (error) {
			// A project's own drawing code may throw. The editor has to stay usable
			// on that frame, but an export must fail instead of encoding it.
			if (world.get(Mode)?.value !== 'realtime') throw error;
			if (tickErrors.get(tick) !== String(error)) console.error('[project]', error);
			tickErrors.set(tick, String(error));
		}
	}
}
