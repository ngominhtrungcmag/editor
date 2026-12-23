/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// One dropdown for harness and model, two levels deep: Claude Code and
// Codex first, each opening onto its models, fed by the host's probes. A
// harness that is not ready is one disabled row that says why, never hidden,
// so the picker also says what this works with.

import { For, Show } from "solid-js";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cx } from "@/lib/cva";
import { isLegacyDesktop } from "@/lib/desktop";

import type { HarnessId, HarnessInfo, ModelRef } from "@orbital/agent-chat";

import { effortOptions } from "./effort";
import { chatState, ensureConnected, modelLabel, refreshHarnesses } from "./store";

export const harnessIcon = (harness: HarnessId | null | undefined): string =>
  harness === "claude" ? "agent.claude-code" : harness === "codex" ? "agent.codex" : harness === "antigravity" ? "agent.google-antigravity" : harness === "opencode2" ? "agent.opencode" : harness === "pi" ? "agent.pi" : harness === "local" ? "mac-device" : "fx";

function unavailableLabel(harness: HarnessInfo): string {
  switch (harness.status) {
    case "disabled":
      return "Disabled";
    case "not-installed":
      return "Not installed";
    case "signed-out":
      return harness.detail ? `Sign in: ${harness.detail.replace(/^Run /, "run ")}` : "Signed out";
    case "checking":
      return "Checking…";
    default:
      return harness.detail ?? "Unavailable";
  }
}

type ModelPickerProps = {
  value: ModelRef | null;
  onSelect(ref: ModelRef): void;
  class?: string;
};

export function ModelPicker(props: ModelPickerProps) {
  if (!isLegacyDesktop()) ensureConnected();
  const harnesses = () => chatState.harnesses;

  return (
    <DropdownMenu placement="bottom-end" onOpenChange={(open) => {
      if (open) {
        ensureConnected();
        refreshHarnesses();
      }
    }}>
      <DropdownMenuTrigger
        as={Button}
        variant="ghost"
        aria-label="Choose the agent and model"
        title={modelLabel(props.value)}
        class={cx("min-w-0 shrink overflow-hidden text-muted-foreground hover:bg-muted data-[expanded]:bg-muted", props.class)}
      >
        <span class="flex min-w-0 items-center gap-1">
          <Show when={props.value}>
            {(model) => <Icon name={harnessIcon(model().harness)} class="size-5" />}
          </Show>
          <span class="min-w-0 max-w-40 truncate">{modelLabel(props.value)}</span>
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuPortal>
        <DropdownMenuContent class="w-48">
          <DropdownMenuGroup>
            <Show when={harnesses().length === 0}>
              <DropdownMenuItem disabled>
                <span class="min-w-0 flex-1 truncate text-muted-foreground">
                  {chatState.connection === "unavailable"
                    ? (isLegacyDesktop() ? "The local agent host is unavailable" : "Chat runs in the desktop app")
                    : isLegacyDesktop() && chatState.connection === "open" ? "Agents unavailable" : "Connecting…"}
                </span>
              </DropdownMenuItem>
            </Show>
            <For each={harnesses()}>
              {(harness) => (
                <Show
                  when={harness.status === "ready"}
                  fallback={
                    <DropdownMenuItem disabled class="h-auto items-start py-0.5">
                      <Icon name={harnessIcon(harness.id)} />
                      <span class="flex min-w-0 flex-1 flex-col py-1">
                        <span>{harness.label}</span>
                        <span class="text-xxs text-muted-foreground wrap-anywhere">{unavailableLabel(harness)}</span>
                      </span>
                    </DropdownMenuItem>
                  }
                >
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      <span class="flex items-center gap-1">
                        <Icon name={harnessIcon(harness.id)} />
                        <span class="min-w-0 truncate">{harness.label}</span>
                      </span>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuPortal>
                      <DropdownMenuSubContent class="w-48">
                        <Show when={harness.detail}>
                          {/* "Update Claude Code": the harness works, but is older than we test against. */}
                          <p class="px-2 text-[10px] leading-3.5 text-muted-foreground">{harness.detail}</p>
                        </Show>
                        <DropdownMenuGroup>
                          <For each={harness.models}>
                            {(model) => (
                              <DropdownMenuItem title={model.label} onSelect={() => props.onSelect({ harness: harness.id, model: model.id })}>
                                <span class="min-w-0 flex-1 truncate">{model.label}</span>
                                <Show when={props.value?.harness === harness.id && props.value?.model === model.id}>
                                  <Icon name="confirm-check" />
                                </Show>
                              </DropdownMenuItem>
                            )}
                          </For>
                        </DropdownMenuGroup>
                      </DropdownMenuSubContent>
                    </DropdownMenuPortal>
                  </DropdownMenuSub>
                </Show>
              )}
            </For>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenuPortal>
    </DropdownMenu>
  );
}

type EffortPickerProps = { value: ModelRef | null; onSelect(effort: string | undefined): void };

/** The selected model's reasoning levels; hidden when it has none. */
export function EffortPicker(props: EffortPickerProps) {
  if (!isLegacyDesktop()) ensureConnected();
  const options = () =>
    effortOptions(chatState.harnesses.find((h) => h.id === props.value?.harness)?.models.find((m) => m.id === props.value?.model));
  const selected = () => options().find((option) => option.value === (props.value?.effort ?? "")) ?? options()[0];
  return (
    <Show when={options().length > 0}>
      <DropdownMenu placement="bottom-end">
        <DropdownMenuTrigger as={Button} variant="ghost" aria-label="Choose reasoning effort" class="text-muted-foreground hover:bg-muted">
          <span class="max-w-28 truncate">{selected()?.label}</span>
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent class="w-36">
            <DropdownMenuRadioGroup value={selected()?.value ?? ""} onChange={(value) => props.onSelect(value || undefined)}>
              <For each={options()}>{(option) => <DropdownMenuRadioItem value={option.value}>{option.label}</DropdownMenuRadioItem>}</For>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenu>
    </Show>
  );
}
