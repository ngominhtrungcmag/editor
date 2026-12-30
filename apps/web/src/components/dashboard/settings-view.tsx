/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { For, Match, Show, Switch, createSignal, onMount } from "solid-js";
import { toast } from "somoto";

import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem, RadioGroupItemControl, RadioGroupItemIndicator, RadioGroupItemInput, RadioGroupItemLabel, RadioGroupLabel } from "@/components/ui/radio-group";
import { Switch as SettingSwitch, SwitchControl, SwitchInput, SwitchLabel, SwitchThumb } from "@/components/ui/switch";
import { byokOnly, canChooseSource, currentAiSource, localSpeech, setAiSource, setLocalSpeechEnabled } from "@/lib/byok-mode";
import { mainBridge } from "@/lib/ipc";
import { isLegacyDesktop } from "@/lib/desktop";
import { openTarget, setOpenTarget } from "@/lib/open-target";
import { usePermissionState, type PermissionState } from "@/hooks/use-permission";

import { DashboardAiProvidersSection } from "./ai-providers-section";
import { DashboardFilmHarnessSection } from "./film-harness-section";
import {
  DashboardDividedStack,
  DashboardInfoActionRow,
  DashboardScrollView,
  DashboardSurfaceSection,
} from "./shared";

type PermissionActionButtonProps = {
  state: PermissionState;
  pendingLabel: string;
  unavailableLabel?: string;
  onRequest(): void | Promise<void>;
};

function PermissionActionButton(props: PermissionActionButtonProps) {
  return (
    <Switch>
      <Match when={props.state === "granted"}>
        <Button variant="on">Granted</Button>
      </Match>
      <Match when={props.state === "denied"}>
        <Button variant="secondary" disabled>
          Denied
        </Button>
      </Match>
      <Match when={props.state === "unsupported"}>
        <Button variant="secondary" disabled>
          {props.unavailableLabel ?? "Unavailable"}
        </Button>
      </Match>
      <Match when={props.state === "prompt"}>
        <Button variant="secondary" onClick={props.onRequest}>
          {props.pendingLabel}
        </Button>
      </Match>
    </Switch>
  );
}

function DashboardPermissionsSection() {
  const clipboardState = usePermissionState("clipboard-read");
  const microphoneState = usePermissionState("microphone");
  const fontState = usePermissionState("local-fonts");
  const storageState = usePermissionState("persistent-storage");
  const notificationsState = usePermissionState("notifications");

  const handleClipboardRequest = async () => {
    try {
      await navigator.clipboard.readText();
    } catch {
      toast.error("Clipboard access denied");
    }
  };

  const handleFontsRequest = async () => {
    if (typeof window.queryLocalFonts !== "function") {
      toast.error("Local fonts are not supported in this browser");
      return;
    }
    try {
      await window.queryLocalFonts();
    } catch {
      toast.error("Local fonts access denied");
    }
  };

  const handleMicrophoneRequest = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
    } catch {
      toast.error("Microphone access denied");
    }
  };

  const handleStorageRequest = async () => {
    if (!navigator.storage?.persist) {
      toast.error("Persistent storage is not supported in this browser");
      return;
    }
    const granted = await navigator.storage.persist();
    if (!granted) toast.error("Persistent storage was not granted");
  };

  const handleNotificationsRequest = async () => {
    if (typeof Notification === "undefined") {
      toast.error("Notifications are not supported in this browser");
      return;
    }
    const result = await Notification.requestPermission();
    if (result !== "granted") return;
  };

  return (
    <DashboardSurfaceSection title="Permissions">
      <DashboardDividedStack>
        <DashboardInfoActionRow
          title="Clipboard access"
          description="Copy/paste text, timecodes, assets metadata."
          action={
            <PermissionActionButton
              state={clipboardState()}
              pendingLabel="Allow clipboard access..."
              onRequest={handleClipboardRequest}
            />
          }
        />
        <DashboardInfoActionRow
          title="Fonts access"
          description="Required to use installed fonts."
          action={
            <PermissionActionButton
              state={fontState()}
              pendingLabel="Allow fonts access..."
              onRequest={handleFontsRequest}
            />
          }
        />
        <DashboardInfoActionRow
          title="Microphone"
          description="Voiceover recording, live audio capture, speech-to-text."
          action={
            <PermissionActionButton
              state={microphoneState()}
              pendingLabel="Allow microphone..."
              onRequest={handleMicrophoneRequest}
            />
          }
        />
        <DashboardInfoActionRow
          title="Persistent storage"
          description="Prevents the browser from evicting your projects and imported assets under disk pressure."
          action={
            <PermissionActionButton
              state={window.chrome ? "granted" : storageState()}
              pendingLabel="Enable persistent storage..."
              onRequest={handleStorageRequest}
            />
          }
        />
        <DashboardInfoActionRow
          title="Notifications"
          description="Alerts when long-running exports and renders finish in the background."
          action={
            <PermissionActionButton
              state={notificationsState()}
              pendingLabel="Allow notifications..."
              onRequest={handleNotificationsRequest}
            />
          }
        />
      </DashboardDividedStack>
    </DashboardSurfaceSection>
  );
}

function DashboardAiSourceSection(props: { onChoose(): void }) {
  const [error, setError] = createSignal<string>();
  const choose = async (source: "cloud" | "byok") => {
    if (source === currentAiSource()) return;
    setError(undefined);
    try {
      await setAiSource(source);
      props.onChoose();
      if (source === "byok") toast.info("AI source is BYOK. Add a key in Settings > AI Providers to generate.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "The AI source could not be changed.");
    }
  };
  const options = [
    { value: "cloud", label: "Diffusion Studio Cloud", hint: "Subscription and credits." },
    { value: "byok", label: "My own keys (BYOK)", hint: "Billed by your providers. Cloud, credits and upgrade prompts are off." },
  ];
  return (
    <DashboardSurfaceSection title="AI source">
      <RadioGroup value={currentAiSource()} onChange={(value) => void choose(value as "cloud" | "byok")} class="gap-2">
        <RadioGroupLabel class="sr-only">AI source</RadioGroupLabel>
        <For each={options}>
          {(o) => (
            <RadioGroupItem value={o.value} class="items-start gap-2">
              <RadioGroupItemInput />
              <RadioGroupItemControl class="mt-0.5">
                <RadioGroupItemIndicator />
              </RadioGroupItemControl>
              <div class="flex flex-col">
                <RadioGroupItemLabel class="text-sm">{o.label}</RadioGroupItemLabel>
                <span class="text-xs text-muted-foreground">{o.hint}</span>
              </div>
            </RadioGroupItem>
          )}
        </For>
        <p role="alert" class="text-xs text-destructive empty:hidden">{error()}</p>
      </RadioGroup>
    </DashboardSurfaceSection>
  );
}

function DashboardOpenProjectSection() {
  const [target, setTarget] = createSignal(openTarget() ?? "ask");
  const choose = (value: string) => {
    setOpenTarget(value === "this" || value === "new" ? value : null);
    setTarget(openTarget() ?? "ask");
  };
  const options = [
    { value: "ask", label: "Ask every time" },
    { value: "this", label: "This window" },
    { value: "new", label: "New window" },
  ];
  return (
    <DashboardSurfaceSection title="Open projects in">
      <RadioGroup value={target()} onChange={choose} class="gap-2">
        <RadioGroupLabel class="sr-only">Open projects in</RadioGroupLabel>
        <For each={options}>
          {(o) => (
            <RadioGroupItem value={o.value} class="items-center gap-2">
              <RadioGroupItemInput />
              <RadioGroupItemControl>
                <RadioGroupItemIndicator />
              </RadioGroupItemControl>
              <RadioGroupItemLabel class="text-sm">{o.label}</RadioGroupItemLabel>
            </RadioGroupItem>
          )}
        </For>
      </RadioGroup>
    </DashboardSurfaceSection>
  );
}

function DashboardLocalSpeechSection() {
  const [error, setError] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  const toggle = async (enabled: boolean) => {
    if (enabled === localSpeech()) return;
    setBusy(true);
    setError(undefined);
    try {
      await setLocalSpeechEnabled(enabled);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The local speech setting could not be changed.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <DashboardSurfaceSection title="Local speech">
      <SettingSwitch
        checked={localSpeech()}
        disabled={busy()}
        onChange={(enabled) => void toggle(enabled)}
        class="flex items-center gap-4"
      >
        <div class="min-w-0 flex-1">
          <SwitchLabel class="cursor-pointer">Use embedded Whisper for transcription</SwitchLabel>
          <p id="local-speech-description" class="text-xs text-muted-foreground">
            Transcribes on this Mac with no audio upload. This setting is independent of Cloud and BYOK generation.
          </p>
        </div>
        <SwitchInput aria-describedby="local-speech-description" />
        <SwitchControl class="peer-focus-visible/switch-input:ring-2 peer-focus-visible/switch-input:ring-ring">
          <SwitchThumb />
        </SwitchControl>
      </SettingSwitch>
      <p role="alert" class="text-xs text-destructive empty:hidden">{error()}</p>
    </DashboardSurfaceSection>
  );
}

function DashboardAnalyticsSection() {
  const [enabled, setEnabled] = createSignal<boolean>();
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string>();

  onMount(() => {
    void mainBridge.call(MAIN_CHANNELS.ANALYTICS_CONSENT_GET, undefined)
      .then(setEnabled)
      .catch(() => setError("Could not load the analytics preference."));
  });

  const save = async (value: boolean) => {
    setSaving(true);
    setError(undefined);
    try {
      setEnabled(await mainBridge.call(MAIN_CHANNELS.ANALYTICS_CONSENT_SET, value));
    } catch {
      setError("Could not save the analytics preference.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <DashboardSurfaceSection title="Analytics">
      <SettingSwitch
        checked={enabled() === true}
        disabled={enabled() === undefined || saving()}
        onChange={(value) => void save(value)}
        class="flex items-center gap-4"
      >
        <div class="min-w-0 flex-1">
          <SwitchLabel class="cursor-pointer">Allow local launch analytics</SwitchLabel>
          <p id="local-analytics-description" class="text-xs text-muted-foreground">
            Starting next launch, record one test event in memory. Nothing is sent. Turning this off clears the event immediately.
          </p>
        </div>
        <SwitchInput aria-describedby="local-analytics-description" />
        <SwitchControl class="peer-focus-visible/switch-input:ring-2 peer-focus-visible/switch-input:ring-ring">
          <SwitchThumb />
        </SwitchControl>
      </SettingSwitch>
      <p role="alert" class="text-xs text-destructive empty:hidden">{error()}</p>
    </DashboardSurfaceSection>
  );
}

export function DashboardSettingsView(props: { providersRequested: boolean }) {
  const [sourceChosen, setSourceChosen] = createSignal(false);

  return (
    <DashboardScrollView>
      <Show when={canChooseSource()}>
        <DashboardAiSourceSection onChoose={() => setSourceChosen(true)} />
        <DashboardLocalSpeechSection />
      </Show>
      <Show when={window.desktop && !isLegacyDesktop()}>
        <DashboardFilmHarnessSection />
      </Show>
      <Show when={isLegacyDesktop()}>
        <DashboardAnalyticsSection />
      </Show>
      <Show when={window.desktop && !isLegacyDesktop()}>
        <DashboardOpenProjectSection />
      </Show>
      <DashboardPermissionsSection />
      <Show when={byokOnly() && (!isLegacyDesktop() || props.providersRequested || sourceChosen())}>
        <DashboardAiProvidersSection />
      </Show>
    </DashboardScrollView>
  );
}
