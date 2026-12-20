/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Show, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { useEngineContext } from './context';

/**
 * Mounts the engine onto a canvas sized to fill its container, and starts
 * the tick loop. Must render under an EngineProvider. Camera gestures are a
 * separate concern: render a CameraController alongside it.
 */
export function EngineCanvas(): JSX.Element {
	const engine = useEngineContext();
	const [playerState, setPlayerState] = createSignal(engine.player.getState());
	let canvasRef!: HTMLCanvasElement;
	let containerRef!: HTMLDivElement;

	onCleanup(engine.player.subscribe(setPlayerState));

	onMount(() => {
		engine.mount(canvasRef);
		engine.start();
	});

	return (
		<div ref={containerRef} class="relative size-full">
			<canvas ref={canvasRef} class="absolute inset-0" />
			<Show when={playerState().buffering}>
				<div
					role="status"
					aria-live="polite"
					data-testid="player-buffering-overlay"
					class="pointer-events-none absolute inset-x-0 top-3 flex justify-center"
				>
					<div class="rounded bg-black/75 px-3 py-1.5 text-xs text-white shadow">
						Buffering{playerState().readiness.pendingBarriers[0] ? `: ${playerState().readiness.pendingBarriers[0]!.label}` : '…'}
					</div>
				</div>
			</Show>
			<Show when={playerState().error}>
				<div
					role="alert"
					data-testid="player-error-overlay"
					class="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center"
				>
					<div class="rounded bg-red-950/90 px-3 py-1.5 text-xs text-red-100 shadow">
						{playerState().error!.message}
					</div>
				</div>
			</Show>
		</div>
	);
}
