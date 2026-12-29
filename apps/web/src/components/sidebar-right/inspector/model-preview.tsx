/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { openModelView, type ModelAsset } from "@orbital/assets";
import { getAssetFile } from "@orbital/runtime";

export function ModelPreview(props: { asset: ModelAsset }) {
  let canvas!: HTMLCanvasElement;
  let view: Awaited<ReturnType<typeof openModelView>> | undefined;
  const [message, setMessage] = createSignal("Loading model…");
  let disposed = false;

  onMount(async () => {
    try {
      const file = await getAssetFile(props.asset);
      if (disposed) return;
      view = await openModelView(file, canvas);
      if (disposed) view.dispose();
      else setMessage("");
    } catch (error) {
      if (!disposed) setMessage(error instanceof Error ? error.message : "Model preview unavailable");
    }
  });
  onCleanup(() => {
    disposed = true;
    view?.dispose();
  });

  return (
    <>
      <canvas
        ref={canvas}
        width={640}
        height={640}
        class="size-full touch-none cursor-grab active:cursor-grabbing"
        title="Drag to rotate preview · Double-click to reset"
        onPointerDown={event => canvas.setPointerCapture(event.pointerId)}
        onPointerMove={event => {
          if (canvas.hasPointerCapture(event.pointerId)) view?.orbit(event.movementX, event.movementY);
        }}
        onDblClick={() => view?.reset()}
      />
      <Show when={message()}>
        <div class="absolute inset-0 flex items-center justify-center p-2 text-center text-xs">{message()}</div>
      </Show>
    </>
  );
}
