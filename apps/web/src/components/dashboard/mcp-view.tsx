/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { For, Match, Show, Switch, createResource, createSignal, onCleanup, onMount } from "solid-js";
import { toast } from "somoto";

import { Button } from "@/components/ui/button";
import { mainBridge } from "@/lib/ipc";
import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import { Icon } from "@/components/ui/icon";
import { Switch as Toggle, SwitchControl, SwitchInput, SwitchThumb } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  AGENT_ICONS,
  applyMcp,
  fetchCliStatus,
  fetchMcpStatus,
  installCli,
  uninstallCli,
  type AgentId,
  type McpAgentStatus,
} from "@/lib/mcp";
import { byokOnly } from "@/lib/byok-mode";
import { copyLegacyMcpConfiguration, invokeLegacyMain, isLegacyDesktop, legacyCutoverBuild } from "@/lib/desktop";
import type { McpApplyResult, McpStatus } from "@desktop-host/main-channels";
import { isDesktop } from "@/projects";
import { client } from "@/agent-chat/connection";
import { ensureConnected } from "@/agent-chat/store";
import { DashboardChatAgentsSection, DEFAULT_ACP_REGISTRY_AGENTS } from "./agents-view";

import {
  DashboardDividedStack,
  DashboardInfoActionRow,
  DashboardScrollView,
  DashboardSurfaceCard,
  DashboardSurfaceSection,
  DashboardTitledSection,
} from "./shared";

const MCP_DOCS_URL = "https://modelcontextprotocol.io/docs/2026-07-28/develop/connect-local-servers";

async function fetchDashboardMcpStatus(): Promise<McpStatus | null> {
  if (!isLegacyDesktop()) return fetchMcpStatus();
  const core = window.__LEGACY__?.core;
  if (!core) return null;
  const reply = await invokeLegacyMain(core, crypto.randomUUID(), "mcp:status", { interactive: true });
  if (!reply.ok) throw new Error(reply.error);
  return reply.data as McpStatus;
}

// --- Agents ------------------------------------------------------------------

type AgentRowProps = {
  agent: McpAgentStatus;
  /** The state the switch is moving to while a write is in flight. */
  pending: boolean | undefined;
  onChange: (connected: boolean) => void;
};

function AgentRow(props: AgentRowProps) {
  const checked = () => props.pending ?? props.agent.connected;

  return (
    <DashboardInfoActionRow
      layout="inline"
      leadingSize="sm"
      title={props.agent.label}
      description={isLegacyDesktop() ? props.agent.unavailable ?? undefined : undefined}
      leading={<Icon name={AGENT_ICONS[props.agent.id]} class="text-foreground" />}
      action={
        <Toggle
          checked={checked()}
          disabled={props.pending !== undefined || (isLegacyDesktop() && !checked() && !!props.agent.unavailable)}
          onChange={props.onChange}
          class="flex shrink-0 items-center"
        >
          <SwitchInput aria-label={`Connect ${props.agent.label}`} />
          <SwitchControl variant="compact">
            <SwitchThumb variant="compact" />
          </SwitchControl>
        </Toggle>
      }
    />
  );
}

function DashboardAgentsSection() {
  const [status, { refetch }] = createResource(fetchDashboardMcpStatus);
  const [pending, setPending] = createSignal<Partial<Record<AgentId, boolean>>>({});

  const [migration] = createResource(async () => {
    const core = window.__LEGACY__?.core;
    if (!legacyCutoverBuild || !isLegacyDesktop() || !core) return false;
    const reply = await invokeLegacyMain(core, crypto.randomUUID(), "migration:mcp-agents", null);
    return reply.ok && Array.isArray(reply.data) && reply.data.length > 0;
  });
  const [migrating, setMigrating] = createSignal(false);

  const migrate = async () => {
    const core = window.__LEGACY__?.core;
    if (!core || migrating()) return;
    setMigrating(true);
    try {
      const reply = await invokeLegacyMain(core, crypto.randomUUID(), "migration:mcp-apply", null);
      if (!reply.ok) throw new Error();
      const result = reply.data as McpApplyResult | null;
      if (result?.failures.length) {
        toast.error("Some Electron registrations were skipped", {
          description: result.failures.map((failure) => labelOf(failure.id)).join(", "),
        });
      }
      await refetch();
    } catch {
      toast.error("Could not migrate Electron MCP connections");
    } finally {
      setMigrating(false);
    }
  };

  const labelOf = (id: AgentId) => status()?.agents.find((agent) => agent.id === id)?.label ?? id;

  /** Every agent not yet connected. */
  const connectable = () => (status()?.agents ?? []).filter((agent) => !agent.connected && (!isLegacyDesktop() || !agent.unavailable));

  /**
   * Writes the change straight into the agents' configs — a switch is not a
   * draft. Whatever fails snaps back, with the reason in a toast.
   */
  const apply = async (add: AgentId[], remove: AgentId[]) => {
    if (add.length + remove.length === 0) return;
    setPending((current) => ({
      ...current,
      ...Object.fromEntries(add.map((id) => [id, true])),
      ...Object.fromEntries(remove.map((id) => [id, false])),
    }));
    try {
      const result = await applyMcp({ add, remove });
      const changed = result.added.length + result.removed.length;
      if (result.failures.length > 0) {
        toast.error(changed > 0 ? "Some agents could not be updated" : "Agents could not be updated", {
          description: result.failures.map((failure) => `${labelOf(failure.id)}: ${failure.error}`).join("\n"),
        });
      }
    } catch (e) {
      toast.error("Could not update the agents", { description: (e as Error).message });
    } finally {
      await refetch();
      setPending((current) => {
        const next = { ...current };
        for (const id of [...add, ...remove]) delete next[id];
        return next;
      });
    }
  };

  const setConnected = (agent: McpAgentStatus, connected: boolean) =>
    apply(connected ? [agent.id] : [], connected ? [] : [agent.id]);

  const enableAll = () => apply(connectable().map((agent) => agent.id), []);

  return (
    <DashboardTitledSection
      title="MCP connections"
      description="Connect to Orbital Studio’s MCP server to create and edit videos with your agents."
      action={
        <Button variant="link" class="h-4" disabled={connectable().length === 0} onClick={enableAll}>
          Enable all
        </Button>
      }
    >
      <DashboardSurfaceCard class="flex flex-col gap-3">
        <Show when={migration()}>
          <Button variant="secondary" disabled={migrating()} onClick={() => void migrate()}>
            Migrate Electron connections
          </Button>
        </Show>
        <Show
          when={status()}
          fallback={<p class="text-xs text-muted-foreground">Checking agents...</p>}
        >
          {(current) => (
            <DashboardDividedStack>
              <For each={current().agents}>
                {(agent) => (
                  <AgentRow
                    agent={agent}
                    pending={pending()[agent.id]}
                    onChange={(connected) => void setConnected(agent, connected)}
                  />
                )}
              </For>
            </DashboardDividedStack>
          )}
        </Show>
      </DashboardSurfaceCard>
    </DashboardTitledSection>
  );
}

// --- MCP server --------------------------------------------------------------

const COPIED_LABEL_MS = 2000;

function DashboardMcpServerSection() {
  const [status] = createResource(() => !isLegacyDesktop(), fetchMcpStatus);
  const [copied, setCopied] = createSignal(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(copiedTimer));

  const copy = async () => {
    const url = status()?.url;
    try {
      if (isLegacyDesktop()) await copyLegacyMcpConfiguration();
      else if (url) await navigator.clipboard.writeText(url);
      else return;
      // The button itself says so for a moment, then goes back to its label.
      setCopied(true);
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => setCopied(false), COPIED_LABEL_MS);
    } catch (e) {
      toast.error("Failed to copy", { description: (e as Error).message });
    }
  };

  return (
    <DashboardTitledSection title="MCP Server">
      <DashboardSurfaceCard class="flex flex-col gap-3">
        <DashboardInfoActionRow
          layout="inline"
          leadingSize="sm"
          title="Orbital Studio MCP"
          leading={<Icon name="ai-mcp-cli" class="text-foreground" />}
          description={isLegacyDesktop() ? "Connect an agent that supports local MCP commands." : "Connect any other agent that supports MCP over Streamable HTTP."}
          action={
            <div class="flex shrink-0 items-center gap-2">
              <Show when={!isLegacyDesktop()}>
                <div class="flex h-7 w-41 items-center rounded-md bg-input px-2">
                  <span class="min-w-0 flex-1 truncate text-xs text-foreground">{status()?.url ?? "..."}</span>
                </div>
              </Show>
              <Show when={isLegacyDesktop() && byokOnly()}>
                <Button variant="secondary" onClick={() => {
                  void copyLegacyMcpConfiguration(true).then(
                    () => toast.success("Private BYOK configuration copied"),
                    (error: Error) => toast.error("Failed to copy", { description: error.message }),
                  );
                }}>
                  Copy BYOK config
                </Button>
              </Show>
              <Button variant="secondary" disabled={!isLegacyDesktop() && !status()} onClick={copy}>
                {copied() ? "Copied!" : isLegacyDesktop() ? "Copy config" : "Copy URL"}
              </Button>
            </div>
          }
        />
      </DashboardSurfaceCard>
      <p class="px-2 pt-3 text-xs text-muted-foreground">
        <span>Available locally while Orbital Studio is running. </span>
        <a href={MCP_DOCS_URL} target="_blank" class="text-primary-ink hover:underline">
          What is MCP?
        </a>
      </p>
    </DashboardTitledSection>
  );
}

// --- CLI ---------------------------------------------------------------------

function DashboardCliSection() {
  const [status, { refetch }] = createResource(fetchCliStatus);
  const [busy, setBusy] = createSignal(false);

  const handleInstall = async () => {
    setBusy(true);
    try {
      const result = await installCli();
      if (result.status === "installed") {
        toast("CLI installed", {
          description: isLegacyDesktop() ? "Run ~/.local/bin/diffusion --help in a terminal." : "Run diffusion --help in a terminal to get started.",
        });
      }
      if (result.status === "error") {
        toast.error("Could not install the CLI", { description: result.error });
      }
    } catch (e) {
      toast.error("Could not install the CLI", { description: (e as Error).message });
    } finally {
      setBusy(false);
      void refetch();
    }
  };

  const handleUninstall = async () => {
    setBusy(true);
    try {
      const result = await uninstallCli();
      if (result.status === "removed") toast("CLI uninstalled");
      if (result.status === "error") toast.error("Could not uninstall the CLI", { description: result.error });
    } catch (e) {
      toast.error("Could not uninstall the CLI", { description: (e as Error).message });
    } finally {
      setBusy(false);
      void refetch();
    }
  };

  return (
    <DashboardSurfaceSection
      title="CLI"
      description="Give agents access to Orbital Studio through terminal commands."
    >
      <DashboardInfoActionRow
        layout="inline"
        leadingSize="sm"
        title="Orbital Studio CLI"
        leading={<Icon name="dapi-cli" class="text-foreground" />}
        description="Orbital Studio’s command-line tool for accessing its media tools and managing projects."
        action={
          <Switch>
            <Match when={!status()}>
              <Button variant="secondary" disabled>
                Install
              </Button>
            </Match>
            <Match when={status()?.installed && status()?.managed}>
              <Tooltip>
                <TooltipTrigger as={Button} variant="secondary" disabled={busy()} onClick={handleUninstall}>
                  Uninstall
                </TooltipTrigger>
                <TooltipContent>Installed at {status()?.path}</TooltipContent>
              </Tooltip>
            </Match>
            <Match when={status()?.installed}>
              <Tooltip>
                <TooltipTrigger as={Button} variant="on">
                  Installed
                </TooltipTrigger>
                <TooltipContent>Found at {status()?.path}. Not a link, so it is left alone.</TooltipContent>
              </Tooltip>
            </Match>
            <Match when={true}>
              <Button variant="secondary" disabled={busy() || (isLegacyDesktop() && !status()?.available)} onClick={handleInstall}>
                Install
              </Button>
            </Match>
          </Switch>
        }
      />
    </DashboardSurfaceSection>
  );
}

export function DashboardMcpView(props: { localOnly?: boolean }) {
  const [installProgress, setInstallProgress] = createSignal<Record<string, { message: string; progress?: number }>>({});
  const [installedAcp, { refetch: refetchInstalledAcp }] = createResource(() =>
    isDesktop() ? mainBridge.call(MAIN_CHANNELS.ACP_INSTALLED, undefined) : Promise.resolve([]),
  );
  onMount(() => {
    const stop = mainBridge.handle(MAIN_CHANNELS.ACP_INSTALL_PROGRESS, (event) => {
      setInstallProgress((current) => {
        const next = { ...current };
        if (event.status === "failed") delete next[event.id];
        else next[event.id] = { message: event.message, progress: event.progress };
        return next;
      });
    });
    onCleanup(stop);
  });
  const registryAgents = () =>
    DEFAULT_ACP_REGISTRY_AGENTS.map((agent) => ({
      ...agent,
      installed: installedAcp()?.some((installed) => installed.id === agent.id) ?? agent.installed,
    }));

  const installRegistryAgent = async (agent: import("./acp-agent-dialog").AcpRegistryAgent) => {
    if (!agent.packageName || !agent.command) {
      throw new Error(`${agent.name} does not have an automated installer yet.`);
    }
    await mainBridge.call(MAIN_CHANNELS.ACP_INSTALL, {
      id: agent.id,
      name: agent.name,
      version: agent.version,
      packageName: agent.packageName,
      command: agent.command,
      args: agent.args,
      env: agent.env,
    });
    await Promise.resolve(refetchInstalledAcp()).catch(() => undefined);
    ensureConnected();
    if (client.state === "open") {
      await client.request("harnesses.list", { refresh: "force" }).catch(() => undefined);
    }
  };

  return (
    <DashboardScrollView>
      <Show
        when={isDesktop()}
        fallback={
          <DashboardSurfaceSection title="MCP & CLI">
            <p class="text-xs text-muted-foreground">
              Connecting coding agents and installing the command line tool is available in the desktop app.
            </p>
          </DashboardSurfaceSection>
        }
      >
        <Show when={!props.localOnly}>
          <DashboardChatAgentsSection
            registryAgents={registryAgents()}
            installProgress={(id) => installProgress()[id]}
            onInstallRegistryAgent={installRegistryAgent}
          />
          <DashboardAgentsSection />
        </Show>
        <DashboardMcpServerSection />
        <Show when={!props.localOnly}>
          <DashboardCliSection />
        </Show>
      </Show>
    </DashboardScrollView>
  );
}
