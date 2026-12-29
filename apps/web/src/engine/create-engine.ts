/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
	assetSystem,
	AudioEngine,
	ChildOf,
	childrenOf,
	collectWorldReadinessDiagnostics,
	Composition,
	createCompositionPlayer,
	createRuntimeWorld,
	clearVideoTrackCache,
	createTimelineCommandManager,
	createTimelineState,
	extractCompositionDefinition,
	Generating,
	Geometry,
	getActiveEntity,
	isScene,
	isWorldBuffering,
	Mode,
	motionSystem,
	Playback,
	playbackSystem,
	RenderSurface,
	renderSystem,
	clearRenderLayerPool,
	Root,
	Shimmering,
	store,
	syncInteractiveState,
	Time,
	transformSystem,
} from '@orbital/runtime';
import { hudSystem } from './hud';
import { createSignal, type Accessor, type Setter } from 'solid-js';
import { AssetSelection, DrawTool, GradientTool, Hud, Keys, MODIFIER_KEYS, ObjectMaskTool, PathEditor, Pointer, PointerEvents, ProjectConfig, SnapLines } from './traits';
import { inputSystem } from './input/input-system';
import { clearClipFrames, clearClipPeaks, clearMedia, clearPeaks, timelineSystem, TimelineSurface } from './timeline';
import { clearObjectTrackOf, clearObjectTracks } from './object-mask';
import { pasteInto, shortcutSystem } from './input/shortcuts';
import { pastedMedia } from '@/lib/clipboard';
import { watchPixelRatio } from './pixel-ratio';
import { isNativeWindowShortcut } from '@/projects/pending';

import type {
	CommandOrigin,
	CompositionDefinition,
	CompositionPlayer,
	RuntimeWorld,
	TimelineCommandInput,
	TimelineCommandListener,
	TimelineCommandManager,
	TimelineCommandResult,
	TimelineState,
	TimelineTimebase,
	WorldReadinessDiagnostics,
} from '@orbital/runtime';
import type { CanvasPointerEvent, PointerEventType } from '@orbital/runtime';

function isEditable(target: EventTarget | null): boolean {
	return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
		|| (target instanceof HTMLElement && target.isContentEditable);
}

function hasTextSelection(): boolean {
	if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return false;
	const selection = window.getSelection();
	return selection !== null && !selection.isCollapsed && selection.toString().length > 0;
}

const KEYBOARD_CONTROLS = 'button, a[href], summary, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="combobox"], [role="slider"]';

function toTimelineTimebase(fps: number): TimelineTimebase {
	if (!Number.isFinite(fps) || fps <= 0) return { fpsNum: 30, fpsDen: 1 };
	if (Number.isInteger(fps)) return { fpsNum: fps, fpsDen: 1 };
	const scale = 1000;
	return { fpsNum: Math.max(1, Math.round(fps * scale)), fpsDen: scale };
}

/** What a person does to the window that can change what is drawn. */
const ACTIVITY_EVENTS = [
	'pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'wheel', 'keydown', 'keyup',
	'input', 'dragover', 'drop', 'paste', 'resize', 'focus',
] as const;
const ACTIVITY_LISTENER = { capture: true, passive: true };

export interface EngineOptions {
	/**
	 * Inject an existing AudioContext (e.g. shared across projects). When
	 * omitted, the engine creates and owns one; it is closed on dispose().
	 */
	audioContext?: AudioContext;
}

class Engine {
	readonly world: RuntimeWorld;
	public readonly player: CompositionPlayer;
	private _timelineCommands: TimelineCommandManager;
	private readonly timelineListeners = new Set<TimelineCommandListener>();
	public readonly timelineCommands: TimelineCommandManager = {
		getState: () => this._timelineCommands.getState(),
		getRevision: () => this._timelineCommands.getRevision(),
		execute: (command, origin) => this._timelineCommands.execute(command, origin),
		undo: (origin) => this._timelineCommands.undo(origin),
		redo: (origin) => this._timelineCommands.redo(origin),
		canUndo: () => this._timelineCommands.canUndo(),
		canRedo: () => this._timelineCommands.canRedo(),
		getHistory: () => this._timelineCommands.getHistory(),
		subscribe: (listener) => {
			this.timelineListeners.add(listener);
			return () => {
				this.timelineListeners.delete(listener);
			};
		},
	};

	private canvas: HTMLCanvasElement | null = null;
	private rafId: number | null = null;
	private lastTimestamp: number | null = null;
	private resizeObserver = new ResizeObserver(this.resize.bind(this));
	private stopWatchingPixelRatio = (): void => {};

	private readonly audioContext: AudioContext;
	private readonly ownsAudioContext: boolean;

	private unsubscribe: (() => void)[] = [];
	private interactiveDirty = true;
	private lastReadinessKey = '';
	private readinessDiagnostics: WorldReadinessDiagnostics | null = null;
	private readinessDiagnosticsAt = -Infinity;
	private static readonly READINESS_REFRESH_MS = 125;

	/** How long every frame is still drawn after the last sign of activity. */
	private static readonly ACTIVE_MS = 1000;
	/**
	 * Between ticks when nothing is going on. Slowed down rather than stopped:
	 * a change nobody announced (a decoded frame, an agent's edit) then shows a
	 * tenth of a second late instead of never.
	 */
	private static readonly IDLE_TICK_MS = 100;
	/**
	 * Idle ticks reuse the last walk over the scene when nothing is known to have
	 * changed, but never for longer than this: what goes unnoticed shows late.
	 */
	private static readonly IDLE_WALK_MS = 500;
	private lastWalkAt = -Infinity;
	private awake = true;
	private pointerHeld = false;
	/** Whether focus was last moved with Tab, and not by a click since. */
	private tabbed = false;
	private activeUntil = -Infinity;
	private lastTickAt = -Infinity;

	public running: Accessor<boolean>;
	private setRunning: Setter<boolean>;

	/**
	 * Ticks once per frame, after the systems ran. The one signal derived
	 * state is sampled against (see `useDerived`); a plain Solid signal, so
	 * following the tick costs no koota subscription.
	 */
	public frame: Accessor<number>;
	private setFrame: Setter<number>;

	public constructor(projectId: string, options: EngineOptions = {}) {
		this.world = createRuntimeWorld(projectId);
		this.world.add(Pointer, Keys, SnapLines, Hud, ObjectMaskTool, GradientTool, DrawTool, PathEditor, PointerEvents, AssetSelection, ProjectConfig, TimelineSurface);

		this.unsubscribe.push(
			this.world.onAdd(ChildOf('*'), () => (this.interactiveDirty = true)),
			this.world.onRemove(ChildOf('*'), () => (this.interactiveDirty = true)),
			// The timeline keeps a clip's waveform and thumbnails by entity id,
			// and koota hands ids back out: a clip that is gone has to take its
			// pictures with it, or the next clip to be given its id inherits them.
			this.world.onRemove(Geometry, (entity) => {
				clearClipPeaks(entity.id());
				clearClipFrames(entity.id());
				clearObjectTrackOf(entity);
			}),
		);

		[this.running, this.setRunning] = createSignal(false);
		[this.frame, this.setFrame] = createSignal(0);

		this.ownsAudioContext = options.audioContext === undefined;
		this.audioContext = options.audioContext ?? new AudioContext({ latencyHint: 'playback' });
		this.world.set(AudioEngine, { context: this.audioContext });
		this.player = createCompositionPlayer({ world: this.world });
		this._timelineCommands = this.createTimelineManager(this.getComposition());
		// The canvas renderer reads the canonical command state through the
		// surface. Keeping these callbacks here avoids a second marker store and
		// ensures UI drags use the same undo/redo history as DAPI edits.
		const timelineSurface = this.world.get(TimelineSurface);
		if (timelineSurface) {
			timelineSurface.timelineState = () => this._timelineCommands.getState();
			timelineSurface.executeTimelineCommand = (command) => this._timelineCommands.execute(command, 'ui');
		}
	}

	private createTimelineManager(composition: CompositionDefinition | null): TimelineCommandManager {
		const manager = createTimelineCommandManager(
			createTimelineState({
				timebase: composition ? toTimelineTimebase(composition.fps) : { fpsNum: 30, fpsDen: 1 },
				durationInFrames: composition?.durationInFrames ?? 0,
			}),
		);
		manager.subscribe((event) => {
			for (const listener of this.timelineListeners) {
				listener(event);
			}
		});
		return manager;
	}

	private readonly onClick = (event: MouseEvent) => {
		this.addEvent('click', event);
	}

	private readonly onDoubleClick = (event: MouseEvent) => {
		this.addEvent('dblclick', event)
	}

	private readonly onPointerDown = (event: PointerEvent) => {
		this.addEvent('pointerdown', event)
	}

	private readonly onPointerMove = (event: PointerEvent) => {
		this.addEvent('pointermove', event)
	}

	private readonly onPointerUp = (event: PointerEvent) => {
		this.addEvent('pointerup', event)
	}

	/**
	 * Whether the pointer is on the stage, which a shortcut reads to tell a
	 * press that could start a canvas gesture from one that could not.
	 */
	private readonly onPointerEnter = () => {
		this.world.set(Pointer, { over: true });
	}

	private readonly onPointerLeave = () => {
		this.world.set(Pointer, { over: false });
	}

	private readonly onBlur = () => {
		// Key-up never arrives when focus leaves mid-hold (⌘-tab, devtools).
		this.world.get(Keys)!.held.clear();
	}

	/**
	 * The macOS history and zoom chords use this event's modifier snapshot.
	 * Other canvas shortcuts are resolved once a frame.
	 */
	private readonly onKeyDown = (event: KeyboardEvent) => {
		if (isNativeWindowShortcut(event)) return;
		if (isEditable(event.target)) return;
		if (this.isFocusKey(event)) return;

		const key = event.key.toLowerCase();
		// Let the browser/OS copy selected text (e.g. in the agent chat transcript).
		if (key === 'c' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && hasTextSelection()) return;

		const keys = this.world.get(Keys)!;
		const isMod = event.key === 'Meta' || event.key === 'Control';

		keys.held.add(key);
		if (isMod) keys.held.add('mod');
		if (!event.repeat) {
			keys.pressed.add(key);
			if (isMod) keys.pressed.add('mod');
		}

		// ⌘V goes on to the browser
		if (key === 'v' && (event.metaKey || event.ctrlKey)) return;

		event.preventDefault();
	}

	/**
	 * The paste ⌘V makes, with what it carries read while the event lasts.
	 * Pastes into text fields belong to the field, and so do those a
	 * composer took for itself.
	 */
	private readonly onPaste = (event: ClipboardEvent) => {
		if (
			event.defaultPrevented
			|| event.target instanceof HTMLInputElement
			|| event.target instanceof HTMLTextAreaElement
			|| (event.target instanceof HTMLElement && event.target.isContentEditable)
		) return;

		event.preventDefault();
		void pasteInto(this.world, pastedMedia(event));
	}

	private readonly onKeyUp = (event: KeyboardEvent) => {
		const keys = this.world.get(Keys)!;
		const key = event.key.toLowerCase();
		const isMod = event.key === 'Meta' || event.key === 'Control';

		keys.held.delete(key);
		keys.lifted.add(key);

		if (!isMod) return;

		keys.held.delete('mod');
		keys.lifted.add('mod');

		for (const stale of [...keys.held]) {
			// macOS never delivers the key-up of a key released while ⌘ is held
			if (!MODIFIER_KEYS.has(stale)) keys.held.delete(stale);
		}
	};

	private readonly onVisibilityChange = () => {
		if (document.visibilityState === 'hidden') this.stop();
		else this.start();
	};

	/**
	 * Tab moves focus, and Enter and Space press the control it moved to. A
	 * control a click left focused does not count: there, Space still plays.
	 * `:focus-visible` cannot tell the two apart, any key press turns it on.
	 */
	private isFocusKey(event: KeyboardEvent): boolean {
		if (event.metaKey || event.ctrlKey || event.altKey) return false;
		if (event.key === 'Tab') return this.tabbed = true;
		return this.tabbed
			&& (event.key === 'Enter' || event.key === ' ')
			&& event.target instanceof HTMLElement
			&& event.target.matches(KEYBOARD_CONTROLS);
	}

	private readonly onActivity = (event: Event) => {
		this.awake = true;
		if (event.type === 'pointerdown') {
			this.pointerHeld = true;
			this.tabbed = false;
		}
		// Moves carry the buttons too, so a release outside the window is not missed.
		else if (event.type === 'pointerup' || event.type === 'pointercancel') this.pointerHeld = false;
		else if (event.type === 'pointermove') this.pointerHeld = (event as PointerEvent).buttons > 0;
	};

	/** Whether the picture moves on its own. A held pointer scrolls at the edges without moving. */
	private isAnimating(): boolean {
		if (this.pointerHeld) return true;
		const { playing } = store(this.world, Playback);
		if (this.world.query(Playback).some((entity) => playing[entity.id()])) return true;
		return this.world.queryFirst(Shimmering) !== undefined || this.world.queryFirst(Generating) !== undefined;
	}

	private readonly loop = (timestamp: number): void => {
		// Scheduled first: a tick that throws must not end the loop, and input with it.
		this.rafId = requestAnimationFrame(this.loop);

		// Measured on skipped frames as well, so playback never starts with a jump.
		const delta = this.lastTimestamp === null ? 0 : timestamp - this.lastTimestamp;
		this.lastTimestamp = timestamp;

		if (this.awake || this.isAnimating()) {
			this.awake = false;
			this.activeUntil = timestamp + Engine.ACTIVE_MS;
		}
		if (timestamp < this.activeUntil || timestamp - this.lastTickAt >= Engine.IDLE_TICK_MS) {
			this.lastTickAt = timestamp;
			this.tick(timestamp, delta);
		}
	}

	private tick(timestamp: number, delta: number): void {
		this.world.set(Time, { now: timestamp, delta });

		if (this.interactiveDirty) {
			syncInteractiveState(this.world);
			this.interactiveDirty = false;
		}

		const reuse = timestamp >= this.activeUntil && timestamp - this.lastWalkAt < Engine.IDLE_WALK_MS;
		if (!reuse) this.lastWalkAt = timestamp;
		this.runSystems(reuse);
		this.setFrame((count) => count + 1);

		const keys = this.world.get(Keys);
		keys?.pressed.clear();
		keys?.lifted.clear();
	}

	private resize(): void {
		const parent = this.canvas?.parentElement;
		if (!parent || !this.canvas) return;

		const { width, height } = parent.getBoundingClientRect();
		const dpr = window.devicePixelRatio;

		const pixelWidth = Math.round(width * dpr);
		const pixelHeight = Math.round(height * dpr);

		if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
			this.canvas.width = pixelWidth;
			this.canvas.height = pixelHeight;
		}
		this.canvas.style.width = `${width}px`;
		this.canvas.style.height = `${height}px`;

		this.world.set(RenderSurface, { resolution: dpr });

		this.runSystems();
	}

	private addEvent(type: PointerEventType, event: PointerEvent | MouseEvent): void {
		if (!this.canvas) return;
		const rect = this.canvas.getBoundingClientRect();
		const resolution = this.world.get(RenderSurface)?.resolution ?? 1;

		this.world.get(PointerEvents)?.queue.push({
			type,
			clientX: (event.clientX - rect.left) * resolution,
			clientY: (event.clientY - rect.top) * resolution,
			button: event.button,
		} as CanvasPointerEvent);
	};

	private runSystems(reuse = false): void {
		inputSystem(this.world);
		shortcutSystem(this.world);
		assetSystem(this.world);
		playbackSystem(this.world, { reuse });
		motionSystem(this.world);
		transformSystem(this.world, { reuse });
		const diagnostics = this.getFrameReadinessDiagnostics();
		const readinessKey = `${diagnostics.state}:${diagnostics.pendingBarriers.length}:${diagnostics.failedBarriers.length}:${diagnostics.items.length}`;
		if (readinessKey !== this.lastReadinessKey) {
			this.lastReadinessKey = readinessKey;
			this.player.refreshReadiness();
		}
		// Hold the last valid frame instead of rendering a black frame while buffering.
		if (!diagnostics.isBuffering) {
			renderSystem(this.world);
			hudSystem(this.world);
		}
		timelineSystem(this.world);
	}

	public getReadinessDiagnostics(): WorldReadinessDiagnostics {
		const diagnostics = collectWorldReadinessDiagnostics(this.world);
		this.readinessDiagnostics = diagnostics;
		this.readinessDiagnosticsAt = performance.now();
		return diagnostics;
	}

	/**
	 * The complete diagnostic walk allocates arrays and scans source entities.
	 * Keep it off the hot path while retaining an immediate refresh when the
	 * cheap buffering predicate changes.
	 */
	private getFrameReadinessDiagnostics(): WorldReadinessDiagnostics {
		const now = performance.now();
		const buffering = isWorldBuffering(this.world);
		const cached = this.readinessDiagnostics;
		if (
			cached === null
			|| cached.isBuffering !== buffering
			|| now - this.readinessDiagnosticsAt >= Engine.READINESS_REFRESH_MS
		) {
			this.readinessDiagnostics = collectWorldReadinessDiagnostics(this.world);
			this.readinessDiagnosticsAt = now;
		}
		return this.readinessDiagnostics!;
	}

	public setComposition<TProps = unknown>(definition: CompositionDefinition<TProps>): CompositionDefinition<TProps> {
		const next = this.player.setComposition(definition) as CompositionDefinition<TProps>;
		if (this._timelineCommands.getRevision() === 0) {
			this._timelineCommands = this.createTimelineManager(next);
		}
		return next;
	}

	public getTimelineState(): TimelineState {
		return this.timelineCommands.getState();
	}

	public executeTimelineCommand(command: TimelineCommandInput, origin?: CommandOrigin): TimelineCommandResult {
		return this.timelineCommands.execute(command, origin);
	}

	public undoTimeline(origin?: CommandOrigin): TimelineCommandResult {
		return this.timelineCommands.undo(origin);
	}

	public redoTimeline(origin?: CommandOrigin): TimelineCommandResult {
		return this.timelineCommands.redo(origin);
	}

	public getComposition(): CompositionDefinition | null {
		const bound = this.world.get(Composition);
		if (bound) return bound;

		const root = this.world.get(Root);
		const scene = getActiveEntity(this.world)
			?? (root ? childrenOf(this.world, root).find(isScene) ?? null : null);
		if (!scene) return null;

		const extracted = extractCompositionDefinition(this.world, scene);
		return extracted.ok ? extracted.value : null;
	}

	public start(): void {
		if (this.running()) return;
		if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
		this.setRunning(true);
		this.lastTimestamp = null;
		this.awake = true;
		this.rafId = requestAnimationFrame(this.loop);
	}

	public stop(): void {
		this.setRunning(false);
		if (this.rafId !== null) {
			cancelAnimationFrame(this.rafId);
			this.rafId = null;
		}
	}

	public mount(canvas: HTMLCanvasElement): void {
		this.unsubscribeEventListeners();

		this.canvas = canvas;
		this.world.set(RenderSurface, { canvas, ctx: canvas.getContext('2d') });

		canvas.addEventListener('click', this.onClick);
		canvas.addEventListener('dblclick', this.onDoubleClick);
		canvas.addEventListener('pointerdown', this.onPointerDown);
		canvas.addEventListener('pointermove', this.onPointerMove);
		canvas.addEventListener('pointerenter', this.onPointerEnter);
		canvas.addEventListener('pointerleave', this.onPointerLeave);
		window.addEventListener('pointerup', this.onPointerUp);
		window.addEventListener('pointercancel', this.onPointerUp);
		window.addEventListener('keydown', this.onKeyDown);
		window.addEventListener('keyup', this.onKeyUp);
		window.addEventListener('paste', this.onPaste);
		window.addEventListener('blur', this.onBlur);
		for (const type of ACTIVITY_EVENTS) window.addEventListener(type, this.onActivity, ACTIVITY_LISTENER);
		if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
			document.addEventListener('visibilitychange', this.onVisibilityChange);
		}

		this.resizeObserver.observe(canvas.parentElement!);
		this.stopWatchingPixelRatio = watchPixelRatio(this.resize.bind(this));
	}

	public snapshot(): Promise<Blob | null> {
		const canvas = this.canvas;
		if (!canvas?.width || !canvas.height) return Promise.resolve(null);

		const mode = this.world.get(Mode)?.value ?? 'realtime';
		this.world.set(Mode, { value: 'offline-video' });
		renderSystem(this.world);

		const encoded = new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));

		this.world.set(Mode, { value: mode });
		renderSystem(this.world);
		hudSystem(this.world);

		return encoded;
	}

	public dispose(): void {
		this.stop();
		if (this.ownsAudioContext) {
			this.audioContext.close();
		}

		// The timeline's decoded pictures and peaks are of this project's
		// files, and are held outside the world: they go with the engine.
		clearPeaks();
		clearMedia();
		clearVideoTrackCache();
		clearObjectTracks();
		clearRenderLayerPool();

		this.unsubscribeEventListeners();
		this.unsubscribe.forEach(unsubscribe => unsubscribe());
		this.unsubscribe.length = 0;
		this.timelineListeners.clear();
		this.world.get(PointerEvents)?.queue.splice(0);
		this.player.dispose();
		this.world.destroy();
	}

	private unsubscribeEventListeners(): void {
		this.canvas?.removeEventListener('click', this.onClick);
		this.canvas?.removeEventListener('dblclick', this.onDoubleClick);
		this.canvas?.removeEventListener('pointerdown', this.onPointerDown);
		this.canvas?.removeEventListener('pointermove', this.onPointerMove);
		this.canvas?.removeEventListener('pointerenter', this.onPointerEnter);
		this.canvas?.removeEventListener('pointerleave', this.onPointerLeave);
		window.removeEventListener('pointerup', this.onPointerUp);
		window.removeEventListener('pointercancel', this.onPointerUp);
		window.removeEventListener('keydown', this.onKeyDown);
		window.removeEventListener('keyup', this.onKeyUp);
		window.removeEventListener('paste', this.onPaste);
		window.removeEventListener('blur', this.onBlur);
		for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, this.onActivity, ACTIVITY_LISTENER);
		if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
			document.removeEventListener('visibilitychange', this.onVisibilityChange);
		}
		this.resizeObserver.disconnect();
		this.stopWatchingPixelRatio();
	}
}

export function createEngine(projectId: string, options: EngineOptions = {}): Engine {
	return new Engine(projectId, options);
}

export type { Engine };
