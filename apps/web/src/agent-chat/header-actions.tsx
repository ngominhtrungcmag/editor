/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import type { HarnessId, Usage } from "@orbital/agent-chat";

import { HistoryMenu } from "./history-menu";
import { UsageMeter } from "./usage-meter";

type HeaderActionsProps = {
  projectId: string;
  /** The chat the panel shows; null for the empty draft. */
  chatId: string | null;
  usage: Usage | null;
  harness: HarnessId | undefined;
  running: boolean;
  onCompact(): void;
  onNewChat(): void;
  onOpenChat(chatId: string): void;
};

/** Token usage, history (Chat history) and plus (New chat), at the right of the header. */
export function HeaderActions(props: HeaderActionsProps) {
  return (
    <div class="ml-auto flex items-center gap-1 relative z-30" style="-webkit-app-region: no-drag;">
      <Show when={props.usage}>
        {(usage) => <UsageMeter usage={usage()} harness={props.harness} running={props.running} onCompact={props.onCompact} />}
      </Show>
      <HistoryMenu projectId={props.projectId} chatId={props.chatId} onOpen={props.onOpenChat} />
      <Tooltip placement="bottom">
        <TooltipTrigger
          as={Button}
          variant="ghost"
          size="icon"
          class="text-muted-foreground"
          aria-label="New chat"
          disabled={props.chatId === null}
          onClick={props.onNewChat}
        >
          <Icon name="plus-add" />
        </TooltipTrigger>
        <TooltipContent shortcut="⇧⌘L">New chat</TooltipContent>
      </Tooltip>
    </div>
  );
}
