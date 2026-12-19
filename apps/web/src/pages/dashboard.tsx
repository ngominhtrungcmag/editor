/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useSearchParams } from "@solidjs/router";
import { Match, Show, Switch, createEffect, createMemo, createResource, createSignal, onMount } from "solid-js";
import { byokOnly } from "@/lib/byok-mode";

import { DashboardAccountView } from "@/components/dashboard/account-view";
import { DashboardAiCreditsView } from "@/components/dashboard/ai-credits-view";
import { DashboardBillingView } from "@/components/dashboard/billing-view";
import { DashboardSidebarCollections } from "@/components/dashboard/collections-nav";
import { DashboardGetDesktopApp } from "@/components/dashboard/get-desktop-app";
import { DashboardHelpView } from "@/components/dashboard/help-view";
import { DashboardHomeView } from "@/components/dashboard/home-view";
import { DashboardAgentsView } from "@/components/dashboard/agents-view";
import { DashboardMcpView } from "@/components/dashboard/mcp-view";
import { DashboardProjectsView } from "@/components/dashboard/projects-view";
import { DashboardSettingsView } from "@/components/dashboard/settings-view";
import { DashboardSignInRequired } from "@/components/dashboard/tauri-guest";
import {
  DashboardShell,
  DashboardSidebarConnectCard,
  DashboardSidebarItem,
  DashboardSidebarNav,
  DashboardSidebarSection,
  DashboardSidebarUser,
} from "@/components/dashboard/sidebar";
import { connectedAgents, fetchMcpStatus } from "@/lib/mcp";
import { tauriGuestDashboardView } from "@/lib/tauri-desktop";
import {
  isDesktop,
  listCollections,
  projectsRevision,
  type CollectionRecord,
} from "@/projects";

import type { DashboardView, ProjectScope } from "@/components/dashboard/types";

const DASHBOARD_VIEWS: readonly DashboardView[] = [
  "home",
  "projects",
  "drafts",
  "templates",
  "ai-credits",
  "billing",
  "account",
  "settings",
  "agents",
  "mcp",
  "preferences",
  "help",
];

/** The views reached through the settings navigation, not the dashboard one. */
const SETTINGS_VIEWS: readonly DashboardView[] = [
  "account",
  "settings",
  "agents",
  "mcp",
  "ai-credits",
  "billing",
  "help",
];

function parseView(value: string | string[] | undefined): DashboardView {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === "agents" && !window.desktop) return "settings";
  return DASHBOARD_VIEWS.find((v) => v === raw) ?? "home";
}

function isSettingsView(view: DashboardView | null): boolean {
  return view === null || SETTINGS_VIEWS.includes(view);
}

export function DashboardPage(props: { localOnly?: boolean }) {
  const [params, setParams] = useSearchParams();

  // A cold link can open General, but access to the vault or MCP settings
  // requires deliberate navigation in this dashboard session.
  const [requestedView, setRequestedView] = createSignal<DashboardView>();
  const view = () => props.localOnly ? tauriGuestDashboardView(params.dashboard, requestedView() === "mcp") : parseView(params.dashboard);
  const setView = (next: DashboardView) => {
    setRequestedView(next);
    setParams({ dashboard: next, collection: undefined }, { replace: true });
  };

  // The projects view lists one collection's projects when the URL names it.
  const [collections] = createResource(projectsRevision, () => listCollections(), { initialValue: [] });
  const collectionId = (): string | null => {
    const raw = params.collection;
    return (Array.isArray(raw) ? raw[0] : raw) || null;
  };
  const openCollection = (collection: CollectionRecord) =>
    setParams({ dashboard: "projects", collection: collection.id }, { replace: true });

  const projectScope = createMemo((): ProjectScope => {
    if (view() === "drafts") return { kind: "drafts" };
    const collection = (collections.error ? [] : collections()).find((c) => c.id === collectionId());
    return collection ? { kind: "collection", collection } : { kind: "all" };
  });

  // A collection deleted (or never there) leaves the URL naming nothing: back to all.
  createEffect(() => {
    if (collections.loading || collections.error || !collectionId() || (props.localOnly && view() !== "projects")) return;
    if (!collections().some((c) => c.id === collectionId())) setView("projects");
  });

  // Which navigation the sidebar shows. Landing on a settings view (deep link,
  // reload) opens the settings navigation; the user row opens it by itself.
  const [settingsNavOpen, setSettingsNavOpen] = createSignal(isSettingsView(view()));

  createEffect(() => {
    if (isSettingsView(view())) {
      setSettingsNavOpen(true);
    }
  });

  const openProfile = () => {
    setSettingsNavOpen(true);
    setView(props.localOnly ? "settings" : "account");
  };
  const openAgentSetup = () => {
    setSettingsNavOpen(true);
    setView("mcp");
  };

  onMount(() => {
    if (!props.localOnly) void fetchMcpStatus().catch(() => {});
  });

  const showConnectCard = () => props.localOnly || (isDesktop() && connectedAgents() === 0);

  const backToDashboard = () => {
    setSettingsNavOpen(false);
    if (isSettingsView(view())) setView("home");
  };

  return (
    <DashboardShell settingsNav={settingsNavOpen()} sidebar={
      <>
        <DashboardSidebarNav
          footer={
            <Show when={!settingsNavOpen() && showConnectCard()}>
              <DashboardSidebarConnectCard onInstall={openAgentSetup} />
            </Show>
          }
        >
          <Show
            when={settingsNavOpen()}
            fallback={
              <>
                <DashboardSidebarSection>
                  <DashboardSidebarItem active={view() === "home"} onClick={() => setView("home")} icon="home" label="Home" />
                </DashboardSidebarSection>
                <DashboardSidebarSection title="Projects">
                  <DashboardSidebarItem active={projectScope().kind === "all" && view() === "projects"} onClick={() => setView("projects")} icon="view-grid" label="All" />
                  <DashboardSidebarItem active={view() === "drafts"} onClick={() => setView("drafts")} icon="navigation.folder" label="Drafts" />
                  <DashboardSidebarCollections
                    collections={collections.error ? [] : collections()}
                    activeId={view() === "projects" ? collectionId() : null}
                    onOpen={openCollection}
                  />
                </DashboardSidebarSection>
              </>
            }
          >
            <DashboardSidebarSection>
              <DashboardSidebarItem onClick={backToDashboard} icon="arrow-left" label="Back to dashboard" />
            </DashboardSidebarSection>
            <DashboardSidebarSection title="Settings">
              <DashboardSidebarItem active={view() === "account"} onClick={() => setView("account")} icon="user" label="Account" />
              <DashboardSidebarItem active={view() === "settings"} onClick={() => setView("settings")} icon="settings" label="General" />
              <Show when={!!window.desktop}>
                <DashboardSidebarItem active={view() === "agents"} onClick={() => setView("agents")} icon="ai-generate" label="Agents" />
              </Show>
              <DashboardSidebarItem active={view() === "mcp"} onClick={() => setView("mcp")} icon="ai-mcp-cli" label="MCP & CLI" />
              <Show when={!byokOnly()}>
                <DashboardSidebarItem active={view() === "ai-credits"} onClick={() => setView("ai-credits")} icon="ai-credits" label="AI credits" />
              </Show>
              <DashboardSidebarItem active={view() === "billing"} onClick={() => setView("billing")} icon="billing" label="Billing" />
              <DashboardSidebarItem active={view() === "help"} onClick={() => setView("help")} icon="help" label="Help" />
            </DashboardSidebarSection>
          </Show>
        </DashboardSidebarNav>
        <Show when={!settingsNavOpen()}>
          <DashboardSidebarUser localOnly={props.localOnly} onClick={openProfile} />
        </Show>
      </>
    }>
        <Switch>
          <Match when={view() === null}>
            <DashboardSignInRequired onOpenProjects={() => {
              setSettingsNavOpen(false);
              setView("projects");
            }} />
          </Match>
          <Match when={view() === "home"}>
            <DashboardHomeView localOnly={props.localOnly} />
          </Match>
          <Match when={view() === "projects" || view() === "drafts"}>
            <DashboardProjectsView scope={projectScope()} />
          </Match>
          <Match when={view() === "ai-credits" && !byokOnly()}>
            <DashboardAiCreditsView />
          </Match>
          <Match when={view() === "billing"}>
            <DashboardBillingView />
          </Match>
          <Match when={view() === "account"}>
            <DashboardAccountView />
          </Match>
          <Match when={view() === "settings"}>
            <DashboardSettingsView providersRequested={requestedView() === "settings"} />
          </Match>
          <Match when={view() === "agents"}>
            <DashboardAgentsView />
          </Match>
          <Match when={view() === "mcp"}>
            <DashboardMcpView localOnly={props.localOnly} />
          </Match>
          <Match when={view() === "help"}>
            <DashboardHelpView />
          </Match>
        </Switch>
        <DashboardGetDesktopApp />
    </DashboardShell>
  );
}
