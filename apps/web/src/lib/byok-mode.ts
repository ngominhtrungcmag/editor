import { createSignal } from "solid-js";
import { MAIN_CHANNELS } from "@desktop-host/main-channels";

import { mainBridge } from "./ipc";

import type { AiSource } from "@desktop-host/main-channels";

/** The text a Cloud call fails with in BYOK mode (the contract's, shared with main). */
export const CLOUD_OFF =
  "AI source is BYOK (your own keys), so Diffusion Studio Cloud is off. Use --provider <id>, or switch to Cloud in Settings > AI source.";

const desk = () => globalThis.window?.desktop;

const [cloudJobsRunning, setCloudJobs] = createSignal(0);
/** Counts a Cloud job this editor is following; the AI source may not switch while any runs. */
export const trackCloudJob = (delta: 1 | -1) => setCloudJobs((n) => n + delta);

const [source, setSource] = createSignal<AiSource>("cloud");

/** Reads main's AI source and follows its changes; a no-op outside the desktop app, where the source is always Cloud. */
export function initAiSource(): void {
  if (!desk()) return;
  mainBridge.handle(MAIN_CHANNELS.AI_SOURCE_CHANGED, setSource);
  mainBridge.call(MAIN_CHANNELS.AI_SOURCE_GET, undefined).then(setSource, () => {});
}
initAiSource();

/** App-wide, owned by main: true when generation uses the user's own keys and no Cloud call or subscription UI appears. */
export const byokOnly = () => source() === "byok";

/** Whether the source can be chosen at all (BYOK exists only in the desktop app). */
export const canChooseSource = () => !!desk();

/** Switches the source in main; rejects with the reason (a running job, say) when it may not switch. */
export async function setByokOnly(on: boolean): Promise<void> {
  if (!desk()) throw new Error("BYOK runs only in the desktop app.");
  if (cloudJobsRunning() > 0) throw new Error("A Cloud generation is still running. Wait for it to finish before switching.");
  setSource(await mainBridge.call(MAIN_CHANNELS.AI_SOURCE_SET, { source: on ? "byok" : "cloud" }));
}
