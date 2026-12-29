/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Assets } from "./assets";
import { BlenderPanel } from "@/agent-chat/blender-panel";
import { ProductionPanel } from "@/production/panel";
import { ChatPanel, sidebarTab } from "@/agent-chat";
import { useLayout } from "@/context/layout";
import { useEditorApi } from "@/dapi";
import { createSignal, Show } from "solid-js";
import { toast } from "somoto";
import { Button } from "../ui/button";
import { badgeVariants } from "../ui/badge";
import { Icon } from "../ui/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { ProjectMenu } from "./project-menu";
import { useProject } from "@/context/project";
import { cx } from "@/lib/cva";
import { isWindowsDesktop } from "@/projects";
import { WindowsTitleBar } from "../ui/windows-title-bar";

export function SidebarLeft() {
  return (
    <div class="flex flex-col h-full overflow-hidden">
      {/* On Windows the title bar carries the menu, the toggles and the name. */}
      <Show when={!isWindowsDesktop()}>
        <ElectronHeader />
        <ProjectHeader />
      </Show>
      <div classList={{ contents: sidebarTab() === "assets", hidden: sidebarTab() !== "assets" }}>
        <Assets />
      </div>
      <Show when={sidebarTab() === "chat"}>
        <ChatPanel />
      </Show>
      <Show when={sidebarTab() === "blender"}>
        <BlenderPanel />
      </Show>
      <Show when={sidebarTab() === "film"}>
        <ProductionPanel />
      </Show>
    </div>
  );
}

function LayoutToggles() {
  const { toggleTimeline, toggleUI, toggleInspector, inspectorVisible, timelineMinimized } = useLayout();

  return (
    <div class="flex items-center gap-1 relative z-30" style="-webkit-app-region: no-drag;">
      <LayoutToggle icon="sidebar-timeline" label={timelineMinimized() ? "Expand timeline" : "Collapse timeline"} shortcut={isWindowsDesktop() ? "Ctrl+J" : "⌘J"} onClick={toggleTimeline} />
      <LayoutToggle icon="sidebar-right" label={inspectorVisible() ? "Collapse inspector" : "Expand inspector"} onClick={toggleInspector} />
      <LayoutToggle icon="eye-off" label="Hide all panels" shortcut={TOGGLE_UI_SHORTCUT} onClick={toggleUI} />
    </div>
  )
}

const TOGGLE_UI_SHORTCUT = isWindowsDesktop() ? "Ctrl+\\" : "⌘\\";

function LayoutToggle(props: { icon: string; label: string; shortcut?: string; onClick(): void }) {
  return (
    <Tooltip openDelay={600} placement="bottom">
      <TooltipTrigger as={Button} variant="ghost" size="icon" class="text-muted-foreground" aria-label={props.label} onClick={() => props.onClick()}>
        <Icon name={props.icon} />
      </TooltipTrigger>
      <TooltipContent shortcut={props.shortcut}>{props.label}</TooltipContent>
    </Tooltip>
  )
}

export function ElectronHeader() {
  const { isDesktop, isFullscreen } = useEditorApi();

  return (
    <Show when={isDesktop}>
      <div class="h-10 border-b border-border shrink-0 pr-4 pl-1.5 gap-1 relative flex items-center">
        <div class="flex-1 h-full data-[fullscreen=true]:flex-none transition-all duration-100 ease-out" data-fullscreen={isFullscreen()} />
        <LayoutToggles />
      </div>
    </Show>
  )
}

type EditorTitleBarProps = {
  leftWidth: number;
  controlsWidth: number;
}

/** The editor's Windows title bar: project menu and layout toggles, the project name centered. */
export function EditorTitleBar(props: EditorTitleBarProps) {
  return (
    <WindowsTitleBar
      leftWidth={props.leftWidth}
      controlsWidth={props.controlsWidth}
      class="bg-background"
      left={
        <>
          <div class="flex shrink-0 items-center" style="-webkit-app-region: no-drag;">
            <ProjectMenu />
          </div>
          <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground font-450">Orbital Studio</span>
          <LayoutToggles />
        </>
      }
    >
      <div
        class="absolute left-1/2 top-1/2 flex max-w-[30%] -translate-x-1/2 -translate-y-1/2 items-center gap-1.5"
        style="-webkit-app-region: no-drag;"
      >
        <ProjectNameInput class="ml-0 w-auto min-w-8 max-w-full field-sizing-content text-center" />
        <DraftBadge />
      </div>
    </WindowsTitleBar>
  )
}

type ProjectNameInputProps = {
  class?: string;
}

/** The project name, renamed in place: Enter or blur commits, Escape reverts. */
function ProjectNameInput(props: ProjectNameInputProps) {
  const project = useProject();
  const [projectNameDraft, setProjectNameDraft] = createSignal<string | null>(null);

  const handleProjectNameInput = (event: InputEvent & { currentTarget: HTMLInputElement }) => {
    setProjectNameDraft(event.currentTarget.value);
  };

  const handleFocusNameInput = (event: FocusEvent & { currentTarget: HTMLInputElement }) => {
    setProjectNameDraft(project.name());
    event.currentTarget.select();
  };

  const handleBlurNameInput = async () => {
    const trimmedName = projectNameDraft()?.trim() ?? "";

    if (trimmedName.length > 0 && trimmedName !== project.name()) {
      try {
        await project.rename(trimmedName);
      } catch (e) {
        toast.error("Failed to rename project", { description: (e as Error).message });
      }
    }

    setProjectNameDraft(null);
  };

  const handleKeyDownNameInput = (event: KeyboardEvent & { currentTarget: HTMLInputElement }) => {
    if (event.key === "Enter") event.currentTarget.blur();

    if (event.key === "Escape") {
      // Cleared first: the blur saves whatever draft is left.
      setProjectNameDraft(null);
      event.currentTarget.blur();
    }
  };

  return (
    <input
      type="text"
      value={projectNameDraft() ?? project.name()}
      onInput={handleProjectNameInput}
      onFocus={handleFocusNameInput}
      onBlur={handleBlurNameInput}
      onKeyDown={handleKeyDownNameInput}
      placeholder="Project name"
      aria-label="Project name"
      class={cx("w-full bg-transparent focus-ring px-1 h-5 ml-1 rounded text-xs text-muted-foreground font-450 outline-none", props.class)}
    />
  )
}

/**
 * Marks a project that is still a draft: in the app's drafts folder until it
 * is saved somewhere. Clicking it saves, the same as ⌘S.
 */
function DraftBadge() {
  const project = useProject();

  const handleSave = async () => {
    try {
      await project.save();
    } catch (e) {
      toast.error("Failed to save project", { description: (e as Error).message });
    }
  };

  return (
    <Show when={project.draft()}>
      <Tooltip openDelay={600} placement="bottom">
        <TooltipTrigger
          as="button"
          type="button"
          onClick={handleSave}
          class={badgeVariants({
            variant: "secondary",
            class: "h-5 text-muted-foreground outline-none focus-ring hover:text-foreground",
          })}
        >
          Draft
        </TooltipTrigger>
        <TooltipContent shortcut={isWindowsDesktop() ? "Ctrl+S" : "⌘S"}>Save</TooltipContent>
      </Tooltip>
    </Show>
  );
}

type ProjectHeaderProps = {
  class?: string;
}

export function ProjectHeader(props: ProjectHeaderProps) {
  return (
    <div class={cx("h-12 shrink-0 flex items-center gap-1 pr-4 pl-2.5", props.class)}>
      <ProjectMenu />
      <div class="flex items-center w-full min-w-0 gap-1.5">
        <ProjectNameInput class="min-w-0" />
        <DraftBadge />
      </div>
    </div>
  )
}

export function FloatingProjectHeader() {
  const { isDesktop, isFullscreen } = useEditorApi();
  const { toggleUI } = useLayout();

  const belowTrafficLights = () => isDesktop && !isWindowsDesktop() && !isFullscreen();

  return (
    <div data-traffic-lights={belowTrafficLights()} class="h-10 rounded-lg border border-border shrink-0 flex items-center px-2 gap-1 fixed top-4 data-[traffic-lights=true]:top-10 left-4 z-30 bg-background shadow-lg">
      <ProjectMenu />
      <span class="text-xs text-muted-foreground font-450">Orbital Studio</span>
      <div class="ml-2 flex">
        <LayoutToggle icon="eye-on" label="Show all panels" shortcut={TOGGLE_UI_SHORTCUT} onClick={toggleUI} />
      </div>
    </div>
  )
}
