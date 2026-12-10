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
import type { ByokProvider } from "@diffusionstudio/dapi";

const TEST_RESULTS = {
  valid: "The key is valid.",
  invalid: "The key was rejected by the provider.",
  unavailable: "Can't be verified without a paid request.",
} as const;

function ProviderRow(props: { provider: ByokProvider; status: CredentialStatus; onChanged(): void }) {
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
    void act(async () => {
      await mainBridge.call(MAIN_CHANNELS.CREDENTIALS_SAVE, { provider: props.provider, key });
      setMessage({ text: "Key saved." });
    });
  };

  const test = () =>
    act(async () => {
      const { result } = await mainBridge.call(MAIN_CHANNELS.CREDENTIALS_TEST, { provider: props.provider });
      setMessage({ text: TEST_RESULTS[result], error: result === "invalid" });
    });

  const remove = () => {
    setConfirmRemove(false);
    void act(() => mainBridge.call(MAIN_CHANNELS.CREDENTIALS_REMOVE, { provider: props.provider }));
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
              {(entry) => `Saved ${entry().masked} · ${entry().enabled ? "Enabled" : "Disabled"}`}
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
              description="Agents run jobs through the macOS private socket; they never see the key."
              action={
                <Toggle
                  checked={props.status.allowLocalAgents[props.provider]}
                  disabled={busy() || !entry().enabled}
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
      <Show when={message()}>
        {(note) => (
          <p role={note().error ? "alert" : "status"} class={note().error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
            {note().text}
          </p>
        )}
      </Show>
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

/** Bring-your-own-key providers: keys are kept by the desktop app and only masked summaries reach here. */
export function DashboardAiProvidersSection() {
  const [status, { refetch }] = createResource(() => (window.desktop ? mainBridge.call(MAIN_CHANNELS.CREDENTIALS_STATUS, undefined) : null));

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
                {(provider) => <ProviderRow provider={provider} status={current()} onChanged={() => void refetch()} />}
              </For>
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
