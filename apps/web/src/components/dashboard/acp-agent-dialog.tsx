/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { For, Show, createEffect, createSignal } from "solid-js";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogPortal } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export type CustomAcpAgentConfig = {
  id?: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  enabled?: boolean;
  status?: "ready" | "signed-out" | "error" | "disabled";
  detail?: string;
};

export type AcpTestResult = {
  ok: boolean;
  message: string;
};

export type AcpRegistryAgent = {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  url: string;
  /** npm package and executable used by the desktop installer. */
  packageName?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  installed?: boolean;
};

type EnvEntry = {
  key: string;
  value: string;
};

export type AcpAgentDialogProps = {
  open: boolean;
  initialTab?: "form" | "json";
  initialAgent?: CustomAcpAgentConfig | null;
  acpJson?: string;
  onClose: () => void;
  onTestConnection?: (config: CustomAcpAgentConfig) => Promise<AcpTestResult>;
  onSaveAgent?: (config: CustomAcpAgentConfig) => Promise<void> | void;
  onSaveJson?: (json: string) => Promise<void> | void;
};

function buildDefaultJson(config: CustomAcpAgentConfig): string {
  const serverName = config.name.trim() || "CustomAgent";
  return JSON.stringify(
    {
      agent_servers: {
        [serverName]: {
          command: config.command.trim() || "/absolute/path/to/agent-cli",
          args: config.args.length ? config.args : ["acp"],
          ...(Object.keys(config.env).length ? { env: config.env } : {}),
        },
      },
    },
    null,
    2,
  );
}

export function AcpAgentDialog(props: AcpAgentDialogProps) {
  const [tab, setTab] = createSignal<"form" | "json">("form");
  const [name, setName] = createSignal("");
  const [command, setCommand] = createSignal("");
  const [argsText, setArgsText] = createSignal("acp");
  const [envRows, setEnvRows] = createSignal<EnvEntry[]>([]);
  const [jsonText, setJsonText] = createSignal("");
  const [testing, setTesting] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [testResult, setTestResult] = createSignal<AcpTestResult | null>(null);
  const [error, setError] = createSignal("");

  const buildConfig = (): CustomAcpAgentConfig => {
    const env: Record<string, string> = {};
    for (const row of envRows()) {
      const k = row.key.trim();
      if (k) env[k] = row.value;
    }
    const parsedArgs = argsText()
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      id: props.initialAgent?.id,
      name: name().trim(),
      command: command().trim(),
      args: parsedArgs.length ? parsedArgs : ["acp"],
      env,
      enabled: props.initialAgent?.enabled ?? true,
      status: props.initialAgent?.status ?? "ready",
    };
  };

  createEffect(() => {
    if (!props.open) return;
    const initial = props.initialAgent;
    setTab(props.initialTab ?? "form");
    setName(initial?.name ?? "");
    setCommand(initial?.command ?? "");
    setArgsText(initial?.args?.length ? initial.args.join(" ") : "acp");
    const entries = Object.entries(initial?.env ?? {}).map(([key, value]) => ({ key, value }));
    setEnvRows(entries.length ? entries : [{ key: "", value: "" }]);
    setJsonText(
      props.acpJson ??
        buildDefaultJson(
          initial ?? {
            name: "MyCustomAgent",
            command: "/absolute/path/to/agent-cli",
            args: ["acp"],
            env: {},
          },
        ),
    );
    setTestResult(null);
    setError("");
  });

  const handleOpenAutoFocus = (event: Event) => {
    event.preventDefault();
    const container = event.currentTarget as HTMLElement;
    queueMicrotask(() => {
      container.querySelector<HTMLInputElement>("input:not([disabled]), textarea:not([disabled])")?.focus();
    });
  };

  const handleTest = async () => {
    const config = buildConfig();
    if (!config.command) {
      setError("Command path is required to test the ACP connection.");
      return;
    }
    setError("");
    setTesting(true);
    setTestResult(null);
    try {
      if (props.onTestConnection) {
        const result = await props.onTestConnection(config);
        setTestResult(result);
      } else {
        setTestResult({
          ok: true,
          message: `Ready to test "${config.command} ${config.args.join(" ")}" — connect onTestConnection to run ACP initialize handshake.`,
        });
      }
    } catch (cause) {
      setTestResult({
        ok: false,
        message: cause instanceof Error ? cause.message : "ACP handshake failed.",
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    setError("");
    setSaving(true);
    try {
      if (tab() === "json") {
        const raw = jsonText().trim();
        try {
          JSON.parse(raw);
        } catch {
          setError("Invalid JSON syntax in acp.json.");
          setSaving(false);
          return;
        }
        await props.onSaveJson?.(raw);
        props.onClose();
        return;
      }

      const config = buildConfig();
      if (!config.name) {
        setError("Display name is required.");
        setSaving(false);
        return;
      }
      if (!config.command) {
        setError("Command is required.");
        setSaving(false);
        return;
      }
      await props.onSaveAgent?.(config);
      props.onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save ACP configuration.");
    } finally {
      setSaving(false);
    }
  };

  const title = () => {
    if (tab() === "json") return "Edit acp.json";
    return props.initialAgent ? "Configure ACP agent" : "Add custom ACP agent";
  };

  return (
    <Dialog open={props.open} preventScroll={false} onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogPortal>
        <DialogContent
          onOpenAutoFocus={handleOpenAutoFocus}
          showCloseButton={false}
          class="w-full max-w-md max-h-11/12 overflow-hidden rounded-xl border-border bg-popover p-0 gap-0"
        >
          <div class="flex max-h-full flex-col">
            <div class="flex w-full items-center gap-2 border-b border-border px-4 py-2.5">
              <p class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{title()}</p>
              <Tooltip>
                <TooltipTrigger
                  as={Button}
                  size="icon"
                  variant="ghost"
                  class="text-muted-foreground"
                  onClick={props.onClose}
                  aria-label="Close"
                >
                  <Icon name="close-remove" class="size-4 text-foreground" />
                </TooltipTrigger>
                <TooltipContent>Close</TooltipContent>
              </Tooltip>
            </div>

            <div class="px-4 pt-3">
              <div class="inline-flex rounded-md border border-border bg-secondary p-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setError("");
                    setTab("form");
                  }}
                  class={`rounded px-2.5 py-1 text-xs transition-colors ${
                    tab() === "form"
                      ? "bg-background font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  Form
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError("");
                    if (!props.acpJson && (name().trim() || command().trim())) {
                      setJsonText(buildDefaultJson(buildConfig()));
                    }
                    setTab("json");
                  }}
                  class={`rounded px-2.5 py-1 font-mono text-xs transition-colors ${
                    tab() === "json"
                      ? "bg-background font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  acp.json
                </button>
              </div>
            </div>

            <div class="flex min-h-0 flex-col gap-3 overflow-y-auto px-4 py-3">
              <Show
                when={tab() === "form"}
                fallback={
                  <div class="flex flex-col gap-2">
                    <p class="text-[11px] text-muted-foreground">
                      Configure unlisted or local ACP agents using the <code class="font-mono text-foreground">agent_servers</code> schema.
                    </p>
                    <textarea
                      rows={11}
                      value={jsonText()}
                      onInput={(e) => setJsonText(e.currentTarget.value)}
                      spellcheck={false}
                      class="focus-ring w-full rounded-md border border-border-input bg-input p-2.5 font-mono text-[11px] leading-relaxed text-foreground placeholder:text-muted-foreground"
                    />
                  </div>
                }
              >
                <label class="flex flex-col gap-1">
                  <span class="text-xs text-foreground">Display name</span>
                  <input
                    type="text"
                    value={name()}
                    onInput={(e) => setName(e.currentTarget.value)}
                    placeholder="e.g. Studio Render Bot"
                    class="focus-ring h-8 rounded-md border border-border-input bg-input px-2.5 text-xs text-foreground placeholder:text-muted-foreground"
                  />
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-foreground">Command</span>
                  <input
                    type="text"
                    value={command()}
                    onInput={(e) => setCommand(e.currentTarget.value)}
                    placeholder="/absolute/path/to/agent-cli"
                    class="focus-ring h-8 rounded-md border border-border-input bg-input px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground"
                  />
                </label>

                <label class="flex flex-col gap-1">
                  <span class="text-xs text-foreground">Arguments</span>
                  <input
                    type="text"
                    value={argsText()}
                    onInput={(e) => setArgsText(e.currentTarget.value)}
                    placeholder="acp"
                    class="focus-ring h-8 rounded-md border border-border-input bg-input px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground"
                  />
                </label>

                <div class="flex flex-col gap-1.5">
                  <div class="flex items-center justify-between">
                    <span class="text-xs text-foreground">Environment variables</span>
                    <button
                      type="button"
                      onClick={() => setEnvRows([...envRows(), { key: "", value: "" }])}
                      class="text-[11px] text-primary-ink hover:underline"
                    >
                      + Add variable
                    </button>
                  </div>
                  <div class="flex flex-col gap-1.5">
                    <For each={envRows()}>
                      {(row, idx) => (
                        <div class="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={row.key}
                            onInput={(e) => {
                              const next = [...envRows()];
                              next[idx()] = { ...next[idx()], key: e.currentTarget.value };
                              setEnvRows(next);
                            }}
                            placeholder="KEY"
                            class="focus-ring h-7 min-w-0 flex-1 rounded-md border border-border-input bg-input px-2 font-mono text-[11px] text-foreground placeholder:text-muted-foreground"
                          />
                          <input
                            type="text"
                            value={row.value}
                            onInput={(e) => {
                              const next = [...envRows()];
                              next[idx()] = { ...next[idx()], value: e.currentTarget.value };
                              setEnvRows(next);
                            }}
                            placeholder="value"
                            class="focus-ring h-7 min-w-0 flex-1 rounded-md border border-border-input bg-input px-2 font-mono text-[11px] text-foreground placeholder:text-muted-foreground"
                          />
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            aria-label="Remove variable"
                            onClick={() => setEnvRows(envRows().filter((_, i) => i !== idx()))}
                          >
                            <Icon name="close-remove-small" class="size-3.5 text-muted-foreground" />
                          </Button>
                        </div>
                      )}
                    </For>
                  </div>
                </div>

                <Show when={testResult()}>
                  {(result) => (
                    <div
                      role="status"
                      class={`rounded-md px-2.5 py-2 font-mono text-[11px] ${
                        result().ok
                          ? "bg-success-accent text-success-accent-foreground"
                          : "bg-destructive-accent text-destructive-accent-foreground"
                      }`}
                    >
                      {result().message}
                    </div>
                  )}
                </Show>
              </Show>

              <Show when={error()}>
                <p role="alert" class="text-xs text-destructive">
                  {error()}
                </p>
              </Show>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
              <div>
                <Show when={tab() === "form"}>
                  <Button type="button" variant="secondary" disabled={testing() || saving()} onClick={() => void handleTest()}>
                    {testing() ? "Testing…" : "Test connection"}
                  </Button>
                </Show>
              </div>
              <div class="flex items-center gap-2">
                <Button type="button" variant="secondary" disabled={saving()} onClick={props.onClose}>
                  Cancel
                </Button>
                <Button type="button" variant="default" disabled={saving()} onClick={() => void handleSave()}>
                  {saving() ? "Saving…" : tab() === "json" ? "Save acp.json" : "Save agent"}
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}
