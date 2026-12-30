/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createSignal } from "solid-js";
import { Switch, SwitchControl, SwitchInput, SwitchLabel, SwitchThumb } from "@/components/ui/switch";
import { filmHarness, setFilmHarness } from "@/lib/film-harness";
import { DashboardSurfaceSection } from "./shared";

export function DashboardFilmHarnessSection() {
  const [error, setError] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  const toggle = async (enabled: boolean) => {
    if (busy() || enabled === filmHarness()) return;
    setBusy(true);
    setError(undefined);
    try {
      await setFilmHarness(enabled);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The film harness setting could not be changed.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <DashboardSurfaceSection title="Film harness">
      <Switch checked={filmHarness()} disabled={busy()} onChange={(enabled) => void toggle(enabled)} class="flex items-center gap-4">
        <div class="min-w-0 flex-1">
          <SwitchLabel class="cursor-pointer">Plan, render and check films with the agent</SwitchLabel>
          <p id="film-harness-description" class="text-xs text-muted-foreground">
            Adds the Film tab and gives agents the production and shot tools. Turning it off hides both and keeps the films already made.
          </p>
        </div>
        <SwitchInput aria-describedby="film-harness-description" />
        <SwitchControl class="peer-focus-visible/switch-input:ring-2 peer-focus-visible/switch-input:ring-ring">
          <SwitchThumb />
        </SwitchControl>
      </Switch>
      <p role="alert" class="text-xs text-destructive empty:hidden">{error()}</p>
    </DashboardSurfaceSection>
  );
}
