/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { For, Match, Show, Switch, createSignal, onCleanup, onMount } from "solid-js";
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
import { Popover, PopoverContent, PopoverPortal, PopoverTrigger } from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem, RadioGroupItemControl, RadioGroupItemIndicator, RadioGroupItemInput, RadioGroupItemLabel } from "@/components/ui/radio-group";
import { Switch as SettingSwitch, SwitchControl, SwitchInput, SwitchLabel, SwitchThumb } from "@/components/ui/switch";
import { mainBridge } from "@/lib/ipc";
import { localSpeech, setLocalSpeechEnabled } from "@/lib/byok-mode";
import { DashboardSurfaceSection } from "./shared";
import { RECOMMENDED_MODEL_ID, formatModelProgress, formatModelSize, groupModels, localSpeechSwitch, modelRowAction } from "./local-speech-state";

import type { LocalAsrModelState, LocalAsrModelsState } from "@desktop-host/main-channels";

type ModelAction = typeof MAIN_CHANNELS.LOCAL_ASR_MODEL_INSTALL | typeof MAIN_CHANNELS.LOCAL_ASR_MODEL_CANCEL
  | typeof MAIN_CHANNELS.LOCAL_ASR_MODEL_SELECT | typeof MAIN_CHANNELS.LOCAL_ASR_MODEL_REMOVE;

function InstalledModelRow(props: { model: LocalAsrModelState; override: string | null; confirming: boolean; onRemove(): void }) {
  return (
    <div
      data-local-model={props.model.id}
      class="-mx-2 flex min-h-10 items-center gap-3 rounded-md px-2 hover:bg-accent"
    >
      <RadioGroupItem value={props.model.id} class="min-h-10 min-w-0 flex-1">
        <RadioGroupItemInput data-model-action />
        <RadioGroupItemControl class="shrink-0 border-muted-foreground data-[checked]:border-primary data-[disabled]:opacity-50 peer-focus-visible/radio-group:ring-2 peer-focus-visible/radio-group:ring-ring">
          <RadioGroupItemIndicator />
        </RadioGroupItemControl>
        <RadioGroupItemLabel class="flex min-w-0 flex-1 items-center gap-3 self-stretch py-1 text-xs font-normal">
          <span class="text-foreground [overflow-wrap:anywhere]">{props.model.label}</span>
          <span class="min-w-0 truncate text-muted-foreground" title={props.model.description}>{props.model.description}</span>
        </RadioGroupItemLabel>
      </RadioGroupItem>
      <Show when={modelRowAction(props.model, props.override) === "selected"}>
        <span class="shrink-0 text-xs text-primary">In use</span>
      </Show>
      <ModelSize bytes={props.model.bytes} />
      <DropdownMenu placement="bottom-end">
        <DropdownMenuTrigger
          as={Button} variant="ghost" size="icon-square" data-model-action data-remove-trigger
          aria-label={`More actions for ${props.model.label}`}
        >
          <Icon name="more-three-dots" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent onCloseAutoFocus={(event) => { if (props.confirming) event.preventDefault(); }}>
            <DropdownMenuItem variant="destructive" onSelect={() => props.onRemove()}>Remove</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenu>
    </div>
  );
}

function AvailableModelRow(props: {
  summary?: boolean;
  model: LocalAsrModelState;
  helperReady: boolean;
  /** Draws Install as the main button; used to point a first-time user at one model. */
  primary: boolean;
  apply(channel: ModelAction, id: string): Promise<boolean>;
}) {
  const [busy, setBusy] = createSignal(false);
  const action = () => modelRowAction(props.model, null);
  const name = () => props.model.label;
  const apply = async (channel: ModelAction) => {
    if (busy()) return;
    setBusy(true);
    await props.apply(channel, props.model.id);
    setBusy(false);
  };

  return (
    <div data-local-model={props.model.id}>
      <div class="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 py-1 text-xs">
        <div class="flex min-w-24 flex-1 flex-wrap items-center gap-x-3 gap-y-1" title={props.model.description}>
          <span class={props.summary ? "text-muted-foreground" : "text-foreground"}>
            {props.summary && action() === "download" ? "Downloading " : ""}{name()}
          </span>
          <Show when={!props.summary && props.model.id === RECOMMENDED_MODEL_ID}>
            <span class="rounded bg-secondary px-1.5 py-0.5 text-xxs text-muted-foreground">Recommended</span>
          </Show>
        </div>
        <Switch>
          <Match when={action() === "install" || action() === "retry"}>
            <ModelSize bytes={props.model.bytes} />
            <Button
              data-model-action variant={props.primary ? "default" : "secondary"} class="min-w-14"
              disabled={!props.helperReady} aria-disabled={busy() || undefined}
              aria-label={`${action() === "retry" ? "Try again installing" : "Install"} ${name()}, ${formatModelSize(props.model.bytes)}`}
              onClick={() => void apply(MAIN_CHANNELS.LOCAL_ASR_MODEL_INSTALL)}
            >
              {action() === "retry" ? "Try again" : "Install"}
            </Button>
          </Match>
          <Match when={action() === "download"}>
            <Show when={props.summary} fallback={
              <span class="tabular-nums text-muted-foreground">{Math.round(100 * props.model.received / props.model.bytes)}%</span>
            }>
              <Progress value={props.model.received} maxValue={props.model.bytes} class="w-24 shrink-0" aria-label={`Downloading ${name()}`} />
              <span class="whitespace-nowrap tabular-nums text-muted-foreground">{formatModelProgress(props.model.received, props.model.bytes)}</span>
            </Show>
            <Button
              data-model-action variant="secondary" class="min-w-14" aria-disabled={busy() || undefined}
              aria-label={`Cancel downloading ${name()}`}
              onClick={() => void apply(MAIN_CHANNELS.LOCAL_ASR_MODEL_CANCEL)}
            >
              Cancel
            </Button>
          </Match>
          <Match when={action() === "verify"}>
            <span role="status" class="shrink-0 text-muted-foreground">Checking the file…</span>
          </Match>
        </Switch>
      </div>
      <Show when={props.model.error}>
        <p role="alert" class="pb-2 text-xs text-destructive [overflow-wrap:anywhere]">{props.model.error}</p>
      </Show>
    </div>
  );
}

function ModelSize(props: { bytes: number }) {
  return (
    <span class="w-14 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{formatModelSize(props.bytes)}</span>
  );
}

export function DashboardLocalSpeechSection() {
  const [state, setState] = createStore<LocalAsrModelsState>({ helperReady: false, override: null, overrideReady: false, models: [] });
  const [loaded, setLoaded] = createSignal(false);
  const [loadError, setLoadError] = createSignal<string>();
  const [toggleError, setToggleError] = createSignal<string>();
  const [saving, setSaving] = createSignal(false);
  const [removing, setRemoving] = createSignal<LocalAsrModelState>();
  const [confirm, setConfirm] = createSignal(false);
  const [removeBusy, setRemoveBusy] = createSignal(false);
  const groups = () => groupModels(state.models);
  const selected = () => state.override ? undefined : groups().installed.find((model) => model.selected);
  const modelName = () => state.override ? "ORBITAL_ASR_MODEL" : selected()?.label ?? "Choose a model";
  const pending = () => groups().available.filter((model) => model.status !== "available" || model.error);
  let picker: HTMLButtonElement | undefined;
  let list: HTMLDivElement | undefined;
  let focused: { id: string; element: HTMLElement } | undefined;
  let generation = 0;

  const focusModel = (id: string) => {
    list?.querySelector<HTMLElement>(`[data-local-model="${CSS.escape(id)}"] [data-model-action]:not([disabled])`)?.focus();
  };
  const rememberFocus = (event: FocusEvent) => {
    const element = event.target as HTMLElement;
    const id = element.closest<HTMLElement>("[data-local-model]")?.dataset.localModel;
    focused = id ? { id, element } : undefined;
  };
  const update = (next: LocalAsrModelsState) => {
    generation++;
    setState(reconcile(next, { key: "id" }));
    setLoadError(undefined);
    setLoaded(true);
    // An action can replace its own button or move the row to the other group; keep keyboard focus on that model.
    queueMicrotask(() => {
      if (focused && !focused.element.isConnected && document.activeElement === document.body) focusModel(focused.id);
    });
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
  const remove = async () => {
    const model = removing();
    if (!model || removeBusy()) return;
    setRemoveBusy(true);
    const removed = await apply(MAIN_CHANNELS.LOCAL_ASR_MODEL_REMOVE, model.id);
    setRemoveBusy(false);
    if (removed) setConfirm(false);
  };

  return (
    <DashboardSurfaceSection title="Local speech">
      <SettingSwitch
        checked={localSpeech()} disabled={toggleState().disabled}
        onChange={(enabled) => void toggle(enabled)} class="flex items-center gap-4"
      >
        <div class="min-w-0 flex-1">
          <SwitchLabel class="cursor-pointer">Transcribe on this computer</SwitchLabel>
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
          <div class="border-t border-border pt-4">
            <div class="flex flex-wrap items-center gap-4 text-xs">
              <div class="min-w-36 flex-1">
                <p>Model</p>
                <p class="text-muted-foreground">{state.override ? "Model set by environment variable." : selected()?.description ?? "Larger models are more accurate and slower."}</p>
              </div>
              <Popover placement="bottom-end">
                <PopoverTrigger ref={picker} aria-label={`Model: ${modelName()}`} title={modelName()}
                  class="flex h-7 w-52 max-w-full items-center gap-2 rounded-md bg-input px-2 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
                  <span class="min-w-0 flex-1 truncate text-left">{modelName()}</span>
                  <Show when={selected()}>{(model) => <ModelSize bytes={model().bytes} />}</Show>
                  <Icon name="chevron-down" class="size-4 shrink-0" aria-hidden="true" />
                </PopoverTrigger>
                <PopoverPortal>
                  <PopoverContent aria-label="Local speech models" class="max-h-[var(--kb-popper-content-available-height)] w-md max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl shadow-lg">
                    <div ref={list} class="flex flex-col gap-3" onFocusIn={rememberFocus}>
                      <Show when={groups().installed.length > 0}>
                        <div>
                          <h3 id="local-speech-installed" class="text-xs text-muted-foreground">Installed</h3>
                          <RadioGroup
                            class="mt-1 grid-cols-1 gap-0" aria-labelledby="local-speech-installed" disabled={state.override !== null}
                            value={selected()?.id ?? ""}
                            onChange={(id) => void apply(MAIN_CHANNELS.LOCAL_ASR_MODEL_SELECT, id)}
                          >
                            <For each={groups().installed}>
                              {(model) => (
                                <InstalledModelRow
                                  model={model} override={state.override} confirming={confirm()}
                                  onRemove={() => { setRemoving({ ...model }); setConfirm(true); }}
                                />
                              )}
                            </For>
                          </RadioGroup>
                        </div>
                      </Show>
                      <Show when={groups().available.length > 0}>
                        <div>
                          <h3 class="mb-1 text-xs text-muted-foreground">Available to download</h3>
                          <For each={groups().available}>
                            {(model) => (
                              <AvailableModelRow
                                model={model} helperReady={state.helperReady} apply={apply}
                                primary={model.id === RECOMMENDED_MODEL_ID && groups().installed.length === 0 && !state.override}
                              />
                            )}
                          </For>
                        </div>
                      </Show>
                    </div>
                  </PopoverContent>
                </PopoverPortal>
              </Popover>
            </div>
            <For each={pending()}>
              {(model) => <AvailableModelRow summary model={model} helperReady={state.helperReady} primary={false} apply={apply} />}
            </For>
          </div>
        </Match>
      </Switch>
      <AlertDialog open={confirm()} onOpenChange={setConfirm}>
        <AlertDialogPortal>
          <AlertDialogContent onCloseAutoFocus={(event) => {
            event.preventDefault();
            queueMicrotask(() => {
              const id = removing()?.id;
              if (!id) return;
              const trigger = list?.querySelector<HTMLElement>(`[data-local-model="${CSS.escape(id)}"] [data-remove-trigger]`);
              if (!list?.isConnected) picker?.focus();
              else if (trigger) trigger.focus();
              else focusModel(id);
            });
          }}>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {removing()?.label}?</AlertDialogTitle>
              <AlertDialogDescription>This will free {formatModelSize(removing()?.bytes ?? 0)} of disk space.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <Button variant="destructive" disabled={removeBusy()} onClick={() => void remove()}>Remove</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogPortal>
      </AlertDialog>
    </DashboardSurfaceSection>
  );
}
