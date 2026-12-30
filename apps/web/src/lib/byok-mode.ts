import { createSignal } from "solid-js";
import { MAIN_CHANNELS } from "@desktop-host/main-channels";

import { mainBridge } from "./ipc";

import type { AiSource } from "@desktop-host/main-channels";

/** The text a Cloud call fails with in BYOK mode (the contract's, shared with main). */
export const CLOUD_OFF =
  "AI source is BYOK (your own keys), so Diffusion Studio Cloud is off. Use --provider <id>, or switch to Cloud in Settings > AI source.";
export const LOCAL_SPEECH_CLOUD_AUDIO_OFF =
  "Cloud audio upload is off while Local speech is enabled. Use semantic_listen with a local provider.";

const desk = () => globalThis.window?.desktop;

const [cloudJobsRunning, setCloudJobs] = createSignal(0);
/** Counts a Cloud job this editor is following; the AI source may not switch while any runs. */
export const trackCloudJob = (delta: 1 | -1) => setCloudJobs((n) => n + delta);

const [source, setSource] = createSignal<Exclude<AiSource, "voicestudio-local">>("cloud");
const [localSpeechEnabled, setLocalSpeech] = createSignal(false);

/** Reads main's AI source and follows its changes; a no-op outside the desktop app, where the source is always Cloud. */
export function initAiSource(): void {
  if (!desk()) return;
  mainBridge.handle(MAIN_CHANNELS.AI_SOURCE_CHANGED, setSource);
  mainBridge.handle(MAIN_CHANNELS.LOCAL_SPEECH_CHANGED, setLocalSpeech);
  mainBridge.call(MAIN_CHANNELS.AI_SOURCE_GET, undefined).then(setSource, () => {});
  Promise.resolve(mainBridge.call(MAIN_CHANNELS.LOCAL_SPEECH_GET, undefined)).then(setLocalSpeech, () => {});
}
initAiSource();

/** App-wide, owned by main: true when generation uses the user's own keys and no Cloud call or subscription UI appears. */
export const byokOnly = () => source() === "byok";

/** The selected app-wide AI source. Local speech uses the embedded ASR helper. */
export const currentAiSource = () => source();

/** Whether local-only speech capabilities are enabled. */
export const localOnly = () => localSpeechEnabled();

/** Tool calls can arrive before the renderer has received the saved preference. */
export async function readLocalSpeech(): Promise<boolean> {
  return desk() ? mainBridge.call(MAIN_CHANNELS.LOCAL_SPEECH_GET, undefined) : localOnly();
}

/** Whether the local speech toggle is enabled. */
export const localSpeech = () => localSpeechEnabled();

/** Whether the source can be chosen at all (BYOK exists only in the desktop app). */
export const canChooseSource = () => !!desk();

/** Switches the app-wide AI source in main. */
export async function setAiSource(next: Exclude<AiSource, "voicestudio-local">): Promise<void> {
  if (!desk()) throw new Error("AI source selection runs only in the desktop app.");
  if (cloudJobsRunning() > 0) throw new Error("A Cloud generation is still running. Wait for it to finish before switching.");
  const selected = await mainBridge.call(MAIN_CHANNELS.AI_SOURCE_SET, { source: next });
  if (selected !== "cloud" && selected !== "byok") throw new Error("Invalid AI source response.");
  setSource(selected);
}

/** Enables or disables embedded local speech without changing the billing source. */
export async function setLocalSpeechEnabled(enabled: boolean): Promise<void> {
  if (!desk()) throw new Error("Local speech runs only in the desktop app.");
  setLocalSpeech(await mainBridge.call(MAIN_CHANNELS.LOCAL_SPEECH_SET, enabled));
}

/** Switches the source in main; rejects with the reason (a running job, say) when it may not switch. */
export async function setByokOnly(on: boolean): Promise<void> {
  return setAiSource(on ? "byok" : "cloud");
}
