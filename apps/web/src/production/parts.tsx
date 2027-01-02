/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The small pieces the Film tab repeats: a status with its icon and words, a
// lazily loaded picture, a folding section.

import { For, Show, createEffect, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";

import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cx } from "@/lib/cva";
import { mainBridge } from "@/lib/ipc";
import { createProjectFS } from "@/projects/fs";

import { GATE_NAME, GATE_STATUS, notPassed, type Status, type Tone } from "./model";

import type { GateResult } from "@orbital/dapi";

const TONE_ICON: Record<Tone, { icon: string; class: string }> = {
  done: { icon: "confirm-check", class: "" },
  failed: { icon: "close-remove", class: "text-destructive" },
  waiting: { icon: "history", class: "text-muted-foreground" },
  person: { icon: "alert-warning", class: "text-primary-ink" },
  idle: { icon: "dot", class: "text-muted-foreground" },
};

export function StatusBadge(props: { status: Status; class?: string }) {
  return (
    <span class={cx("inline-flex w-fit shrink-0 items-center gap-1 rounded-sm border border-border-strong py-0.5 pr-1.5 pl-1 text-xs font-450", props.class)}>
      <span aria-hidden="true" class="contents">
        <Icon name={TONE_ICON[props.status.tone].icon} class={cx("size-3.5", TONE_ICON[props.status.tone].class)} />
      </span>
      {props.status.label}
    </span>
  );
}

export function Heading(props: { children: JSX.Element }) {
  return <h3 class="text-xs font-450 text-muted-foreground">{props.children}</h3>;
}

export function Fold(props: { title: string; open?: boolean; children: JSX.Element }) {
  return (
    <details class="group border-t border-border" open={props.open}>
      <summary class="flex cursor-pointer list-none items-center gap-1 rounded-sm px-3 py-2.5 text-xs font-450 focus-ring [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" class="contents">
          <Icon name="chevron-right" class="size-3.5 text-muted-foreground group-open:rotate-90" />
        </span>
        <span class="min-w-0 break-all">{props.title}</span>
      </summary>
      <div class="flex flex-col gap-2 px-3 pb-3 text-xs leading-4">{props.children}</div>
    </details>
  );
}

/** Said next to a decision: what it would go ahead despite. */
export function NotPassed(props: { id: string; gates: readonly GateResult[] }) {
  const open = () => notPassed(props.gates);
  return (
    <div id={props.id} class="flex flex-col gap-1.5 text-xs leading-4">
      <Show when={open().length} fallback={<p class="text-muted-foreground">Every gate that was judged has passed.</p>}>
        <p class="font-450">Gates not passed ({open().length})</p>
        <ul class="flex flex-col gap-1.5">
          <For each={open()}>
            {(gate) => (
              <li class="flex flex-col gap-1 rounded-md border border-border-strong p-2">
                <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <span class="font-450">{GATE_NAME[gate.gate]}</span>
                  <StatusBadge status={GATE_STATUS[gate.status]} />
                </div>
                <Show when={gate.reason}>
                  <p class="break-words text-muted-foreground">{gate.reason}</p>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}

/** The stored export that a final approval covers. Read only when asked for: it is the whole film. */
export function FinalVideo(props: { dir: string; evidenceId: string }) {
  const [url, setUrl] = createSignal<string | null>(null);
  const [state, setState] = createSignal<"idle" | "loading" | "error">("idle");
  let gone = false;
  onCleanup(() => {
    gone = true;
    const created = url();
    if (created) URL.revokeObjectURL(created);
  });
  const load = async () => {
    if (state() === "loading") return;
    setState("loading");
    try {
      const { bytes } = await mainBridge.call(MAIN_CHANNELS.PRODUCTION_READ_EVIDENCE, { dir: props.dir, evidenceId: props.evidenceId });
      if (!gone) setUrl(URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "video/mp4" })));
    } catch {
      if (!gone) setState("error");
    }
  };

  return (
    <Show
      when={url()}
      fallback={
        <div class="flex flex-col gap-1.5">
          <Show when={state() === "error"}>
            <p role="alert" class="text-xs leading-4 text-destructive">The final film could not be loaded.</p>
          </Show>
          <Button variant="secondary" class="w-fit" aria-disabled={state() === "loading"} onClick={() => void load()}>
            {state() === "loading" ? "Loading the film…" : state() === "error" ? "Try again" : "Load the final film"}
          </Button>
        </div>
      }
    >
      {(src) => (
        <video
          ref={(element) => queueMicrotask(() => element.focus())}
          src={src()}
          controls
          preload="metadata"
          aria-label="Final film, the file being approved"
          class="max-h-[60vh] w-full rounded-md border border-border-strong bg-black focus-ring"
          onError={() => {
            URL.revokeObjectURL(src());
            setUrl(null);
            setState("error");
          }}
        />
      )}
    </Show>
  );
}

/** A picture from main's evidence or, for a reference, from the project folder. */
export type PictureSource = { dir: string } & ({ evidenceId: string } | { path: string });

/** Loads once it scrolls into view; the blob URL is revoked when it goes. */
export function Picture(props: { source: PictureSource; alt: string; class?: string }) {
  let box!: HTMLDivElement;
  const [seen, setSeen] = createSignal(false);
  const [url, setUrl] = createSignal<string | null>(null);
  const [failed, setFailed] = createSignal(false);

  onMount(() => {
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    }, { rootMargin: "100px" });
    observer.observe(box);
    onCleanup(() => observer.disconnect());
  });

  const key = () => ("evidenceId" in props.source ? props.source.evidenceId : props.source.path);
  createEffect(on(() => [seen(), props.source.dir, key()] as const, ([visible]) => {
    if (!visible) return;
    const source = props.source;
    let created: string | null = null;
    let gone = false;
    setFailed(false);
    const load = "evidenceId" in source
      ? mainBridge.call(MAIN_CHANNELS.PRODUCTION_READ_EVIDENCE, { dir: source.dir, evidenceId: source.evidenceId }).then(({ bytes }) => new Blob([bytes as Uint8Array<ArrayBuffer>]))
      : createProjectFS(source.dir).file(source.path);
    load.then((blob) => {
      if (gone) return;
      created = URL.createObjectURL(blob);
      setUrl(created);
    }, () => {
      if (!gone) setFailed(true);
    });
    onCleanup(() => {
      gone = true;
      setUrl(null);
      if (created) URL.revokeObjectURL(created);
    });
  }));

  return (
    <div ref={box} class={cx("relative flex items-center justify-center overflow-hidden bg-accent", props.class)}>
      <Show
        when={url()}
        fallback={<span role="img" aria-label={failed() ? `${props.alt}: unavailable` : `${props.alt}: loading`} class="px-1 text-center text-xxs text-muted-foreground">{failed() ? "Picture unavailable" : "Loading…"}</span>}
      >
        {(src) => <img src={src()} alt={props.alt} class="absolute inset-0 size-full object-contain" />}
      </Show>
    </div>
  );
}
