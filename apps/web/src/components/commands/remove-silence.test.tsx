/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from "vitest";
import { registerTauriDrain, withTauriProjectSwitch } from "@/projects/pending";
import { detectClipSilences, removeSilences } from "@/engine/silence/remove";
import { useCommand } from "@/context/commands";
import { RemoveSilenceCommand } from "./remove-silence";

vi.mock("somoto", () => ({ toast: { error: vi.fn() } }));
vi.mock("@diffusionstudio/koota-solid", () => ({ useWorld: () => ({}) }));
vi.mock("@/components/ui/separator", () => ({}));
vi.mock("@/components/canvas/action-bar", () => ({}));
vi.mock("@/context/commands", () => ({ useCommand: vi.fn() }));
vi.mock("@/engine/hooks", () => ({ useSelection: () => ({ nodes: () => [] }) }));
vi.mock("@/engine/silence/remove", () => ({
  detectClipSilences: vi.fn(),
  removeSilences: vi.fn(),
  silenceTargets: () => [1],
}));
vi.mock("@/lib/tauri-desktop", () => ({ isTauriDesktop: () => true }));

it.each(["open", "cancel"])("saves silence edits before the picker can %s", async (outcome) => {
  vi.clearAllMocks();
  vi.stubGlobal("window", new EventTarget());
  const detection = Promise.withResolvers<Awaited<ReturnType<typeof detectClipSilences>>>();
  vi.mocked(detectClipSilences).mockReturnValue(detection.promise);
  const savedEdits: unknown[] = [];
  const unregister = registerTauriDrain(async () => {
    savedEdits.push(...vi.mocked(removeSilences).mock.calls.map(([, edits]) => edits));
  });
  const chosenProject = outcome === "open" ? "project B" : null;
  const picker = vi.fn(async () => {
    expect(savedEdits).toEqual([[{ clip: 1, silences: [[1, 2]] }]]);
    return chosenProject;
  });

  try {
    RemoveSilenceCommand();
    const run = vi.mocked(useCommand).mock.lastCall?.[0].run;
    expect(run).toBeTypeOf("function");
    run!();
    await vi.waitFor(() => expect(detectClipSilences).toHaveBeenCalledOnce());

    const switching = withTauriProjectSwitch(picker);
    await Promise.resolve();
    expect(picker).not.toHaveBeenCalled();

    detection.resolve([[1, 2]]);
    await expect(switching).resolves.toBe(chosenProject);
    expect(picker).toHaveBeenCalledOnce();
  } finally {
    detection.resolve([]);
    unregister();
    vi.unstubAllGlobals();
  }
});
