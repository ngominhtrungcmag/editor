/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { MAIN_CHANNELS } from "@desktop/main-channels";
import { BYOK_PROVIDER_IDS, byokCatalog } from "@diffusionstudio/dapi";
import { For, Match, Show, Switch, createResource, createSignal } from "solid-js";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Switch as Toggle, SwitchControl, SwitchInput, SwitchThumb } from "@/components/ui/switch";
import { TextField, TextFieldInput, TextFieldLabel } from "@/components/ui/text-field";
import { mainBridge } from "@/lib/ipc";

import { DashboardDividedStack, DashboardInfoActionRow, DashboardSurfaceSection } from "./shared";

import type { CredentialStatus } from "@desktop/main-channels";
import type { ByokJobView, ByokProvider } from "@diffusionstudio/dapi";
import { folderName } from "@/lib/byok";

type AgentStatus = { supported: boolean; listening: boolean };
type LastTest = { text: string; error: boolean; at: string };

const TEST_RESULTS = {
  valid: "The key is valid.",
  invalid: "The key was rejected by the provider.",
  unavailable: "Can't be verified without a paid request.",
} as const;

function ProviderRow(props: {
  provider: ByokProvider;
  status: CredentialStatus;
  agent?: AgentStatus;
  lastTest?: LastTest;
  onTested(test: LastTest): void;
  onChanged(): void;
}) {
  const { displayName, model } = { displayName: byokCatalog[props.provider].displayName, model: byokCatalog[props.provider].model };
  const summary = () => props.status.providers.find((entry) => entry.provider === props.provider);
  const [busy, setBusy] = createSignal(false);
  const [message, setMessage] = createSignal<{ text: string; error?: boolean }>();
  const [confirmRemove, setConfirmRemove] = createSignal(false);
  let keyInput!: HTMLInputElement;

  /** Runs one credential call; main's errors never carry the key. */
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setMessage(undefined);
    try {
      await run();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "The request failed.", error: true });
    } finally {
      setBusy(false);
      props.onChanged();
    }
  };

  const save = () => {
    // The key lives only in the field: it is sent once and the field cleared at once.
    const key = keyInput.value;
    keyInput.value = "";
    if (!key) return;
    // Focus once act() has re-enabled the field; a disabled input can't take it.
    void act(async () => {
      await mainBridge.call(MAIN_CHANNELS.CREDENTIALS_SAVE, { provider: props.provider, key });
      setMessage({ text: `${displayName} key saved.` });
    }).then(() => keyInput.focus());
  };

  const test = () =>
    act(async () => {
      const { result } = await mainBridge.call(MAIN_CHANNELS.CREDENTIALS_TEST, { provider: props.provider });
      props.onTested({ text: TEST_RESULTS[result], error: result === "invalid", at: new Date().toLocaleString() });
    });

  const remove = () => {
    setConfirmRemove(false);
    void act(async () => {
      await mainBridge.call(MAIN_CHANNELS.CREDENTIALS_REMOVE, { provider: props.provider });
      setMessage({ text: `${displayName} key removed.` });
    }).then(() => keyInput.focus());
  };

  return (
    <div class="flex flex-col gap-3">
      <DashboardInfoActionRow
        layout="inline"
        title={displayName}
        description={
          <>
            {model.displayName} · {model.capability}
            <br />
            <Show when={summary()} fallback="Not configured">
              {(entry) => <>Saved {entry().masked} · {entry().enabled ? "Enabled" : "Disabled"}</>}
            </Show>
          </>
        }
        action={
          <Show when={summary()}>
            {(entry) => (
              <Toggle
                checked={entry().enabled}
                disabled={busy()}
                onChange={(enabled) =>
                  act(() => mainBridge.call(MAIN_CHANNELS.CREDENTIALS_ENABLE, { provider: props.provider, enabled }))
                }
                class="flex shrink-0 items-center"
              >
                <SwitchInput aria-label={`Enable ${displayName}`} />
                <SwitchControl variant="compact">
                  <SwitchThumb variant="compact" />
                </SwitchControl>
              </Toggle>
            )}
          </Show>
        }
      />
      <form
        class="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <TextField class="min-w-0 flex-1">
          <TextFieldLabel uiSize="compact" class="text-muted-foreground">
            {summary() ? "Replace API key" : "API key"}
          </TextFieldLabel>
          <TextFieldInput
            ref={keyInput}
            uiSize="compact"
            type="password"
            autocomplete="off"
            spellcheck={false}
            disabled={!props.status.storageAvailable || busy()}
            onKeyDown={(event) => event.stopPropagation()}
            onKeyUp={(event) => event.stopPropagation()}
          />
        </TextField>
        <Button type="submit" variant="secondary" disabled={!props.status.storageAvailable || busy()}>
          Save
        </Button>
      </form>
      <Show when={summary()}>
        {(entry) => (
          <div class="flex flex-col gap-3">
            <DashboardInfoActionRow
              layout="inline"
              title="Allow CLI and MCP agents"
              description={
                props.agent && !props.agent.supported
                  ? "Agents can use BYOK only on macOS in this release"
                  : "Agents run jobs through the macOS private socket; they never see the key."
              }
              action={
                <Toggle
                  checked={props.status.allowLocalAgents[props.provider]}
                  disabled={busy() || !entry().enabled || props.agent?.supported === false}
                  onChange={(allowed) =>
                    act(() => mainBridge.call(MAIN_CHANNELS.CREDENTIALS_AGENT_ACCESS, { provider: props.provider, allowed }))
                  }
                  class="flex shrink-0 items-center"
                >
                  <SwitchInput aria-label={`Allow CLI and MCP agents to use ${displayName}`} />
                  <SwitchControl variant="compact">
                    <SwitchThumb variant="compact" />
                  </SwitchControl>
                </Toggle>
              }
            />
            <Show when={props.agent?.supported && !props.agent.listening}>
              <p role="alert" class="text-xs text-destructive">
                The private socket for agents is not running, so agents can't reach BYOK. Restart the app to fix it.
              </p>
            </Show>
            <div class="flex gap-2">
              <Button variant="secondary" disabled={busy()} onClick={test}>
                Test connection
              </Button>
              <Button variant="secondary" disabled={busy()} onClick={() => setConfirmRemove(true)}>
                Remove
              </Button>
            </div>
          </div>
        )}
      </Show>
      <Show when={props.lastTest}>
        {(test) => (
          <p class={test().error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
            Last test: {test().text} ({test().at})
          </p>
        )}
      </Show>
      <div aria-live="polite">
        <Show when={message()}>
          {(note) => <p class={note().error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{note().text}</p>}
        </Show>
      </div>
      <AlertDialog open={confirmRemove()} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {displayName} key</AlertDialogTitle>
            <AlertDialogDescription>The saved key is deleted from this device. You can add it again later.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="secondary" onClick={() => setConfirmRemove(false)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={remove}>
              Remove
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** This session's jobs: provider, model, state, the project they save to, and what went wrong. */
function JobsList() {
  const [jobs, { refetch }] = createResource(() => mainBridge.call(MAIN_CHANNELS.BYOK_JOBS, undefined));
  const state = (job: ByokJobView) =>
    job.pendingProject ? `Waiting for ${folderName(job.pendingProject)} to be reopened` : job.status === "succeeded" ? "Imported" : job.status;
  return (
    <div class="flex flex-col gap-2">
      <DashboardInfoActionRow
        layout="inline"
        title="This session's BYOK jobs"
        description="Jobs from this editor since the app started."
        action={
          <Button variant="secondary" disabled={jobs.loading} onClick={() => void refetch()}>
            Refresh
          </Button>
        }
      />
      <Show when={jobs.error}>
        <p role="alert" class="text-xs text-destructive">Could not load jobs.</p>
      </Show>
      <Show when={!jobs.error && jobs.latest?.length === 0}>
        <p class="text-xs text-muted-foreground">No BYOK jobs yet this session.</p>
      </Show>
      <ul class="flex flex-col gap-2">
        <For each={jobs.latest}>
          {(job) => (
            <li class="text-xs text-muted-foreground">
              {byokCatalog[job.provider].displayName} · {job.model} · {state(job)}
              <Show when={job.projectDir}>
                {(dir) => (
                  <>
                    {" "}
                    · <span title={dir()}>{folderName(dir())}</span>
                  </>
                )}
              </Show>
              {" "}· {new Date(job.createdAt).toLocaleString()}
              <Show when={job.error}>{(error) => <span class="text-destructive"> · {error().message}</span>}</Show>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}

/** Bring-your-own-key providers: keys are kept by the desktop app and only masked summaries reach here. */
export function DashboardAiProvidersSection() {
  const [status, { refetch }] = createResource(() => (window.desktop ? mainBridge.call(MAIN_CHANNELS.CREDENTIALS_STATUS, undefined) : null));
  const [agent] = createResource(() => (window.desktop ? mainBridge.call(MAIN_CHANNELS.BYOK_AGENT_STATUS, undefined).catch(() => undefined) : undefined));
  // Kept here so the last result outlives the row's refetches.
  const [tests, setTests] = createSignal<Partial<Record<ByokProvider, LastTest>>>({});

  return (
    <DashboardSurfaceSection title="AI Providers">
      <Switch>
        <Match when={!window.desktop}>
          <p class="text-xs text-muted-foreground">Using your own provider keys needs the Diffusion Studio desktop app.</p>
        </Match>
        <Match when={status.error}>
          <p role="alert" class="text-xs text-destructive">Could not load provider settings.</p>
        </Match>
        <Match when={status.latest}>
          {(current) => (
            <DashboardDividedStack>
              <Show when={!current().storageAvailable}>
                <p role="alert" class="text-xs text-muted-foreground">
                  Secure storage is not available on this device, so keys can't be saved.
                </p>
              </Show>
              <For each={BYOK_PROVIDER_IDS}>
                {(provider) => (
                  <ProviderRow
                    provider={provider}
                    status={current()}
                    agent={agent()}
                    lastTest={tests()[provider]}
                    onTested={(test) => setTests((prev) => ({ ...prev, [provider]: test }))}
                    onChanged={() => void refetch()}
                  />
                )}
              </For>
              <JobsList />
            </DashboardDividedStack>
          )}
        </Match>
        <Match when={status.loading}>
          <p class="text-xs text-muted-foreground">Loading...</p>
        </Match>
      </Switch>
    </DashboardSurfaceSection>
  );
}
