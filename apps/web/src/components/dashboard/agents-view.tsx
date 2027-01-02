/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { For, Match, Show, Switch as SolidSwitch, createMemo, createSignal, onMount } from "solid-js";
import type { HarnessId, HarnessInfo } from "@orbital/agent-chat";
import { auggie } from "@desktop-host/acp-registry";

import { client } from "@/agent-chat/connection";
import { harnessIcon } from "@/agent-chat/model-picker";
import { chatState, ensureConnected } from "@/agent-chat/store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Switch, SwitchControl, SwitchInput, SwitchThumb } from "@/components/ui/switch";

import {
  AcpAgentDialog,
  type AcpRegistryAgent,
  type AcpTestResult,
  type CustomAcpAgentConfig,
} from "./acp-agent-dialog";
import { DashboardDividedStack, DashboardInfoActionRow, DashboardSurfaceSection } from "./shared";

const ACP_DOCS_URL = "https://agentclientprotocol.com/get-started/introduction";

const commands: Record<Exclude<HarnessId, "local">, string> = {
  claude: "claude",
  codex: "codex",
  antigravity: "agy or antigravity",
  opencode2: "opencode2 or opencode (version 2)",
  pi: "pi",
};

export const DEFAULT_ACP_REGISTRY_AGENTS: AcpRegistryAgent[] = [
  {
    id: "amp",
    name: "Amp",
    version: "v0.14.0",
    description: "ACP wrapper for Amp — frontier coding agent",
    author: "github.com/sourcegraph",
    url: "https://github.com/sourcegraph",
    packageName: "@sourcegraph/amp",
    command: "amp",
  },
  {
    ...auggie,
    description: "Augment Code's context-aware software agent",
    author: "augmentcode.com",
    url: "https://augmentcode.com",
  },
  {
    id: "autohand",
    name: "Autohand Code",
    version: "v0.9.16",
    description: "Autohand Code CLI with native ACP support",
    author: "github.com/autohand",
    url: "https://github.com/autohand",
  },
  {
    id: "bob",
    name: "Bob",
    version: "v2.2.0",
    description: "IBM Bob AI-Powered Development Agent",
    author: "bob.ibm.com",
    url: "https://bob.ibm.com",
  },
  {
    id: "codebuddy",
    name: "Codebuddy Code",
    version: "v2.192.0",
    description: "Tencent Cloud's official ACP coding agent",
    author: "codebuddy.ai",
    url: "https://codebuddy.ai",
  },
  {
    id: "cortex",
    name: "Cortex Code",
    version: "v1.0.73",
    description: "Snowflake's Cortex Code coding agent",
    author: "docs.snowflake.com",
    url: "https://docs.snowflake.com",
  },
];

export type DashboardChatAgentsSectionProps = {
  customAgents?: CustomAcpAgentConfig[];
  registryAgents?: AcpRegistryAgent[];
  registryStatus?: "ready" | "loading" | "error";
  registryError?: string;
  acpJson?: string;
  onRefreshRegistry?: () => Promise<void> | void;
  onInstallRegistryAgent?: (agent: AcpRegistryAgent) => Promise<void> | void;
  installProgress?: (id: string) => { message: string; progress?: number } | undefined;
  onSaveCustomAgent?: (config: CustomAcpAgentConfig) => Promise<void> | void;
  onSaveAcpJson?: (json: string) => Promise<void> | void;
  onTestCustomAgent?: (config: CustomAcpAgentConfig) => Promise<AcpTestResult>;
  onToggleCustomAgent?: (id: string, enabled: boolean) => Promise<void> | void;
  onUninstallAgent?: (id: string) => Promise<void> | void;
  onViewAcpLogs?: (id: string) => void;
  onSignInAgent?: (id: string) => void;
};

function harnessSource(id: HarnessId): string {
  if (id === "antigravity" || id === "opencode2") return "ACP";
  return "Built-in";
}

function harnessDescription(agent: HarnessInfo): string {
  if (agent.status === "not-installed" && agent.id !== "local") {
    return `Install the ${agent.label} CLI, add ${commands[agent.id]} to PATH, then refresh.`;
  }
  if (agent.status === "disabled") return "Disabled · Enable to check installation";
  return [
    "Chat",
    harnessSource(agent.id) === "ACP" ? "ACP" : "CLI",
    agent.version,
    agent.detail ?? (agent.status === "ready" ? "Ready" : agent.status),
  ]
    .filter(Boolean)
    .join(" · ");
}

function customAgentDescription(agent: CustomAcpAgentConfig): string {
  if (agent.detail) return agent.detail;
  const cmdLine = [agent.command, ...agent.args].filter(Boolean).join(" ");
  return `ACP · ${cmdLine}`;
}

function StatusBadge(props: { status: string }) {
  return (
    <SolidSwitch>
      <Match when={props.status === "ready"}>
        <Badge variant="success" class="h-4 px-1.5 text-[10px]">
          Ready
        </Badge>
      </Match>
      <Match when={props.status === "signed-out"}>
        <Badge variant="base" class="h-4 bg-amber-500/15 px-1.5 text-[10px] text-amber-300">
          Sign-in required
        </Badge>
      </Match>
      <Match when={props.status === "error"}>
        <Badge variant="destructive" class="h-4 px-1.5 text-[10px]">
          Error
        </Badge>
      </Match>
      <Match when={props.status === "disabled"}>
        <Badge variant="base" class="h-4 px-1.5 text-[10px] text-muted-foreground">
          Disabled
        </Badge>
      </Match>
    </SolidSwitch>
  );
}

export function DashboardChatAgentsSection(props: DashboardChatAgentsSectionProps = {}) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [search, setSearch] = createSignal("");
  const [installingIds, setInstallingIds] = createSignal<Record<string, boolean>>({});
  const [localInstalledIds, setLocalInstalledIds] = createSignal<Record<string, boolean>>({});
  const [localCustomAgents, setLocalCustomAgents] = createSignal<CustomAcpAgentConfig[]>([]);

  const [dialogOpen, setDialogOpen] = createSignal(false);
  const [dialogTab, setDialogTab] = createSignal<"form" | "json">("form");
  const [editingAgent, setEditingAgent] = createSignal<CustomAcpAgentConfig | null>(null);

  onMount(ensureConnected);

  const builtInAgents = () => chatState.harnesses.filter((agent) => agent.id !== "local");
  const checking = () => !builtInAgents().length || builtInAgents().some((agent) => agent.status === "checking");

  const customAgents = () => props.customAgents ?? localCustomAgents();
  const registryAgents = () => props.registryAgents ?? DEFAULT_ACP_REGISTRY_AGENTS;
  const registryStatus = () => props.registryStatus ?? "ready";

  const installedBuiltIn = () =>
    builtInAgents().filter((agent) => ["ready", "signed-out", "error"].includes(agent.status));
  const availableBuiltIn = () => builtInAgents().filter((agent) => agent.status === "not-installed");
  const disabledBuiltIn = () => builtInAgents().filter((agent) => agent.status === "disabled");

  const isRegistryInstalled = (agent: AcpRegistryAgent) =>
    Boolean(agent.installed || localInstalledIds()[agent.id]);

  const installedRegistry = createMemo(() => registryAgents().filter(isRegistryInstalled));

  const filteredRegistry = createMemo(() => {
    const q = search().trim().toLowerCase();
    return registryAgents().filter(
      (item) =>
        !isRegistryInstalled(item) &&
        (!q ||
          item.name.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q) ||
          item.author.toLowerCase().includes(q)),
    );
  });

  async function update(task: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update agents.");
    } finally {
      setBusy(false);
    }
  }

  function openDialog(tab: "form" | "json", agent: CustomAcpAgentConfig | null = null) {
    setDialogTab(tab);
    setEditingAgent(agent);
    setDialogOpen(true);
  }

  async function handleInstallRegistry(agent: AcpRegistryAgent) {
    if (installingIds()[agent.id] || agent.installed || localInstalledIds()[agent.id]) return;
    setInstallingIds((prev) => ({ ...prev, [agent.id]: true }));
    setError("");
    try {
      if (!props.onInstallRegistryAgent) {
        throw new Error("This ACP agent has no desktop installation metadata.");
      }
      await props.onInstallRegistryAgent(agent);
      setLocalInstalledIds((prev) => ({ ...prev, [agent.id]: true }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Could not install ${agent.name}.`);
    } finally {
      setInstallingIds((prev) => ({ ...prev, [agent.id]: false }));
    }
  }

  async function handleSaveCustom(config: CustomAcpAgentConfig) {
    if (props.onSaveCustomAgent) {
      await props.onSaveCustomAgent(config);
      return;
    }
    const id = config.id ?? `custom-${Date.now()}`;
    setLocalCustomAgents((prev) => {
      const idx = prev.findIndex((item) => item.id === id);
      const nextItem: CustomAcpAgentConfig = { ...config, id, enabled: config.enabled ?? true, status: "ready" };
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = nextItem;
        return copy;
      }
      return [...prev, nextItem];
    });
  }

  async function handleToggleCustom(agent: CustomAcpAgentConfig, enabled: boolean) {
    const id = agent.id ?? agent.name;
    if (props.onToggleCustomAgent) {
      await update(() => Promise.resolve(props.onToggleCustomAgent!(id, enabled)));
      return;
    }
    setLocalCustomAgents((prev) =>
      prev.map((item) =>
        (item.id ?? item.name) === id
          ? { ...item, enabled, status: enabled ? "ready" : "disabled" }
          : item,
      ),
    );
  }

  async function handleUninstallCustom(id: string) {
    if (props.onUninstallAgent) {
      await update(() => Promise.resolve(props.onUninstallAgent!(id)));
      return;
    }
    setLocalCustomAgents((prev) => prev.filter((item) => (item.id ?? item.name) !== id));
  }

  const installedCount = () => installedBuiltIn().length + customAgents().length + installedRegistry().length;

  return (
    <DashboardSurfaceSection title="Chat agents">
      <DashboardInfoActionRow
        title="Chat agents"
        description="Choose which agents can start turns in chat. Existing chats stay available."
        action={
          <div class="flex shrink-0 items-center gap-2">
            <Button variant="default" onClick={() => openDialog("form", null)}>
              <Icon name="plus-add" class="mr-1 size-3.5" />
              Add custom agent
            </Button>
            <Button
              variant="secondary"
              disabled={busy() || (chatState.connection !== "open" && !props.onRefreshRegistry) || checking()}
              onClick={() =>
                void update(async () => {
                  await Promise.all([
                    chatState.connection === "open"
                      ? client.request("harnesses.list", { refresh: "force" })
                      : Promise.resolve(),
                    props.onRefreshRegistry ? props.onRefreshRegistry() : Promise.resolve(),
                  ]);
                })
              }
            >
              {busy() ? "Updating…" : "Refresh"}
            </Button>
          </div>
        }
      />

      <Show when={error()}>
        <p role="alert" class="text-xs text-destructive">
          {error()}
        </p>
      </Show>

      <Show when={chatState.connection !== "open" || checking()}>
        <p role="status" class="text-xs text-muted-foreground">
          {chatState.connection === "open" ? "Checking agents…" : "Connecting to the agent host…"}
        </p>
      </Show>

      <Show when={installedCount() > 0}>
        <DashboardSurfaceSection title={`Installed (${installedCount()})`}>
          <DashboardDividedStack>
            <For each={installedBuiltIn()}>
              {(agent) => (
                <DashboardInfoActionRow
                  layout="inline"
                  leadingSize="sm"
                  title={agent.label}
                  titleContent={
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="truncate text-xs text-foreground">{agent.label}</span>
                      <Badge variant="secondary" class="h-4 px-1.5 text-[10px] text-muted-foreground">
                        {harnessSource(agent.id)}
                      </Badge>
                      <StatusBadge status={agent.status} />
                    </div>
                  }
                  leading={<Icon name={harnessIcon(agent.id)} class="size-5" />}
                  description={harnessDescription(agent)}
                  action={
                    <div class="flex shrink-0 items-center gap-2">
                      <Show when={agent.status === "signed-out" && props.onSignInAgent}>
                        <Button
                          variant="secondary"
                          size="small"
                          onClick={() => props.onSignInAgent?.(agent.id)}
                        >
                          Sign in
                        </Button>
                      </Show>
                      <Switch
                        checked={agent.status !== "disabled"}
                        disabled={busy() || chatState.connection !== "open"}
                        onChange={(enabled) =>
                          void update(() => client.request("harnesses.enable", { id: agent.id, enabled }))
                        }
                      >
                        <SwitchInput aria-label={`Enable ${agent.label}`} />
                        <SwitchControl variant="compact">
                          <SwitchThumb variant="compact" />
                        </SwitchControl>
                      </Switch>
                      <DropdownMenu placement="bottom-end">
                        <DropdownMenuTrigger
                          as={Button}
                          variant="ghost"
                          size="icon"
                          aria-label={`More options for ${agent.label}`}
                        >
                          <Icon name="more-three-dots" class="size-4 text-muted-foreground" />
                        </DropdownMenuTrigger>
                        <DropdownMenuPortal>
                          <DropdownMenuContent>
                            <DropdownMenuItem
                              onSelect={() =>
                                void update(() => client.request("harnesses.list", { refresh: "force" }))
                              }
                            >
                              Check connection
                            </DropdownMenuItem>
                            <Show when={props.onViewAcpLogs}>
                              <DropdownMenuItem onSelect={() => props.onViewAcpLogs?.(agent.id)}>
                                View ACP logs
                              </DropdownMenuItem>
                            </Show>
                          </DropdownMenuContent>
                        </DropdownMenuPortal>
                      </DropdownMenu>
                    </div>
                  }
                />
              )}
            </For>

            <For each={installedRegistry()}>
              {(agent) => (
                <DashboardInfoActionRow
                  layout="inline"
                  leadingSize="sm"
                  title={agent.name}
                  titleContent={
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="truncate text-xs text-foreground">{agent.name}</span>
                      <Badge variant="secondary" class="h-4 px-1.5 text-[10px] text-muted-foreground">
                        ACP Registry
                      </Badge>
                    </div>
                  }
                  leading={<Icon name="dapi-cli" class="size-5 text-foreground" />}
                  description={`ACP · ${agent.version} · ${agent.description}`}
                  action={
                    <Button variant="on" size="small" disabled>
                      <Icon name="confirm-check" class="mr-1 size-3" />
                      Installed
                    </Button>
                  }
                />
              )}
            </For>

            <For each={customAgents()}>
              {(agent) => {
                const id = () => agent.id ?? agent.name;
                return (
                  <DashboardInfoActionRow
                    layout="inline"
                    leadingSize="sm"
                    title={agent.name}
                    titleContent={
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="truncate text-xs text-foreground">{agent.name}</span>
                        <Badge variant="secondary" class="h-4 px-1.5 text-[10px] text-muted-foreground">
                          Custom
                        </Badge>
                        <StatusBadge status={agent.status ?? (agent.enabled === false ? "disabled" : "ready")} />
                      </div>
                    }
                    leading={<Icon name="dapi-cli" class="size-5 text-foreground" />}
                    description={customAgentDescription(agent)}
                    action={
                      <div class="flex shrink-0 items-center gap-2">
                        <Show when={agent.status === "error"}>
                          <Button
                            variant="secondary"
                            size="small"
                            onClick={() => openDialog("form", agent)}
                          >
                            Configure
                          </Button>
                        </Show>
                        <Switch
                          checked={agent.enabled !== false && agent.status !== "disabled"}
                          disabled={busy()}
                          onChange={(enabled) => void handleToggleCustom(agent, enabled)}
                        >
                          <SwitchInput aria-label={`Enable ${agent.name}`} />
                          <SwitchControl variant="compact">
                            <SwitchThumb variant="compact" />
                          </SwitchControl>
                        </Switch>
                        <DropdownMenu placement="bottom-end">
                          <DropdownMenuTrigger
                            as={Button}
                            variant="ghost"
                            size="icon"
                            aria-label={`More options for ${agent.name}`}
                          >
                            <Icon name="more-three-dots" class="size-4 text-muted-foreground" />
                          </DropdownMenuTrigger>
                          <DropdownMenuPortal>
                            <DropdownMenuContent>
                              <DropdownMenuItem onSelect={() => openDialog("form", agent)}>
                                Configure
                              </DropdownMenuItem>
                              <Show when={props.onTestCustomAgent}>
                                <DropdownMenuItem onSelect={() => void props.onTestCustomAgent?.(agent)}>
                                  Check connection
                                </DropdownMenuItem>
                              </Show>
                              <Show when={props.onViewAcpLogs}>
                                <DropdownMenuItem onSelect={() => props.onViewAcpLogs?.(id())}>
                                  View ACP logs
                                </DropdownMenuItem>
                              </Show>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                variant="destructive"
                                onSelect={() => void handleUninstallCustom(id())}
                              >
                                Uninstall
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenuPortal>
                        </DropdownMenu>
                      </div>
                    }
                  />
                );
              }}
            </For>
          </DashboardDividedStack>
        </DashboardSurfaceSection>
      </Show>

      <Show when={availableBuiltIn().length}>
        <DashboardSurfaceSection title="Available to install">
          <DashboardDividedStack>
            <For each={availableBuiltIn()}>
              {(agent) => (
                <DashboardInfoActionRow
                  layout="inline"
                  title={agent.label}
                  leading={<Icon name={harnessIcon(agent.id)} class="size-5" />}
                  description={harnessDescription(agent)}
                  action={<></>}
                />
              )}
            </For>
          </DashboardDividedStack>
        </DashboardSurfaceSection>
      </Show>

      <Show when={disabledBuiltIn().length}>
        <DashboardSurfaceSection title="Disabled">
          <DashboardDividedStack>
            <For each={disabledBuiltIn()}>
              {(agent) => (
                <DashboardInfoActionRow
                  layout="inline"
                  title={agent.label}
                  leading={<Icon name={harnessIcon(agent.id)} class="size-5" />}
                  description={harnessDescription(agent)}
                  action={
                    <Switch
                      checked={false}
                      disabled={busy() || chatState.connection !== "open"}
                      onChange={(enabled) =>
                        void update(() => client.request("harnesses.enable", { id: agent.id, enabled }))
                      }
                    >
                      <SwitchInput aria-label={`Enable ${agent.label}`} />
                      <SwitchControl variant="compact">
                        <SwitchThumb variant="compact" />
                      </SwitchControl>
                    </Switch>
                  }
                />
              )}
            </For>
          </DashboardDividedStack>
        </DashboardSurfaceSection>
      </Show>

      <DashboardSurfaceSection title="Available from ACP Registry">
        <div class="relative">
          <Icon
            name="search"
            class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            value={search()}
            onInput={(e) => setSearch(e.currentTarget.value)}
            placeholder="Search ACP registry…"
            aria-label="Search ACP registry"
            class="focus-ring h-8 w-full rounded-md border border-border-input bg-input pr-3 pl-8 text-xs text-foreground placeholder:text-muted-foreground"
          />
        </div>

        <SolidSwitch>
          <Match when={registryStatus() === "loading"}>
            <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              <For each={[1, 2, 3, 4]}>
                {() => <div class="h-18 animate-pulse rounded-lg bg-muted/50" />}
              </For>
            </div>
          </Match>

          <Match when={registryStatus() === "error"}>
            <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive bg-destructive-accent px-3 py-2.5 text-xs text-destructive-accent-foreground">
              <div class="flex items-center gap-2">
                <Icon name="alert-warning" class="size-4 shrink-0" />
                <span>
                  {props.registryError ??
                    "Could not load ACP Registry. Installed and custom agents remain available."}
                </span>
              </div>
              <Show when={props.onRefreshRegistry}>
                <Button variant="secondary" size="small" onClick={() => void props.onRefreshRegistry?.()}>
                  Retry
                </Button>
              </Show>
            </div>
          </Match>

          <Match when={filteredRegistry().length === 0}>
            <div class="flex flex-col items-center gap-2 py-6 text-center">
              <p class="text-xs text-muted-foreground">
                {search().trim()
                  ? `No ACP agents found matching "${search()}".`
                  : "No agents available in the ACP Registry."}
              </p>
              <Button variant="secondary" onClick={() => openDialog("form", null)}>
                Add custom agent
              </Button>
            </div>
          </Match>

          <Match when={true}>
            <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              <For each={filteredRegistry()}>
                {(agent) => {
                  const isInstalling = () => Boolean(installingIds()[agent.id]);
                  const canInstall = () => Boolean(agent.packageName && agent.command && props.onInstallRegistryAgent);
                  return (
                    <div class="flex items-start justify-between gap-2.5 rounded-lg border border-border bg-card/60 p-3">
                      <div class="flex min-w-0 flex-1 items-start gap-2.5">
                        <div class="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
                          <Icon name="dapi-cli" class="size-3.5 text-foreground" />
                        </div>
                        <div class="min-w-0 flex-1">
                          <div class="flex items-center gap-1.5">
                            <span class="truncate text-xs font-450 text-foreground">{agent.name}</span>
                            <span class="shrink-0 font-mono text-[10px] text-muted-foreground">
                              {agent.version}
                            </span>
                          </div>
                          <p class="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                            {agent.description}
                          </p>
                          <a
                            href={agent.url}
                            target="_blank"
                            rel="noreferrer"
                            class="mt-1 inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground"
                          >
                            <span>{agent.author}</span>
                            <Icon name="external-link" class="size-2.5" />
                          </a>
                        </div>
                      </div>
                      <div class="flex shrink-0 flex-col items-end gap-1">
                        <Button
                          variant="secondary"
                          disabled={!canInstall() || isInstalling()}
                          title={canInstall() ? undefined : "Install from the provider’s website, then use Add custom agent."}
                          onClick={() => void handleInstallRegistry(agent)}
                        >
                          {canInstall() ? (isInstalling() ? "Installing…" : "Install") : "Manual setup"}
                        </Button>
                        <Show when={isInstalling()}>
                          <progress
                            class="h-1 w-20 accent-primary"
                            aria-label={`Installing ${agent.name}`}
                            value={props.installProgress?.(agent.id)?.progress}
                            max="100"
                          />
                          <span class="max-w-28 truncate text-[10px] text-muted-foreground">
                            {props.installProgress?.(agent.id)?.message ?? "Downloading…"}
                          </span>
                        </Show>
                      </div>
                    </div>
                  );
                }}
              </For>
            </div>
          </Match>
        </SolidSwitch>

        <div class="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-[11px] text-muted-foreground">
          <a
            href={ACP_DOCS_URL}
            target="_blank"
            rel="noreferrer"
            class="inline-flex items-center gap-1 hover:text-foreground"
          >
            <span>Powered by ACP</span>
            <Icon name="external-link" class="size-3" />
          </a>
          <button
            type="button"
            onClick={() => openDialog("json", null)}
            class="inline-flex items-center gap-1 font-mono hover:text-foreground"
          >
            <span>Edit acp.json</span>
          </button>
        </div>
      </DashboardSurfaceSection>

      <AcpAgentDialog
        open={dialogOpen()}
        initialTab={dialogTab()}
        initialAgent={editingAgent()}
        acpJson={props.acpJson}
        onClose={() => setDialogOpen(false)}
        onTestConnection={props.onTestCustomAgent}
        onSaveAgent={handleSaveCustom}
        onSaveJson={props.onSaveAcpJson}
      />
    </DashboardSurfaceSection>
  );
}
