/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// How full the chat's context is, and what the chat has processed so far.
// A full context is what makes long chats expensive: every request rereads it.

import { Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverPortal, PopoverTrigger } from "@/components/ui/popover";
import { Switch, SwitchControl, SwitchInput, SwitchLabel, SwitchThumb } from "@/components/ui/switch";
import { COMPACT_AT, type HarnessId, type Usage } from "@orbital/agent-chat";

import { formatTokens } from "./format-tokens";
import { autoCompact, setAutoCompact } from "./store";

/** The agents that take `/compact`; the others compact on their own terms. */
export const canCompact = (harness: HarnessId | undefined): boolean => harness === "claude" || harness === "codex" || harness === "local";

type UsageMeterProps = {
  usage: Usage;
  harness: HarnessId | undefined;
  running: boolean;
  onCompact(): void;
};

export function UsageMeter(props: UsageMeterProps) {
  // Only these two are started with our limit.
  const automatic = () => props.harness === "claude" || props.harness === "codex";
  const row = (label: string, value: number) => (
    <div class="flex justify-between gap-4">
      <dt class="text-muted-foreground">{label}</dt>
      <dd class="tabular-nums">{formatTokens(value)}</dd>
    </div>
  );

  return (
    <Popover placement="bottom-end">
      <PopoverTrigger<typeof Button>
        as={(triggerProps) => (
          <Button
            {...triggerProps}
            variant="ghost"
            size="small"
            class="tabular-nums text-muted-foreground"
            aria-label={`Token usage: ${formatTokens(props.usage.context)} in context`}
            title="Token usage"
          >
            {formatTokens(props.usage.context)}
          </Button>
        )}
      />
      <PopoverPortal>
        <PopoverContent class="flex w-60 flex-col gap-3 p-3 text-xs">
          <dl class="flex flex-col gap-1.5">
            {row("Context now", props.usage.context)}
            {row("Reread from cache", props.usage.cached)}
            {row("New input", props.usage.input)}
            {row("Output", props.usage.output)}
          </dl>
          <Show when={automatic()}>
            <Switch checked={autoCompact()} onChange={setAutoCompact} class="flex items-center justify-between gap-4">
              <SwitchLabel class="cursor-pointer text-xs font-normal text-muted-foreground">
                Auto-compact near {formatTokens(COMPACT_AT)}
              </SwitchLabel>
              <SwitchInput />
              <SwitchControl variant="compact">
                <SwitchThumb variant="compact" />
              </SwitchControl>
            </Switch>
          </Show>
          <Show when={canCompact(props.harness)}>
            <Button variant="secondary" size="small" disabled={props.running} onClick={props.onCompact}>
              Compact now
            </Button>
          </Show>
        </PopoverContent>
      </PopoverPortal>
    </Popover>
  );
}
