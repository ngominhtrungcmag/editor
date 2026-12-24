/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createMemo, Index, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { useTag, useTrait } from '@orbital/koota-solid';
import { ClipHeight, Selected } from '@orbital/runtime';
import { DEFAULT_CLIP_HEIGHT, KEYFRAME_TRACK_HEIGHT } from '@/engine/timeline';
import { useLayerContext } from './context';
import { KeyframeLayer } from './keyframe';
import { NodeLayer } from './node';
import { SubItemLayer } from './sub-item';

import type { Component } from 'solid-js';
import type { TimelineNode, TimelineNodeKind } from '@orbital/runtime';

type LayerProps = {
  layer: TimelineNode;
  depth?: number;
  ancestorSelected?: boolean;
}

export type LayerRowProps = {
  layer: TimelineNode;
  depth: number;
  expanded: boolean;
  ancestorSelected: boolean;
}

const LAYER_ROWS: Record<TimelineNodeKind, Component<LayerRowProps>> = {
  'geometry': NodeLayer,
  'sub-item': SubItemLayer,
  'keyframe-track': KeyframeLayer,
};

/**
 * One row and everything expanded under it. A row's own kind decides what it
 * looks like; the nesting is the same whatever that is.
 *
 * A row far from the viewport is an empty box of the same height, which still
 * scrolls and takes drops: a scene can have thousands of them.
 */
export function Layer(props: LayerProps) {
  const depth = () => props.depth ?? 0;
  const ancestorSelected = () => props.ancestorSelected ?? false;
  const entity = () => props.layer.entity;
  const selected = useTag(entity, Selected);
  const clipHeight = useTrait(entity, ClipHeight);
  const height = () => props.layer.kind === 'geometry' ? clipHeight()?.value ?? DEFAULT_CLIP_HEIGHT : KEYFRAME_TRACK_HEIGHT;

  const { inView } = useLayerContext();
  let row: HTMLDivElement | undefined;
  // A row holding the focus stays: its name may be being typed.
  const mounted = createMemo<boolean>((was) =>
    inView().has(entity()) || (was && !!row?.contains(document.activeElement)), false);

  return (
    <>
      <div
        ref={row}
        class="shrink-0"
        style={{ height: `${height()}px` }}
        data-layer-row={!mounted() && props.layer.kind === 'geometry' ? '' : undefined}
      >
        <Show when={mounted()}>
          <Dynamic
            component={LAYER_ROWS[props.layer.kind]}
            layer={props.layer}
            depth={depth()}
            expanded={props.layer.expanded}
            ancestorSelected={ancestorSelected()}
          />
        </Show>
      </div>
      <Index each={props.layer.children}>
        {(child) => (
          <Layer
            layer={child()}
            depth={depth() + 1}
            ancestorSelected={ancestorSelected() || selected()}
          />
        )}
      </Index>
    </>
  )
}
