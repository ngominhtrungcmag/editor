/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from "vitest";
import { renderToString } from "solid-js/web";
import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import type { JSX } from "solid-js";

const { call, section, switchRow } = vi.hoisted(() => ({
  call: vi.fn(),
  section: vi.fn((props: { children: JSX.Element }) => props.children),
  switchRow: vi.fn((props: { checked: boolean; disabled: boolean; onChange(checked: boolean): void; children: JSX.Element }) => props.children),
}));

vi.mock("@/lib/ipc", () => ({ mainBridge: { call, handle: vi.fn() } }));
vi.mock("./shared", () => ({ DashboardSurfaceSection: section }));
vi.mock("@/components/ui/switch", () => ({
  Switch: switchRow,
  SwitchLabel: (props: { children: JSX.Element }) => props.children,
  SwitchInput: () => null,
  SwitchControl: () => null,
  SwitchThumb: () => null,
}));

afterEach(() => vi.unstubAllGlobals());

it("toggles only after saving and displays an error without changing the switch on failure", async () => {
  vi.stubGlobal("window", { desktop: {} });
  const { DashboardFilmHarnessSection } = await import("@/components/dashboard/film-harness-section");
  renderToString(() => DashboardFilmHarnessSection());
  const props = switchRow.mock.calls[0]![0];
  const pending = Promise.withResolvers<boolean>();
  call.mockReturnValueOnce(pending.promise);

  expect(props.checked).toBe(true);
  props.onChange(false);
  expect(call).toHaveBeenLastCalledWith(MAIN_CHANNELS.PRODUCTION_ENABLED_SET, false);
  expect(props.disabled).toBe(true);
  expect(props.checked).toBe(true);
  pending.resolve(false);
  await vi.waitFor(() => expect(props.disabled).toBe(false));
  expect(props.checked).toBe(false);

  call.mockRejectedValueOnce(new Error("Could not save"));
  props.onChange(true);
  await vi.waitFor(() => expect(props.disabled).toBe(false));
  expect(props.checked).toBe(false);
  const html = renderToString(() => section.mock.calls[0]![0].children);
  expect(html).toMatch(/role="alert"[^>]*>[^<]*Could not save/);
});
