/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { For, Match, Show, Switch, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { toast } from "somoto";
import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogPortal, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Progress } from "@/components/ui/progress";
import { Switch as SettingSwitch, SwitchControl, SwitchInput, SwitchLabel, SwitchThumb } from "@/components/ui/switch";
import { mainBridge } from "@/lib/ipc";
import { localSpeech, setLocalSpeechEnabled } from "@/lib/byok-mode";
import { DashboardDividedStack, DashboardInfoActionRow, DashboardSurfaceSection } from "./shared";
import { formatModelProgress, formatModelSize, localSpeechSwitch, modelRowAction } from "./local-speech-state";

import type { LocalAsrModelState, LocalAsrModelsState } from "@desktop-host/main-channels";

type ModelAction = typeof MAIN_CHANNELS.LOCAL_ASR_MODEL_INSTALL | typeof MAIN_CHANNELS.LOCAL_ASR_MODEL_CANCEL
  | typeof MAIN_CHANNELS.LOCAL_ASR_MODEL_SELECT | typeof MAIN_CHANNELS.LOCAL_ASR_MODEL_REMOVE;

function ModelRow(props: {
  model: LocalAsrModelState;
  helperReady: boolean;
  override: string | null;
  apply(channel: ModelAction, id: string): Promise<boolean>;
}) {
  let row: HTMLDivElement | undefined;
  const [busy, setBusy] = createSignal(false);
  const [confirm, setConfirm] = createSignal(false);
  const [focused, setFocused] = createSignal<HTMLElement>();
  const action = () => modelRowAction(props.model, props.override);
  const name = () => props.model.label;
  const size = () => formatModelSize(props.model.bytes);

  const focusAction = () => {
    const active = document.activeElement;
    if (active && active !== document.body && !row?.contains(active)) return;
    row?.querySelector<HTMLButtonElement>("button[data-model-action]:not([disabled])")?.focus();
  };
  const rememberFocus = () => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && row?.contains(active)) setFocused(active);
  };
  // Wait for the new button to mount, and carry focus through the verifying state.
  createEffect(() => {
    if (action() === "verify") return;
    queueMicrotask(() => {
      const previous = focused();
      if (previous && !previous.isConnected) {
        setFocused(undefined);
        focusAction();
      }
    });
  });
  const apply = async (channel: ModelAction) => {
    if (busy()) return;
    rememberFocus();
    setBusy(true);
    await props.apply(channel, props.model.id);
    setBusy(false);
  };
  const remove = async () => {
    if (busy()) return;
    setBusy(true);
    const removed = await props.apply(MAIN_CHANNELS.LOCAL_ASR_MODEL_REMOVE, props.model.id);
    setBusy(false);
    if (removed) setConfirm(false);
  };

  return (
    <div ref={row} data-local-model={props.model.id} onFocusIn={rememberFocus}>
      <DashboardInfoActionRow
        title={name()}
        titleContent={<p class="text-xs leading-4 text-foreground [overflow-wrap:anywhere]">{name()}</p>}
        description={<span class="[overflow-wrap:anywhere]">{props.model.description}</span>}
        action={
          <div class="flex min-h-11 w-36 min-w-0 shrink-0 items-center justify-end gap-2 sm:w-48">
            <Switch>
              <Match when={action() === "install" || action() === "retry"}>
                <Button
                  data-model-action variant="secondary"
                  disabled={!props.helperReady} aria-disabled={busy() || undefined}
                  aria-label={`${action() === "retry" ? "Try again installing" : "Install"} ${name()}, ${size()}`}
                  onClick={() => void apply(MAIN_CHANNELS.LOCAL_ASR_MODEL_INSTALL)}
                >
                  {action() === "retry" ? "Try again" : "Install"}
                  <span class="ml-1 text-muted-foreground">| {size()}</span>
                </Button>
              </Match>
              <Match when={action() === "download"}>
                <div class="flex min-w-0 flex-1 flex-col gap-1">
                  <Progress
                    value={props.model.received} maxValue={props.model.bytes}
                    aria-label={`Downloading ${name()}`}
                  />
                  <span class="text-right text-xs leading-4 tabular-nums text-muted-foreground">
                    {formatModelProgress(props.model.received, props.model.bytes)}
                  </span>
                </div>
                <Button
                  data-model-action variant="secondary" aria-disabled={busy() || undefined}
                  aria-label={`Cancel downloading ${name()}`}
                  onClick={() => void apply(MAIN_CHANNELS.LOCAL_ASR_MODEL_CANCEL)}
                >
                  Cancel
                </Button>
              </Match>
              <Match when={action() === "verify"}>
                <span role="status" class="text-xs text-muted-foreground">Checking the file…</span>
              </Match>
              <Match when={props.model.status === "installed"}>
                <Show when={action() === "selected"}>
                  <span class="flex items-center gap-2 text-xs text-muted-foreground">
                    <span class="size-1.5 rounded-full bg-primary" aria-hidden="true" />
                    Selected
                  </span>
                </Show>
                <Show when={action() === "use"}>
                  <Button
                    data-model-action variant="secondary" aria-disabled={busy() || undefined}
                    aria-label={`Use ${name()}`} onClick={() => void apply(MAIN_CHANNELS.LOCAL_ASR_MODEL_SELECT)}
                  >
                    Use
                  </Button>
                </Show>
                <DropdownMenu placement="bottom-end">
                  <DropdownMenuTrigger
                    as={Button} variant="ghost" size="icon-square" data-model-action
                    aria-label={`More actions for ${name()}`}
                  >
                    <Icon name="more-three-dots" aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuContent onCloseAutoFocus={(event) => { if (confirm()) event.preventDefault(); }}>
                      <DropdownMenuItem variant="destructive" onSelect={() => setConfirm(true)}>Remove</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenuPortal>
                </DropdownMenu>
              </Match>
            </Switch>
          </div>
        }
        layout="inline"
      />
      <Show when={props.model.error}>
        <p role="alert" class="mt-1 text-xs text-destructive [overflow-wrap:anywhere]">{props.model.error}</p>
      </Show>
      <AlertDialog open={confirm()} onOpenChange={setConfirm}>
        <AlertDialogPortal>
          <AlertDialogContent onCloseAutoFocus={(event) => {
            event.preventDefault();
            queueMicrotask(focusAction);
          }}>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {name()}?</AlertDialogTitle>
              <AlertDialogDescription>This will free {size()} of disk space.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <Button variant="destructive" disabled={busy()} onClick={() => void remove()}>Remove</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogPortal>
      </AlertDialog>
    </div>
  );
}

export function DashboardLocalSpeechSection() {
  const [state, setState] = createStore<LocalAsrModelsState>({ helperReady: false, override: null, models: [] });
  const [loaded, setLoaded] = createSignal(false);
  const [loadError, setLoadError] = createSignal<string>();
  const [toggleError, setToggleError] = createSignal<string>();
  const [saving, setSaving] = createSignal(false);
  let generation = 0;

  const update = (next: LocalAsrModelsState) => {
    generation++;
    setState(reconcile(next, { key: "id" }));
    setLoadError(undefined);
    setLoaded(true);
  };
  const load = async () => {
    const started = ++generation;
    setLoadError(undefined);
    try {
      const next = await mainBridge.call(MAIN_CHANNELS.LOCAL_ASR_MODELS, undefined);
      if (started === generation) update(next);
    } catch (cause) {
      if (started === generation) setLoadError(cause instanceof Error ? cause.message : "Could not read local speech models.");
    }
  };
  onMount(() => {
    const stop = mainBridge.handle(MAIN_CHANNELS.LOCAL_ASR_MODELS_CHANGED, update);
    void load();
    onCleanup(() => { generation++; stop(); });
  });

  const toggleState = () => localSpeechSwitch(localSpeech(), saving(), loaded() ? state : undefined);
  const toggle = async (enabled: boolean) => {
    if (enabled === localSpeech() || toggleState().disabled) return;
    setSaving(true);
    setToggleError(undefined);
    try {
      await setLocalSpeechEnabled(enabled);
    } catch (cause) {
      setToggleError(cause instanceof Error ? cause.message : "The local speech setting could not be changed.");
    } finally {
      setSaving(false);
    }
  };
  const apply = async (channel: ModelAction, id: string): Promise<boolean> => {
    try {
      const next = await mainBridge.call(channel, { id });
      update(next);
      return true;
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "The model action failed.");
      return false;
    }
  };

  return (
    <DashboardSurfaceSection title="Local speech">
      <SettingSwitch
        checked={localSpeech()} disabled={toggleState().disabled}
        onChange={(enabled) => void toggle(enabled)} class="flex items-center gap-4"
      >
        <div class="min-w-0 flex-1">
          <SwitchLabel class="cursor-pointer">Use embedded Whisper for transcription</SwitchLabel>
          <p id="local-speech-description" class="text-xs text-muted-foreground">{toggleState().description}</p>
        </div>
        <SwitchInput aria-describedby="local-speech-description" />
        <SwitchControl class="peer-focus-visible/switch-input:ring-2 peer-focus-visible/switch-input:ring-ring">
          <SwitchThumb />
        </SwitchControl>
      </SettingSwitch>
      <p role="alert" class="text-xs text-destructive empty:hidden">{toggleError()}</p>
      <Switch>
        <Match when={loadError()}>
          <div class="flex items-center justify-between gap-3 text-xs text-destructive" role="alert">
            <span class="[overflow-wrap:anywhere]">{loadError()}</span>
            <Button variant="secondary" onClick={() => void load()}>Retry</Button>
          </div>
        </Match>
        <Match when={!loaded()}>
          <p role="status" class="text-xs text-muted-foreground">Loading local speech models…</p>
        </Match>
        <Match when={loaded()}>
          <Show when={state.override}>
            <p class="text-xs text-muted-foreground">The Whisper model is set by ORBITAL_ASR_MODEL.</p>
          </Show>
          <div class="border-t border-border pt-4">
            <DashboardDividedStack>
              <For each={state.models}>
                {(model) => <ModelRow model={model} helperReady={state.helperReady} override={state.override} apply={apply} />}
              </For>
            </DashboardDividedStack>
          </div>
        </Match>
      </Switch>
    </DashboardSurfaceSection>
  );
}
