/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { For, Show, createSignal, onMount } from "solid-js";
import type { HarnessId, HarnessInfo } from "@diffusionstudio/agent-chat";

import { client } from "@/agent-chat/connection";
import { harnessIcon } from "@/agent-chat/model-picker";
import { chatState, ensureConnected } from "@/agent-chat/store";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Switch, SwitchControl, SwitchInput, SwitchThumb } from "@/components/ui/switch";

import { DashboardDividedStack, DashboardInfoActionRow, DashboardScrollView, DashboardSurfaceSection } from "./shared";

const commands: Record<Exclude<HarnessId, "local">, string> = {
  claude: "claude",
  codex: "codex",
  antigravity: "agy or antigravity",
  opencode2: "opencode2 or opencode (version 2)",
  pi: "pi",
};

function description(agent: HarnessInfo) {
  if (agent.status === "not-installed" && agent.id !== "local") {
    return `Install the ${agent.label} CLI, add ${commands[agent.id]} to PATH, then refresh.`;
  }
  if (agent.status === "disabled") return "Disabled · Enable to check installation";
  return ["Chat", "CLI", agent.version, agent.detail ?? (agent.status === "ready" ? "Ready" : agent.status)].filter(Boolean).join(" · ");
}

export function DashboardAgentsView() {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  onMount(ensureConnected);
  const agents = () => chatState.harnesses.filter((agent) => agent.id !== "local");
  const checking = () => !agents().length || agents().some((agent) => agent.status === "checking");
  const groups = [
    { title: "Installed", rows: () => agents().filter((agent) => ["ready", "signed-out", "error"].includes(agent.status)) },
    { title: "Available to install", rows: () => agents().filter((agent) => agent.status === "not-installed") },
    { title: "Disabled", rows: () => agents().filter((agent) => agent.status === "disabled") },
  ];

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

  return (
    <DashboardScrollView>
      <DashboardInfoActionRow
        title="Agents"
        description="Choose which agents can start turns in chat. Existing chats stay available. Manage external connections in MCP & CLI."
        action={
          <Button variant="secondary" disabled={busy() || chatState.connection !== "open" || checking()}
            onClick={() => void update(() => client.request("harnesses.list", { refresh: "force" }))}>
            {busy() ? "Updating…" : "Refresh"}
          </Button>
        }
      />
      <Show when={error()}><p role="alert" class="text-xs text-destructive">{error()}</p></Show>
      <Show when={chatState.connection !== "open" || checking()}>
        <p role="status" class="text-xs text-muted-foreground">
          {chatState.connection === "open" ? "Checking agents…" : "Connecting to the agent host…"}
        </p>
      </Show>
      <For each={groups}>
        {(group) => (
          <Show when={group.rows().length}>
            <DashboardSurfaceSection title={group.title}>
              <DashboardDividedStack>
                <For each={group.rows()}>
                  {(agent) => (
                    <DashboardInfoActionRow
                      layout="inline"
                      title={agent.label}
                      leading={<Icon name={harnessIcon(agent.id)} class="size-5" />}
                      description={description(agent)}
                      action={
                        <Show when={agent.status !== "not-installed"}>
                          <Switch
                            checked={agent.status !== "disabled"}
                            disabled={busy() || chatState.connection !== "open"}
                            onChange={(enabled) => void update(() => client.request("harnesses.enable", { id: agent.id, enabled }))}
                          >
                            <SwitchInput aria-label={`Enable ${agent.label}`} />
                            <SwitchControl variant="compact"><SwitchThumb variant="compact" /></SwitchControl>
                          </Switch>
                        </Show>
                      }
                    />
                  )}
                </For>
              </DashboardDividedStack>
            </DashboardSurfaceSection>
          </Show>
        )}
      </For>
    </DashboardScrollView>
  );
}
