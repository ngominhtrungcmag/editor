/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Show, createMemo, createSignal, onMount } from "solid-js";
import { Canvas } from "@/components/canvas";
import { Timeline, Layers } from "@/components/timeline";
import { Soundboard, Inspector } from "@/components/sidebar-right";
import { EditorTitleBar, FloatingProjectHeader, SidebarLeft } from "@/components/sidebar-left";
import {
  useLayout,
  MIN_INSPECTOR_WIDTH,
  MAX_INSPECTOR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_TIMELINE_HEIGHT,
} from "@/context/layout";
import { useEditorApi } from "@/dapi";
import { RULER_HEIGHT } from "@/engine/timeline";
import { createEffect, onCleanup, untrack } from 'solid-js';
import { toast } from 'somoto';
import { useWorld } from '@orbital/koota-solid';
import { mount } from '@orbital/reconciler';
import { getDocumentEditor } from '@/engine/editor';
import { getEditHistory } from '@/engine/history';
import { setInspectEntries } from '@/engine/inspect';
import { attachLibrary, isLibraryFile } from '@/engine/library';
import { replaceAssetSource } from '@/engine/asset-actions';
import { attachProjectConfig, isProjectConfigFile } from '@/engine/project-config';
import { loadProjectBundle, rememberProjectBundle } from '@/lib/db';
import { isCacheFile } from '@orbital/assets';
import { createEditWriter, loadProject as loadProjectFromDisk } from '@/projects/edits';
import { isWindowsDesktop, refreshProject, watchProject } from '@/projects/host';
import { captureProjectCover } from '@/projects/cover';
import { useProject } from "@/context/project";
import { useEngineContext } from "@/engine";
import { recoverByokJobs, recoverySummary } from "@/lib/byok";

import type { Mount } from '@orbital/reconciler';
import type { EditWriter } from '@/projects/edits';

const MIN_CANVAS_HEIGHT = 200;
// Room for the floating toolbar between the side columns.
const MIN_CANVAS_WIDTH = 360;

type ColumnResizeSide = 'left' | 'right';

function ColumnResizer(props: {
  side: ColumnResizeSide;
  active: boolean;
  onPointerDown: (event: PointerEvent) => void;
  onStep: (delta: number) => void;
}) {
  return (
    <div class="relative bg-border-strong">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={props.side === 'left' ? 'Resize left sidebar' : 'Resize inspector'}
        tabIndex={0}
        class="absolute inset-y-0 left-1/2 z-20 w-2 -translate-x-1/2 cursor-ew-resize focus-visible:bg-primary/50"
        classList={{ 'bg-primary': props.active }}
        onPointerDown={props.onPointerDown}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 32 : 8;
          const direction = props.side === 'left'
            ? (event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0)
            : (event.key === 'ArrowLeft' ? 1 : event.key === 'ArrowRight' ? -1 : 0);
          if (!direction) return;
          event.preventDefault();
          props.onStep(direction * step);
        }}
      />
    </div>
  );
}

export function EditorPage() {
  const {
    uiVisible,
    inspectorVisible,
    timelineMinimized,
    timelineHeight,
    setTimelineHeight,
    leftSidebarWidth,
    setLeftSidebarWidth,
    inspectorWidth,
    setInspectorWidth,
  } = useLayout();
  const { isDesktop, isFullscreen } = useEditorApi();
  const [resizing, setResizing] = createSignal<ColumnResizeSide | 'timeline' | null>(null);
  const project = useProject();
  const world = useWorld();
  const engine = useEngineContext();
  // Once per mount: recover BYOK jobs bound to the open project's library.
  let recovered = false;
  let editorAlive = true;
  onCleanup(() => (editorAlive = false));
  createEffect(() => {
    const dir = project.dir();
    if (!dir || recovered || !window.desktop) return;
    recovered = true;
    void recoverByokJobs(dir, { alive: () => editorAlive })
      .then((result) => {
        const summary = recoverySummary(result);
        if (summary && editorAlive) toast('BYOK jobs recovered', { description: summary });
      })
      .catch(() => {});
  });

  // Everything below holds the folder's path — the watcher, the library, the
  // writer — and is torn down with the editor.
  createEffect(() => {
    const dir = project.dir();
    if (!dir) return;

    let mounted: Mount | undefined;
    let mountedCode: string | undefined;
    let writer: EditWriter | undefined;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    let generation = 0;
    const recoveryToast = `project-write-recovery:${dir}`;

    // The library first: a mounted project's `src` values name its assets.
    const library = attachLibrary(world, dir);
    const config = attachProjectConfig(world, dir, false);
    project.setFlush(async () => { await Promise.all([library.flush(true), config.flush()]); });
    const mediaToast = `missing-media:${dir}`;
    const reportMissing = () => {
      if (disposed) return;
      const missing = library.missingMedia();
      const first = missing[0];
      if (!first) { toast.dismiss(mediaToast); return; }
      toast.warning(missing.length === 1 ? 'Media file missing' : `${missing.length} media files missing`, {
        id: mediaToast,
        duration: Infinity,
        description: first.path,
        cancel: { label: 'Later', onClick: () => {} },
        action: { label: 'Relink', onClick: async () => {
          try {
            if (disposed || !await replaceAssetSource(library, first) || disposed) return;
            await library.flush(true);
            reportMissing();
          } catch (error) {
            toast.error('Could not save media link', { description: (error as Error).message });
          }
        } },
      });
    };

    const unmount = (discardEdits = false): void => {
      // Before the entities go: what the editor changed is still owed to the
      // file, whatever happens to the scene that showed it.
      unlisten?.();
      unlisten = undefined;
      writer?.dispose(discardEdits);
      writer = undefined;
      mounted?.dispose();
      mounted = undefined;
      mountedCode = undefined;
      // The entries hold the dead mount's signals; the inspector must not.
      setInspectEntries(world, []);
    };

    /** Puts `code` on the stage, unless it is what is there already. */
    const applyBundle = (code: string, discardEdits = false): void => {
      if (code === mountedCode && !discardEdits) return;
      // The old render goes first: there is only one stage per world.
      unmount(discardEdits);
      mounted = mount(code, world);
      mountedCode = code;
      // The `@inspect` variables this mount declared, for the inspector.
      setInspectEntries(world, mounted.inspect);
      // The rendered scene knows which element every entity came from, so
      // from here on an edit in the editor can find its way back.
      writer = createEditWriter(dir, world);
      const editor = getDocumentEditor(world);
      unlisten = editor.onEdit((edit) => {
        writer?.push(edit);
      });
      // A mount comes from the file: edits recorded against the document it
      // replaced cannot be replayed against this one.
      getEditHistory(world).reset();
    };

    const loadEditorProject = async (current: number, discardEdits = false): Promise<void> => {
      const isCurrent = () => !disposed && current === generation;
      const result = await loadProjectFromDisk(dir, writer, discardEdits, isCurrent, async () => {
        await Promise.all([library.load(), config.load()]);
      });

      // First open only: keep the last mounted bundle as a fallback while the
      // current source compiles, but do not mount it before that compile has
      // had a chance to win. Otherwise the canvas can briefly play an older
      // bundle while export compiles and renders the newer source.
      const cached = current === 1
        ? loadProjectBundle(untrack(project.id)).catch(() => null)
        : undefined;
      const mountCachedFallback = async (): Promise<void> => {
        if (!cached || mountedCode !== undefined) return;
        try {
          const code = await cached;
          if (code && isCurrent()) applyBundle(code);
        } catch {
          // The compile error remains the useful failure when the fallback
          // bundle cannot be mounted either.
        }
      };

      if (current === 1 && isCurrent() && result !== 'unsaved-edits' && result?.ok) reportMissing();
      if (!result || !isCurrent()) return;
      if (result === 'unsaved-edits') {
        await mountCachedFallback();
        toast.warning('Unsaved edits', {
          id: recoveryToast,
          duration: Infinity,
          description: 'Some changes in the editor could not be saved. Keep your current edits on the canvas, or discard them to reload the latest files from disk.',
          cancel: { label: 'Keep editor edits', onClick: () => {} },
          action: { label: 'Discard & reload from disk', onClick: () => load(true) },
        });
        return;
      }

      // A broken edit keeps the last good render on the canvas.
      if (!result.ok) {
        await mountCachedFallback();
        console.error('[projects] compile failed:', result.error);
        toast.error('Project failed to compile', { description: result.error });
        return;
      }
      try {
        applyBundle(result.code, discardEdits);
        // What an export renders a second time, and the next open's head
        // start (see `rememberProjectBundle`) — recorded only once it has
        // actually mounted, so the record never runs ahead of the canvas.
        rememberProjectBundle(untrack(project.id), result.code).catch((error) =>
          console.error('[projects] could not save the bundle', error));
      } catch (error) {
        console.error('[projects] render failed:', error);
        toast.error('Project failed to render', { description: (error as Error).message });
      }
    };

    const load = (discardEdits = false): void => {
      const current = ++generation;
      const run = () => disposed || current !== generation ? Promise.resolve() : loadEditorProject(current, discardEdits);
      run().catch((error) => {
        console.error('[projects] load failed:', error);
        toast.error('Project failed to load', { description: (error as Error).message });
      });
    };

    load();
  
    // A burst arrives as the whole set of files it touched, so a checkout that
    // rewrites the library and the sources at once reloads both — reading only
    // the last path of a burst would answer for one of them and drop the rest.
    const unwatch = watchProject(dir, (paths) => {
      const changed = paths.filter((path) => !isCacheFile(path));
      const source = changed.filter((path) => !isLibraryFile(path) && !/^[^/]+\.ya?ml$/i.test(path));
      if (!source.length) {
        if (changed.length) void library.load().catch((error) => toast.error('Could not reload media', { description: error.message }));
        return;
      }
      // A document edit can change the entry, name, settings or asset manifest.
      if (source.some(isProjectConfigFile)) {
        void project.refresh().catch((error) => toast.error('Could not refresh project', { description: error.message }));
      }
      load();
    });

    onCleanup(() => {
      disposed = true;
      project.setFlush();
      toast.dismiss(mediaToast);
      captureProjectCover(dir, engine.snapshot());
      void refreshProject(dir).catch((error) => console.warn('Could not refresh project', error));
      unwatch();
      unmount();
      config?.dispose();
      library.dispose();
    });
  });

  // The left column follows the sidebar's tab minimum (264 px on Assets, 340
  // px on Chat), with a persisted drag width taking precedence. It animates
  // between changes — except on load, where the stored layout is read before
  // first paint and the transition only comes on after the first frame.
  // Toggling `uiVisible` changes the track count, which Chromium does not
  // interpolate, so that still snaps as before.
  const [animateColumns, setAnimateColumns] = createSignal(false);
  onMount(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    requestAnimationFrame(() => requestAnimationFrame(() => setAnimateColumns(true)));
  });

  const timelineStyles = createMemo(() => {
    if (!uiVisible()) return;

    const height = timelineMinimized() ? RULER_HEIGHT : timelineHeight();

    return {
      'grid-template-columns': `${leftSidebarWidth()}px 1px 1fr 1px ${inspectorVisible() ? inspectorWidth() : 0}px`,
      'grid-template-rows': `1fr 1px ${height}px`,
      ...(animateColumns() ? { transition: 'grid-template-columns 200ms ease-out' } : {}),
    };
  });

  let stopResize: (() => void) | undefined;
  onCleanup(() => stopResize?.());

  const handleColumnResizeStart = (side: ColumnResizeSide, e: PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    stopResize?.();

    const startX = e.clientX;
    const startWidth = side === 'left' ? leftSidebarWidth() : inspectorWidth();
    setResizing(side);

    const handleMove = (ev: PointerEvent) => {
      const delta = side === 'left' ? ev.clientX - startX : startX - ev.clientX;
      const next = startWidth + delta;
      if (side === 'left') {
        const max = Math.min(
          MAX_SIDEBAR_WIDTH,
          Math.max(MIN_SIDEBAR_WIDTH, window.innerWidth - inspectorWidth() - MIN_CANVAS_WIDTH - 2),
        );
        setLeftSidebarWidth(Math.min(max, next));
      } else {
        const max = Math.min(
          MAX_INSPECTOR_WIDTH,
          Math.max(MIN_INSPECTOR_WIDTH, window.innerWidth - leftSidebarWidth() - MIN_CANVAS_WIDTH - 2),
        );
        setInspectorWidth(Math.min(max, next));
      }
    };

    const handleEnd = () => {
      setResizing(null);
      document.removeEventListener('pointermove', handleMove);
      document.removeEventListener('pointerup', handleEnd);
      stopResize = undefined;
    };

    stopResize = handleEnd;
    document.addEventListener('pointermove', handleMove);
    document.addEventListener('pointerup', handleEnd);
  };

  const handleColumnResizeStep = (side: ColumnResizeSide, delta: number) => {
    if (side === 'left') setLeftSidebarWidth(leftSidebarWidth() + delta);
    else setInspectorWidth(inspectorWidth() + delta);
  };

  const handleTimelineResizeStart = (e: PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    stopResize?.();
    const startY = e.clientY;
    const startHeight = timelineHeight();
    setResizing('timeline');

    const handleMove = (ev: PointerEvent) => {
      const deltaY = startY - ev.clientY;
      const maxHeight = Math.max(
        MIN_TIMELINE_HEIGHT,
        window.innerHeight - MIN_CANVAS_HEIGHT - 1,
      );
      const next = Math.max(MIN_TIMELINE_HEIGHT, Math.min(maxHeight, startHeight + deltaY));
      setTimelineHeight(next);
    };

    const handleEnd = () => {
      setResizing(null);
      document.removeEventListener('pointermove', handleMove);
      document.removeEventListener('pointerup', handleEnd);
      stopResize = undefined;
    };

    stopResize = handleEnd;
    document.addEventListener('pointermove', handleMove);
    document.addEventListener('pointerup', handleEnd);
  };

  return (
    <div
      inert={false}
      class="bg-sidebar h-screen w-full overflow-hidden grid pt-(--titlebar-height)"
      classList={{
      'grid-cols-[1fr]': !uiVisible(),
        'grid-rows-[1fr]': !uiVisible(),
      }}
      style={timelineStyles()}
    >
      <EditorTitleBar leftWidth={leftSidebarWidth() + 1} controlsWidth={inspectorWidth() + 1} />
      <Show when={isDesktop && !isWindowsDesktop() && !isFullscreen()}>
        <div class="fixed top-0 left-0 right-0 h-10 z-20" style="-webkit-app-region: drag;" />
      </Show>
      <Show when={uiVisible()}>
        <SidebarLeft />
        <ColumnResizer
          side="left"
          active={resizing() === 'left'}
          onPointerDown={(event) => handleColumnResizeStart('left', event)}
          onStep={(delta) => handleColumnResizeStep('left', delta)}
        />
      </Show>
      <Canvas />
      <Show when={uiVisible()}>
        <ColumnResizer
          side="right"
          active={resizing() === 'right'}
          onPointerDown={(event) => handleColumnResizeStart('right', event)}
          onStep={(delta) => handleColumnResizeStep('right', delta)}
        />
        <Show when={inspectorVisible()}><Inspector /></Show>
      </Show>
      <Show when={uiVisible()}>
        <div class="col-span-full bg-border-strong relative">
          <Show when={!timelineMinimized()}>
            <div
              class="absolute left-0 right-0 -top-px h-0.75 z-10 cursor-ns-resize group"
              onPointerDown={handleTimelineResizeStart}
            >
              <div
                class="absolute left-0 right-0 top-px h-px transition-colors group-hover:bg-primary"
                classList={{ 'bg-primary': resizing() === 'timeline' }}
              />
            </div>
          </Show>
        </div>
      </Show>
      <Show when={uiVisible()}>
        <Layers />
        <ColumnResizer
          side="left"
          active={resizing() === 'left'}
          onPointerDown={(event) => handleColumnResizeStart('left', event)}
          onStep={(delta) => handleColumnResizeStep('left', delta)}
        />
      </Show>
      <Show when={uiVisible()}>
        <Timeline />
      </Show>
      <Show when={uiVisible()}>
        <ColumnResizer
          side="right"
          active={resizing() === 'right'}
          onPointerDown={(event) => handleColumnResizeStart('right', event)}
          onStep={(delta) => handleColumnResizeStep('right', delta)}
        />
        <Show when={!timelineMinimized()}>
          <Soundboard />
        </Show>
      </Show>
      {/* The Windows title bar stays up with the UI hidden and offers the same. */}
      <Show when={!uiVisible() && !isWindowsDesktop()}>
        <FloatingProjectHeader />
      </Show>
    </div>
  );
}
