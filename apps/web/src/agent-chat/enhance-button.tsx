/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Rewrites the draft in a composer with the model picked there. The result
// lands back in the box for the user to read and edit; it is never sent.

import { Show, createSignal } from "solid-js";
import { toast } from "somoto";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";

import type { ModelRef } from "@orbital/agent-chat";

import type { Attachment } from "./attachments";
import { enhancePrompt } from "./store";
import { videoSkillSummary, type VideoSkillSelection } from "./video-skills";

type EnhanceButtonProps = {
  text: string;
  attachments: Attachment[];
  model: ModelRef | null;
  videoSkill?: VideoSkillSelection;
  disabled?: boolean;
  onText(text: string): void;
};

export function EnhanceButton(props: EnhanceButtonProps) {
  const [busy, setBusy] = createSignal(false);
  const label = () => (busy() ? "Enhancing prompt…" : "Enhance prompt");

  const context = () =>
    [
      props.videoSkill && props.videoSkill.workflow !== "none" ? `Video setup: ${videoSkillSummary(props.videoSkill)}` : "",
      props.attachments.length ? `Attached: ${props.attachments.map((entry) => entry.name).join(", ")}` : "",
    ].filter(Boolean).join("\n");

  const enhance = async () => {
    const model = props.model;
    const original = props.text;
    if (!model || busy()) return;
    setBusy(true);
    try {
      const enhanced = await enhancePrompt({ text: original, context: context(), model });
      // Sent, edited or switched to another chat meanwhile: what is in the box now wins.
      if (props.text !== original) return;
      props.onText(enhanced);
      toast.success("Prompt enhanced", {
        duration: 10_000,
        action: { label: "Undo", onClick: () => { if (props.text === enhanced) props.onText(original); } },
      });
    } catch (error) {
      toast.error("Could not enhance the prompt", { description: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      variant="ghost"
      size="icon-square"
      onClick={() => void enhance()}
      disabled={props.disabled || busy() || !props.model || !props.text.trim()}
      aria-label={label()}
      aria-busy={busy()}
      title={label()}
      class="text-muted-foreground hover:bg-muted"
    >
      <Show when={busy()} fallback={<Icon name="ai-generate" />}>
        <Icon name="spinner-loader" class="animate-spin" />
      </Show>
    </Button>
  );
}
