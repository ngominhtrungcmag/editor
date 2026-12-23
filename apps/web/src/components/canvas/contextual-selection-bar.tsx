/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Show, createMemo } from "solid-js";
import { useWorld } from "@orbital/koota-solid";

import { useSelection } from "@/engine/hooks";
import { zoomToSelection } from "@/engine/camera";
import { useProject } from "@/context/project";
import { usePromptInput } from "@/context/prompt-input";
import { askAgent, describeLayer, layerLabel } from "@/agent-chat/ask-agent";
import { currentModel } from "@/agent-chat/store";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";

import { ActionBar } from "./action-bar";

/** Small, selection-aware actions that stay close to the canvas work area. */
export function ContextualSelectionBar() {
  const world = useWorld();
  const project = useProject();
  const { promptInputOpen } = usePromptInput();
  const { nodes } = useSelection();

  const label = createMemo(() => {
    const selected = nodes();
    if (selected.length !== 1) return `${selected.length} layers selected`;
    return layerLabel(world, selected[0]!);
  });
  const agentReady = createMemo(() => currentModel() !== null);

  return (
    <Show when={nodes().length > 0 && !promptInputOpen()}>
      <ActionBar class="bottom-16">
        <span class="max-w-36 truncate px-2 text-xs text-muted-foreground" title={label()}>{label()}</span>
        <Button variant="ghost" size="small" onClick={() => zoomToSelection(world)}>
          <Icon name="scene-frame-small" class="mr-1 size-3" />
          Focus
        </Button>
        <Button variant="secondary" size="small" disabled={!agentReady()} onClick={() => askAgent(project.id(), nodes().map((node) => describeLayer(world, node)))}>
          <Icon name="ai.edit-with-prompt" class="mr-1 size-3" />
          {agentReady() ? "Ask agent" : "Agent unavailable"}
        </Button>
      </ActionBar>
    </Show>
  );
}
