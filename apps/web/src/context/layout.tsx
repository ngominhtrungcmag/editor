/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createContext, createMemo, useContext, type Accessor, type JSX } from 'solid-js';
import { assert } from '@/utils';
import { createStoredSignal } from '@/lib/store';
import { store } from '@/init';
import { ASSETS_SIDEBAR_WIDTH, leftSidebarWidth as defaultLeftSidebarWidth } from '@/agent-chat/store';

/** Where the toolbar sits over the canvas: one of six slots it snaps to when dragged, along the top and bottom edges. */
export const TOOLBAR_SLOTS = ['bottom', 'top', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;

export type ToolbarSlot = (typeof TOOLBAR_SLOTS)[number];

type LayoutContextValue = {
  uiVisible: Accessor<boolean>;
  inspectorVisible: Accessor<boolean>;
  timelineMinimized: Accessor<boolean>;
  timelineHeight: Accessor<number>;
  setTimelineHeight(height: number): void;
  leftSidebarWidth: Accessor<number>;
  setLeftSidebarWidth(width: number): void;
  inspectorWidth: Accessor<number>;
  setInspectorWidth(width: number): void;
  toolbarSlot: Accessor<ToolbarSlot>;
  setToolbarSlot(slot: ToolbarSlot): void;
  toggleUI(): void;
  toggleInspector(): void;
  toggleTimeline(): void;
};

const LayoutContext = createContext<LayoutContextValue>();

export const MIN_TIMELINE_HEIGHT = 120;
export const DEFAULT_TIMELINE_HEIGHT = 234;
export const MIN_SIDEBAR_WIDTH = 220;
export const MAX_SIDEBAR_WIDTH = 520;
export const MIN_INSPECTOR_WIDTH = 220;
export const MAX_INSPECTOR_WIDTH = 520;

const validWidth = (fallback: number) => (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

export function LayoutProvider(props: { children: JSX.Element }) {
  const [uiVisible, setUiVisible] = createStoredSignal(
    store.define<boolean>('layout.uiVisible', true),
  );
  const [inspectorVisible, setInspectorVisible] = createStoredSignal(store.define<boolean>('layout.inspectorVisible', true));

  const [timelineHeight, setTimelineHeight] = createStoredSignal(
    store.define<number>('layout.timelineHeight', DEFAULT_TIMELINE_HEIGHT),
  );
  const [timelineMinimized, setTimelineMinimized] = createStoredSignal(
    store.define<boolean>('layout.timelineMinimized', false),
  );
  const [storedLeftSidebarWidth, setStoredLeftSidebarWidth] = createStoredSignal(
    store.define<number>('layout.leftSidebarWidth', ASSETS_SIDEBAR_WIDTH, validWidth(ASSETS_SIDEBAR_WIDTH)),
  );
  const [storedInspectorWidth, setStoredInspectorWidth] = createStoredSignal(
    store.define<number>('layout.inspectorWidth', 264, validWidth(264)),
  );

  const [toolbarSlot, setToolbarSlot] = createStoredSignal(
    store.define<ToolbarSlot>('layout.toolbarSlot', 'bottom', (value) =>
      TOOLBAR_SLOTS.includes(value) ? value : 'bottom',
    ),
  );

  const toggleUI = () => {
    const next = !uiVisible();
    setUiVisible(next);
    setInspectorVisible(next);
  };
  const toggleTimeline = () => setTimelineMinimized(!timelineMinimized());
  const leftSidebarWidth = createMemo(() => clamp(
    Math.max(defaultLeftSidebarWidth(), storedLeftSidebarWidth()),
    MIN_SIDEBAR_WIDTH,
    MAX_SIDEBAR_WIDTH,
  ));
  const inspectorWidth = createMemo(() => clamp(
    storedInspectorWidth(),
    MIN_INSPECTOR_WIDTH,
    MAX_INSPECTOR_WIDTH,
  ));
  const setLeftSidebarWidth = (width: number) => setStoredLeftSidebarWidth(
    clamp(width, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH),
  );
  const setInspectorWidth = (width: number) => setStoredInspectorWidth(
    clamp(width, MIN_INSPECTOR_WIDTH, MAX_INSPECTOR_WIDTH),
  );

  return (
    <LayoutContext.Provider
      value={{
        uiVisible,
        inspectorVisible,
        timelineMinimized,
        timelineHeight,
        setTimelineHeight,
        leftSidebarWidth,
        setLeftSidebarWidth,
        inspectorWidth,
        setInspectorWidth,
        toolbarSlot,
        setToolbarSlot,
        toggleUI,
        toggleInspector: () => setInspectorVisible(!inspectorVisible()),
        toggleTimeline,
      }}>
      {props.children}
    </LayoutContext.Provider>
  );
}

export function useLayout() {
  const ctx = useContext(LayoutContext);
  assert(ctx, 'useLayout must be used within LayoutProvider');
  return ctx;
}
