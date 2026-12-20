/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ControlScrollArea } from "@/components/ui/control-scrollarea";
import { Show, createMemo } from "solid-js";
import {
  ToolType,
  getParentNode,
  isAdjustmentLayer,
  isAudio,
  isCaption,
  isGroup,
  isClipShape,
  isPath,
  isScene,
  isSequence,
  isShape,
  isText,
  Name,
} from "@orbital/runtime";
import { useAssetSelection, useSelection, useTool } from "@/engine/hooks";
import { InspectorHeader } from "./inspector-header";
import { BackgroundSettings } from "./background";
import { VariablesSettings } from "./variables";
import { SceneTemplatePanel } from "./scene-template";
import { AssetInfoPanel } from "./asset-info";
import { TimeSettings } from "./time";
import { AppearanceSettings } from "./appearance";
import { PathSettings } from "./path";
import { Alignment } from "./alignment";
import { ExportPanel } from "./export";
import { LayoutPanel } from "./layout";
import { TransformSettings } from "./transform";
import { CaptionSettings } from "./caption-settings";
import { TextPanel } from "./text";
import { FillsSettings } from "./fills";
import { StrokesSettings } from "./strokes";
import { ShadowsSettings } from "./shadows";
import { EffectsSettings } from "./effects";
import { AnimationsSettings } from "./animations";
import { TransitionSettings } from "./transition";
import { MasksSettings } from "./masks";
import { ClipPathsSettings } from "./clip-paths";
import { AudioSettings } from "./audio";
import { InterpolationSettings } from "./interpolation";

import type { Entity } from "koota";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useProject } from "@/context/project";
import { currentModel, draft, draftKey, setActiveChat, setDraftText, setSidebarTab } from "@/agent-chat/store";

export type SelectionTarget =
  | "scene-tool"
  | "keyframe"
  | "asset"
  | "scene"
  | "clip-path"
  | "sequence"
  | "caption"
  | "audio"
  | "adjustment"
  | "text"
  | "shape"
  | "group"
  | "stage";

function classifyNode(entity: Entity): SelectionTarget {
  if (isScene(entity)) return "scene";
  if (isClipShape(entity)) return "clip-path";
  if (isSequence(entity)) return "sequence";
  if (isCaption(entity)) return "caption";
  if (isAudio(entity)) return "audio";
  if (isAdjustmentLayer(entity)) return "adjustment";
  if (isText(entity)) return "text";
  if (isShape(entity)) return "shape";
  if (isGroup(entity)) return "group";
  return "stage";
}

export function Inspector() {
  const project = useProject();
  const tool = useTool();
  const { nodes, keyframes, first } = useSelection();
  const { asset } = useAssetSelection();

  // For ExportPanel (root scenes only) and TransitionSettings (sequence items).
  const parent = createMemo(() => getParentNode(first()));
  const isNested = createMemo(() => parent() !== null);
  const isSequenceChild = createMemo(() => {
    const entity = parent();
    return entity !== null && isSequence(entity);
  });

  const selectionTarget = createMemo<SelectionTarget>(() => {
    if (tool() === ToolType.SCENE) return "scene-tool";
    if (keyframes().length > 0) return "keyframe";
    if (asset()) return "asset";
    const entity = first();
    if (nodes().length === 1 && entity) return classifyNode(entity);
    return "stage";
  });

  // Remounts the panels when the selection changes
  const selectionHash = createMemo(() => {
    return [...nodes(), ...keyframes(), asset()?.id ?? ""].join(",") + selectionTarget();
  });

  const selectionLabel = createMemo(() => {
    const selected = first();
    if (selected) return selected.get(Name)?.value || "Selected item";
    if (asset()) return asset()!.path.split(/[\\/]/).pop() || "Selected asset";
    if (keyframes().length > 0) return "Keyframe";
    if (tool() === ToolType.SCENE) return "Scene";
    return "Canvas";
  });

  const selectionCount = createMemo(() => nodes().length + keyframes().length + (asset() ? 1 : 0));
  const hasContext = createMemo(() => selectionCount() > 0 || tool() === ToolType.SCENE);
  const agentReady = createMemo(() => currentModel() !== null);

  const askAgent = () => {
    const projectId = project.id();
    const key = draftKey(projectId, null);
    const request = `Edit the selected ${selectionLabel()} in the current project. Keep the existing composition and make the smallest targeted change.`;
    const current = draft(key).text.trim();
    setDraftText(key, current ? `${current}\n\n${request}` : request);
    setActiveChat(projectId, null);
    setSidebarTab("chat");
  };

  const includesTarget = (...targets: SelectionTarget[]) => {
    return targets.includes(selectionTarget());
  };

  return (
    <div class="h-full min-h-0 flex flex-col" data-right-sidebar>
      <InspectorHeader />
      <Show when={hasContext()}>
        <div class="mx-3 mb-2 rounded-md border border-border bg-secondary/50 p-2.5" data-contextual-inspector>
          <div class="flex items-center gap-2">
            <div class="min-w-0 flex-1">
              <div class="text-xxs uppercase tracking-wide text-muted-foreground">Selected</div>
              <div class="truncate text-xs text-foreground" title={selectionLabel()}>{selectionLabel()}</div>
            </div>
            <Show when={selectionCount() > 1}>
              <span class="rounded bg-muted px-1.5 py-0.5 text-xxs text-muted-foreground">{selectionCount()} items</span>
            </Show>
          </div>
          <div class="mt-2 flex items-center gap-1.5">
            <span class="flex min-w-0 flex-1 items-center gap-1 text-xxs text-muted-foreground">
              <span class="size-1.5 rounded-full" classList={{ "bg-emerald-400": agentReady(), "bg-muted-foreground": !agentReady() }} aria-hidden="true" />
              {agentReady() ? "Agent ready" : "Agent unavailable"}
            </span>
            <Button size="small" variant="secondary" disabled={!agentReady()} onClick={askAgent}>
              <Icon name="ai.edit-with-prompt" class="mr-1 size-3" />
              Edit with agent
            </Button>
          </div>
        </div>
      </Show>
      <Show when={selectionHash()} keyed>
        <ControlScrollArea class="flex-1 min-h-0" scrollKey={selectionHash()}>
          <Show when={includesTarget("scene-tool")}>
            <SceneTemplatePanel />
          </Show>

          <Show when={nodes().length > 1}>
            <Alignment />
          </Show>

          <Show when={includesTarget("scene") && !isNested()}>
            <ExportPanel selection={nodes()} />
          </Show>

          <Show when={includesTarget("stage")}>
            <BackgroundSettings />
          </Show>

          <Show when={includesTarget("stage")}>
            <VariablesSettings />
          </Show>

          <Show when={includesTarget("shape", "text", "audio", "scene", "caption", "group", "clip-path", "adjustment")}>
            <TimeSettings selection={nodes()} />
          </Show>

          <Show when={includesTarget("shape", "text", "audio", "scene", "caption", "group", "clip-path", "adjustment")}>
            <TransformSettings selection={nodes()} />
          </Show>

          <Show when={includesTarget("shape", "text", "audio", "scene", "clip-path")}>
            <LayoutPanel selection={nodes()} />
          </Show>

          <Show when={includesTarget("shape", "text", "scene", "caption", "group", "audio", "clip-path")}>
            <AppearanceSettings selection={nodes()} />
          </Show>

          <Show when={includesTarget("caption")}>
            <CaptionSettings selection={nodes()} />
          </Show>

          <Show when={includesTarget("text", "caption")}>
            <TextPanel selection={nodes()} />
          </Show>

          <Show when={nodes().length === 1 && isPath(nodes()[0]!)}>
            <PathSettings selection={nodes()} />
          </Show>

          <Show when={includesTarget("shape", "text", "scene")}>
            <FillsSettings selection={nodes()} />
          </Show>

          <Show when={includesTarget("shape", "text", "scene", "caption")}>
            <StrokesSettings selection={nodes()} />
          </Show>

          <Show when={includesTarget("shape", "text", "scene")}>
            <ShadowsSettings selection={nodes()} />
          </Show>

          <Show when={includesTarget("shape", "text", "scene", "caption")}>
            <EffectsSettings selection={nodes()} />
          </Show>

          <Show when={includesTarget("shape", "text", "caption", "group", "clip-path")}>
            <AnimationsSettings selection={nodes()} />
          </Show>

          <Show when={includesTarget("shape") && isSequenceChild()}>
            <TransitionSettings selection={nodes()} />
          </Show>

          <Show when={includesTarget("shape", "text", "caption", "group")}>
            <MasksSettings selection={nodes()} />
            <ClipPathsSettings selection={nodes()} />
          </Show>

          <Show when={includesTarget("shape", "audio", "group")}>
            <AudioSettings selection={nodes()} />
          </Show>

          <Show when={includesTarget("asset")}>
            <AssetInfoPanel />
          </Show>

          <Show when={includesTarget("keyframe")}>
            <InterpolationSettings selection={keyframes()} />
          </Show>
        </ControlScrollArea>
      </Show>
    </div>
  );
}
