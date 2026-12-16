/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { MAIN_CHANNELS } from "@desktop/main-channels";
import { BYOK_PROVIDER_IDS, byokCatalog } from "@diffusionstudio/dapi";
import { For, Match, Show, Switch, createEffect, createResource, createSignal, on, onMount } from "solid-js";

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
import { appleStatus, appleStatusFailed, refreshAppleAi } from "@/lib/apple-ai";
import { mainBridge } from "@/lib/ipc";
import { isTauriDesktop, saveTauriCredential } from "@/lib/tauri-desktop";

import { DashboardDividedStack, DashboardInfoActionRow, DashboardSurfaceSection } from "./shared";

import type { AppleStatus } from "@/lib/apple-ai";
import type { CredentialStatus } from "@desktop/main-channels";
import type { ByokJobView, ByokProvider } from "@diffusionstudio/dapi";
import { folderName, refreshByokEnabled } from "@/lib/byok";

type AgentStatus = { supported: boolean; listening: boolean };
type LastTest = { text: string; error: boolean; at: string };

const TEST_RESULTS = {
  valid: "The key is valid.",
  invalid: "The key was rejected by the provider.",
  unavailable: "Can't be verified without a paid request.",
} as const;

const pricingPages: Partial<Record<ByokProvider, string>> = {
  google: "https://ai.google.dev/gemini-api/docs/pricing",
  fal: "https://fal.ai/models/fal-ai/flux-2/klein/9b",
  elevenlabs: "https://elevenlabs.io/pricing/api",
};

function ProviderRow(props: {
  provider: ByokProvider;
  status: CredentialStatus;
  agent?: AgentStatus;
  lastTest?: LastTest;
  onTested(test: LastTest): void;
  onChanged(): void;
}) {
  const { displayName, model } = { displayName: byokCatalog[props.provider].displayName, model: byokCatalog[props.provider].models[0] };
  const summary = () => props.status.providers.find((entry) => entry.provider === props.provider);
  const [busy, setBusy] = createSignal(false);
  const [message, setMessage] = createSignal<{ text: string; error?: boolean }>();
  const [confirmRemove, setConfirmRemove] = createSignal(false);
  let keyInput: HTMLInputElement | undefined;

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
    if (isTauriDesktop()) {
      void act(async () => {
        const result = await saveTauriCredential(props.provider);
        if (result) setMessage({ text: `${displayName} key saved.` });
      });
      return;
    }
    if (!keyInput) return;
    // The key lives only in the field: it is sent once and the field cleared at once.
    const key = keyInput.value;
    keyInput.value = "";
    if (!key) return;
    // Focus once act() has re-enabled the field; a disabled input can't take it.
    void act(async () => {
      await mainBridge.call(MAIN_CHANNELS.CREDENTIALS_SAVE, { provider: props.provider, key });
      setMessage({ text: `${displayName} key saved.` });
    }).then(() => keyInput?.focus());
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
    }).then(() => keyInput?.focus());
  };

  return (
    <div class="flex flex-col gap-3">
      <DashboardInfoActionRow
        layout="inline"
        title={displayName}
        description={
          <>
            {model.displayName} · {model.capability}
            <Show when={pricingPages[props.provider]}>
              {(url) => <> · <a href={url()} target="_blank" rel="noopener noreferrer" class="text-primary hover:underline">View pricing</a></>}
            </Show>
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
      <Show
        when={!isTauriDesktop()}
        fallback={
          <Button type="button" variant="secondary" disabled={!props.status.storageAvailable || busy()} onClick={save}>
            {summary() ? "Replace API key…" : "Enter API key…"}
          </Button>
        }
      >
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
      </Show>
      <Show when={summary()}>
        {(entry) => (
          <div class="flex flex-col gap-3">
            <DashboardInfoActionRow
              layout="inline"
              title="Allow CLI and MCP agents"
              description={
                props.agent && !props.agent.supported
                  ? "Agent access requires macOS or Linux."
                  : "Agents run jobs through a private socket without seeing the key."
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
                The private socket is unavailable. On Linux, check XDG_RUNTIME_DIR and secure credential storage, then restart the app.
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

/** What this Mac can do on-device, in words; the reason when it can't. */
export function appleAvailability(status: AppleStatus | undefined, failed: boolean): string {
  if (failed) return "Could not read what this Mac supports.";
  if (!status) return "Checking this Mac...";
  if (!status.supported) return status.reason ?? "Available only on a Mac with the desktop app's Apple helper.";
  const tools = [
    ["speech", "voice"], ["removeBackground", "remove background"], ["transcribe", "captions"], ["upscale", "upscale"],
  ] as const;
  const available = tools.filter(([key]) => status[key]).map(([, label]) => label);
  return [
    available.length ? `Available on this Mac: ${available.join(", ")}.` : "Nothing is available on this Mac.",
    ...tools.filter(([key]) => !status[key]).map(([key, label]) =>
      `${label}: ${status.reasons?.[key] ?? "Unavailable on this Mac."}`),
  ].join(" ");
}

/** Apple on this Mac: no key, only a switch; free and on-device, so there is nothing to test or remove. */
function AppleRow(props: { provider: ByokProvider; status: CredentialStatus; agent?: AgentStatus; onChanged(): void }) {
  const displayName = byokCatalog[props.provider].displayName;
  const enabled = () => props.status.providers.find((entry) => entry.provider === props.provider)?.enabled ?? false;
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await run();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The request failed.");
    } finally {
      setBusy(false);
      props.onChanged();
      void refreshAppleAi();
    }
  };
  const supported = () => appleStatus()?.supported === true;
  return (
    <div class="flex flex-col gap-3">
      <DashboardInfoActionRow
        layout="inline"
        title={displayName}
        description={
          <>
            Free, runs on this Mac. No key needed.
            <br />
            <span id="apple-availability">{appleAvailability(appleStatus(), appleStatusFailed())}</span>
            {supported() ? <> · {enabled() ? "Enabled" : "Disabled"}</> : null}
          </>
        }
        action={
          <Toggle
            checked={enabled()}
            disabled={busy() || !supported()}
            onChange={(on) => act(() => mainBridge.call(MAIN_CHANNELS.CREDENTIALS_ENABLE, { provider: props.provider, enabled: on }))}
            class="flex shrink-0 items-center"
          >
            <SwitchInput aria-label={`Enable ${displayName}`} aria-describedby="apple-availability" />
            <SwitchControl variant="compact">
              <SwitchThumb variant="compact" />
            </SwitchControl>
          </Toggle>
        }
      />
      <Show when={supported() && !isTauriDesktop()}>
        <DashboardInfoActionRow
          layout="inline"
          title="Allow CLI and MCP agents"
          description={
            props.agent && !props.agent.supported
              ? "Agent access requires macOS or Linux."
              : "Agents run jobs through the macOS private socket."
          }
          action={
            <Toggle
              checked={props.status.allowLocalAgents[props.provider]}
              disabled={busy() || !enabled() || props.agent?.supported === false}
              onChange={(allowed) => act(() => mainBridge.call(MAIN_CHANNELS.CREDENTIALS_AGENT_ACCESS, { provider: props.provider, allowed }))}
              class="flex shrink-0 items-center"
            >
              <SwitchInput aria-label={`Allow CLI and MCP agents to use ${displayName}`} />
              <SwitchControl variant="compact">
                <SwitchThumb variant="compact" />
              </SwitchControl>
            </Toggle>
          }
        />
      </Show>
      <div aria-live="polite">
        <Show when={error()}>{(text) => <p role="alert" class="text-xs text-destructive">{text()}</p>}</Show>
      </div>
    </div>
  );
}

/** Editor jobs, including paid jobs restored on startup. */
function JobsList() {
  const [copyStatus, setCopyStatus] = createSignal("");
  async function copyDiagnostics() {
    try {
      const lines = await mainBridge.call(MAIN_CHANNELS.BYOK_DIAGNOSTICS, undefined);
      if (lines.length) await navigator.clipboard.writeText(lines.join("\n"));
      setCopyStatus(lines.length ? "Diagnostics copied." : "No diagnostics this session.");
    } catch {
      setCopyStatus("Could not copy diagnostics.");
    }
  }
  const [jobs, { refetch }] = createResource(() => mainBridge.call(MAIN_CHANNELS.BYOK_JOBS, undefined));
  const state = (job: ByokJobView) =>
    job.error?.code === "submit-unknown" ? "Submission unknown" :
      job.pendingProject ? `Waiting for ${folderName(job.pendingProject)} to be reopened` : job.status === "succeeded" ? "Imported" : job.status;
  return (
    <div class="flex flex-col gap-2">
      <DashboardInfoActionRow
        layout="inline"
        title="BYOK jobs"
        action={
          <Button variant="secondary" disabled={jobs.loading} onClick={() => void refetch()}>
            Refresh
          </Button>
        }
      />
      <div class="flex items-center gap-2">
        <Button variant="secondary" onClick={copyDiagnostics}>Copy diagnostics</Button>
        <span role="status" class="text-xs text-muted-foreground">{copyStatus()}</span>
      </div>
      <Show when={jobs.error}>
        <p role="alert" class="text-xs text-destructive">Could not load jobs.</p>
      </Show>
      <Show when={!jobs.error && jobs.latest?.length === 0}>
        <p class="text-xs text-muted-foreground">No BYOK jobs.</p>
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
              <Show when={job.note}>{(note) => <span> · {note()}</span>}</Show>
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
  onMount(() => { void refreshAppleAi(); });
  createEffect(on(status, () => void refreshByokEnabled(), { defer: true }));
  const [agent] = createResource(() => (window.desktop ? mainBridge.call(MAIN_CHANNELS.BYOK_AGENT_STATUS, undefined).catch(() => undefined) : undefined));
  // Kept here so the last result outlives the row's refetches.
  const [tests, setTests] = createSignal<Partial<Record<ByokProvider, LastTest>>>({});

  return (
    <DashboardSurfaceSection title="AI Providers">
      <Switch>
        <Match when={!window.desktop}>
          <p class="text-xs text-muted-foreground">Using your own provider keys needs the Orbital Studio desktop app.</p>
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
                {(provider) => byokCatalog[provider].keyless ? (
                  <AppleRow provider={provider} status={current()} agent={agent()} onChanged={() => void refetch()} />
                ) : (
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
