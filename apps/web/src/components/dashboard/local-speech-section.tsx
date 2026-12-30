/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogPortal, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Progress } from "@/components/ui/progress";
import { Switch as SettingSwitch, SwitchControl, SwitchInput, SwitchLabel, SwitchThumb } from "@/components/ui/switch";
import { mainBridge } from "@/lib/ipc";
import { localSpeech, setLocalSpeechEnabled } from "@/lib/byok-mode";
import { MAIN_CHANNELS, type LocalAsrModelState, type LocalAsrModelsState } from "@desktop-host/main-channels";
import { toast } from "somoto";
import { DashboardDividedStack, DashboardInfoActionRow, DashboardSurfaceSection } from "./shared";

function size(bytes: number): string {
  return bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(1)} GB` : `${Math.round(bytes / 1_000_000)} MB`;
}

export function DashboardLocalSpeechSection() {
  const [state, setState] = createSignal<LocalAsrModelsState>();
  const [error, setError] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  const [remove, setRemove] = createSignal<LocalAsrModelState>();
  const [rowButtons, setRowButtons] = createSignal(new Map<string, HTMLButtonElement>());
  const focusRowButton = (id: string) => queueMicrotask(() => rowButtons().get(id)?.focus());

  const load = async () => {
    setError(undefined);
    try { setState(await mainBridge.call(MAIN_CHANNELS.LOCAL_ASR_MODELS, undefined)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not read local speech models."); }
  };
  onMount(() => {
    void load();
    const stop = mainBridge.handle(MAIN_CHANNELS.LOCAL_ASR_MODELS_CHANGED, setState);
    onCleanup(stop);
  });

  const toggle = async (enabled: boolean) => {
    if (enabled === localSpeech()) return;
    setBusy(true); setError(undefined);
    try { await setLocalSpeechEnabled(enabled); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The local speech setting could not be changed."); }
    finally { setBusy(false); }
  };
  const call = async (model: LocalAsrModelState, channel: typeof MAIN_CHANNELS.LOCAL_ASR_MODEL_INSTALL | typeof MAIN_CHANNELS.LOCAL_ASR_MODEL_CANCEL | typeof MAIN_CHANNELS.LOCAL_ASR_MODEL_SELECT) => {
    try { await mainBridge.call(channel, model.id); focusRowButton(model.id); }
    catch (cause) { toast.error(cause instanceof Error ? cause.message : "The model action failed."); }
  };
  const removeModel = async () => {
    const model = remove();
    if (!model) return;
    setRemove(undefined);
    try { await mainBridge.call(MAIN_CHANNELS.LOCAL_ASR_MODEL_REMOVE, { id: model.id }); focusRowButton(model.id); }
    catch (cause) { toast.error(cause instanceof Error ? cause.message : "The model could not be removed."); }
  };

  const installed = () => state()?.models.some((model) => model.status === "installed") ?? false;
  return (
    <DashboardSurfaceSection title="Local speech">
      <SettingSwitch checked={localSpeech()} disabled={busy() || !state()?.helperReady || !installed()} onChange={(enabled) => void toggle(enabled)} class="flex items-center gap-4">
        <div class="min-w-0 flex-1">
          <SwitchLabel class="cursor-pointer">Use embedded Whisper for transcription</SwitchLabel>
          <p id="local-speech-description" class="text-xs text-muted-foreground">
            {state()?.helperReady ? (installed() ? "Transcribes on this computer with no audio upload. This setting is independent of Cloud and BYOK generation." : "Install a model below first.") : "This build does not include the Whisper engine, so models cannot run."}
          </p>
        </div>
        <SwitchInput aria-describedby="local-speech-description" />
        <SwitchControl class="peer-focus-visible/switch-input:ring-2 peer-focus-visible/switch-input:ring-ring"><SwitchThumb /></SwitchControl>
      </SettingSwitch>
      <Show when={error()}>
        <div class="flex items-center justify-between gap-3 text-xs text-destructive" role="alert"><span>{error()}</span><Button variant="secondary" size="small" onClick={() => void load()}>Retry</Button></div>
      </Show>
      <Show when={state()} fallback={<p class="text-xs text-muted-foreground">Loading local speech models…</p>}>
        {(loaded) => <DashboardDividedStack>
          <For each={loaded().models}>{(model) => {
            const setButton = (element: HTMLButtonElement) => setRowButtons((current) => new Map(current).set(model.id, element));
            const action = () => {
              if (model.status === "downloading") return <><Progress value={(model.received / model.bytes) * 100} aria-label={`Downloading ${model.label}`} class="min-w-20 flex-1" /><span class="shrink-0 text-xs text-muted-foreground">{size(model.received)} of {size(model.bytes)}</span><Button ref={setButton} variant="secondary" onClick={() => { mainBridge.call(MAIN_CHANNELS.LOCAL_ASR_MODEL_CANCEL, model.id).then(() => focusRowButton(model.id)).catch(() => {}); }}>Cancel</Button></>;
              if (model.status === "verifying") return <span class="text-xs text-muted-foreground">Checking the file…</span>;
              if (model.status === "available") return <Button ref={setButton} variant="secondary" disabled={!loaded().helperReady} aria-label={`Install ${model.label}, ${size(model.bytes)}`} onClick={() => void call(model, MAIN_CHANNELS.LOCAL_ASR_MODEL_INSTALL)}> {model.error ? "Try again" : "Install"} <span class="ml-1 text-muted-foreground">| {size(model.bytes)}</span></Button>;
              return <div class="flex items-center gap-2"><Show when={model.selected}><span class="size-1.5 rounded-full bg-primary" aria-hidden="true" /><span class="text-xs text-muted-foreground">Selected</span></Show><Show when={!model.selected && !loaded().override}><Button ref={setButton} variant="secondary" onClick={() => void call(model, MAIN_CHANNELS.LOCAL_ASR_MODEL_SELECT)}>Use</Button></Show><DropdownMenu><DropdownMenuTrigger as={Button} variant="ghost" size="icon" aria-label={`More actions for ${model.label}`}><Icon name="more-horizontal" /></DropdownMenuTrigger><DropdownMenuPortal><DropdownMenuContent><DropdownMenuItem variant="destructive" onSelect={() => setRemove(model)}>Remove</DropdownMenuItem></DropdownMenuContent></DropdownMenuPortal></DropdownMenu></div>;
            };
            return <DashboardInfoActionRow title={model.label} description={<><span>{model.description}</span><Show when={model.error}><span class="block text-destructive">{model.error}</span></Show><Show when={loaded().override}><span class="block text-muted-foreground">Model set by ORBITAL_ASR_MODEL.</span></Show></>} action={<div class="flex min-w-0 flex-1 items-center justify-end gap-2">{action()}</div>} layout="inline" />;
          }}</For>
        </DashboardDividedStack>}
      </Show>
      <AlertDialog open={remove() !== undefined} onOpenChange={(open) => !open && setRemove(undefined)}>
        <AlertDialogPortal><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Remove {remove()?.label}?</AlertDialogTitle><AlertDialogDescription>This will free {size(remove()?.bytes ?? 0)} of disk space.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => void removeModel()}>Remove</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialogPortal>
      </AlertDialog>
    </DashboardSurfaceSection>
  );
}
