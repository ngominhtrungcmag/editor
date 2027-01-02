/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Show, createEffect, createMemo, createSignal } from "solid-js";
import { toast } from "somoto";

import { Button } from "@/components/ui/button";
import { Checkbox, CheckboxControl, CheckboxInput, CheckboxLabel } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { TextField, TextFieldDescription, TextFieldErrorMessage, TextFieldInput, TextFieldLabel, TextFieldTextArea } from "@/components/ui/text-field";

import { blenderMcpConfig } from "./blender-mcp-config";

export function BlenderMcpDialog(props: { open: boolean; onOpenChange(open: boolean): void; restoreFocus(): void }) {
  const [pid, setPid] = createSignal("");
  const [edit, setEdit] = createSignal(false);
  const [command, setCommand] = createSignal("");
  const [mcpBin, setMcpBin] = createSignal("");
  const config = createMemo(() => blenderMcpConfig({ pid: pid(), edit: edit(), command: command(), mcpBin: mcpBin() }));
  const invalidPid = () => pid().trim() !== "" && config() === undefined;

  createEffect(() => {
    if (!props.open) return;
    setPid("");
    setEdit(false);
    setCommand("");
    setMcpBin("");
  });

  const copy = async () => {
    const text = config();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast.success("MCP config copied");
    } catch {
      toast.error("Could not copy MCP config", { description: "Select and copy the configuration text instead." });
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPortal>
        <DialogContent role="dialog" class="max-h-[90dvh] overflow-y-auto p-4 sm:max-w-md" onCloseAutoFocus={(event) => {
          event.preventDefault();
          props.restoreFocus();
        }}>
          <div class="grid gap-2 pr-6">
            <DialogTitle>Blender MCP</DialogTitle>
            <DialogDescription class="text-xs">
              Copy a configuration for an external MCP client. Open your shot in Blender with the rust-blender-mcp bridge enabled.
            </DialogDescription>
          </div>
          <TextField value={pid()} onChange={setPid} validationState={invalidPid() ? "invalid" : "valid"}>
            <TextFieldLabel uiSize="compact">Blender process ID (PID)</TextFieldLabel>
            <TextFieldInput uiSize="compact" inputMode="numeric" placeholder="e.g. 12345" />
            <TextFieldDescription class="text-xs">Find the PID in the Blender MCP sidebar.</TextFieldDescription>
            <TextFieldErrorMessage class="text-xs">Enter a valid process ID from Blender.</TextFieldErrorMessage>
          </TextField>
          <div class="grid gap-2">
            <Checkbox checked={edit()} onChange={setEdit} class="flex items-center">
              <CheckboxInput />
              <CheckboxControl class="peer-focus-visible:ring-2 peer-focus-visible:ring-ring" />
              <CheckboxLabel>Allow edits and file writes</CheckboxLabel>
            </Checkbox>
            <p class="text-xs text-muted-foreground">
              {edit() ? "Use a working copy of the shot for editing." : "Read-only by default."} Python execution stays off.
            </p>
          </div>
          <details class="text-xs">
            <summary class="cursor-pointer text-muted-foreground">Executable paths</summary>
            <div class="mt-2 grid gap-3">
              <TextField value={command()} onChange={setCommand}>
                <TextFieldLabel uiSize="compact">Orbital CLI command or path</TextFieldLabel>
                <TextFieldInput uiSize="compact" placeholder="dapi" />
              </TextField>
              <TextField value={mcpBin()} onChange={setMcpBin}>
                <TextFieldLabel uiSize="compact">rust-blender-mcp path (optional)</TextFieldLabel>
                <TextFieldInput uiSize="compact" placeholder="Uses client PATH if unset" />
              </TextField>
            </div>
          </details>
          <Show when={config()}>
            {(text) => (
              <TextField value={text()} readOnly>
                <TextFieldLabel uiSize="compact">MCP configuration</TextFieldLabel>
                <TextFieldTextArea class="max-h-32 resize-y font-mono text-xs" rows={5} wrap="off" spellcheck={false} />
              </TextField>
            )}
          </Show>
          <DialogFooter>
            <Button type="button" onClick={() => void copy()} disabled={!config()}>Copy MCP config</Button>
          </DialogFooter>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}
