/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Film tab: what the production harness in main reports about this
// project's film, and the decisions only a person may take. Nothing here is
// computed about the film; it shows the ProductionView.

import { For, Match, Show, Switch, createEffect, createSignal, on, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { useWorld } from "@orbital/koota-solid";
import { toast } from "somoto";

import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import { SidebarTabs } from "@/agent-chat/sidebar-tabs";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useProject } from "@/context/project";
import { errorCode, mainBridge } from "@/lib/ipc";
import { Contract, References, Requirements } from "./contract";
import { PRODUCTION_STATUS, SHOT_STATUS, deliveryText, sortShots, usageRows, words, type Place } from "./model";
import { FinalVideo, Fold, Heading, NotPassed, Picture, StatusBadge } from "./parts";
import { revealInEditor } from "./reveal";
import { Gates, ShotDetail, type ShotActions } from "./shot";

import type { ProductionView, ShotView } from "@orbital/dapi";

// Outlives the panel, so a trip to another tab comes back to the same shot.
const [openShot, setOpenShot] = createSignal<string | null>(null);

const date = (at: string) => new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const activity = (job: { kind: string; shot: string | null; startedAt: string }) => `${words(job.kind)}${job.shot ? ` of ${job.shot}` : ""}, started ${date(job.startedAt)}`;

export function ProductionPanel() {
  const project = useProject();
  const world = useWorld();
  const [data, setData] = createStore<{ view: ProductionView | null }>({ view: null });
  const [status, setStatus] = createSignal<"loading" | "ready" | "error">("loading");
  const [error, setError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  const [pending, setPending] = createSignal(false);
  let latest = 0;

  const load = async () => {
    const dir = project.dir();
    if (!dir) return;
    const request = ++latest;
    try {
      const view = await mainBridge.call(MAIN_CHANNELS.PRODUCTION_VIEW, { dir });
      if (request !== latest) return;
      setData("view", reconcile(view, { key: "id" }));
      setStatus("ready");
    } catch (cause) {
      if (request !== latest) return;
      setError((cause as Error).message);
      setStatus("error");
    }
  };

  createEffect(on(() => project.dir(), () => {
    setData("view", null);
    setStatus("loading");
    setNotice("");
    void load();
  }));
  onCleanup(mainBridge.handle(MAIN_CHANNELS.PRODUCTION_CHANGED, ({ dir }) => {
    if (dir === project.dir()) void load();
  }));

  /** Main confirms with the person itself; this only says which state they were looking at. */
  const decide = async (call: (base: { dir: string; productionId: string; stateHash: string }) => Promise<ProductionView>) => {
    const view = data.view;
    if (!view || pending()) return;
    const base = { dir: project.dir(), productionId: view.id, stateHash: view.stateHash };
    setPending(true);
    setNotice("");
    try {
      const next = await call(base);
      if (base.dir === project.dir()) {
        latest++;
        setData("view", reconcile(next, { key: "id" }));
      }
    } catch (cause) {
      await load();
      if (data.view && data.view.stateHash !== base.stateHash) setNotice("The film changed while you were looking at it, so nothing was decided. This is the current state.");
      else if (errorCode(cause) !== "canceled") toast.error("Could not record the decision", { description: (cause as Error).message });
    } finally {
      setPending(false);
    }
  };

  const show = (place: Place) => {
    try {
      const missing = revealInEditor(world, place);
      if (missing.length) toast.warning("Could not select every node", { description: missing.join(", ") });
    } catch (cause) {
      toast.error("Could not show this in the editor", { description: (cause as Error).message });
    }
  };

  const actions: ShotActions = {
    approve: (shotId, approve) => void decide((base) => mainBridge.call(MAIN_CHANNELS.PRODUCTION_APPROVE_SHOT, { ...base, shotId, approve })),
    grantRetries: (shotId) => void decide((base) => mainBridge.call(MAIN_CHANNELS.PRODUCTION_GRANT_RETRIES, { ...base, shotId })),
    show,
  };

  return (
    <div class="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="production-panel">
      <div class="flex h-12 shrink-0 items-center border-y border-border px-4 [[data-platform=win32]_&]:border-t-0">
        <SidebarTabs />
      </div>
      <div class="min-h-0 flex-1 select-text overflow-y-auto" aria-busy={status() === "loading" || pending()}>
        <Show when={status() === "ready" && notice()}>
          <p role="alert" class="m-3 rounded-md border border-border-strong p-2 text-xs leading-4">{notice()}</p>
        </Show>
        <Switch>
          <Match when={status() === "loading"}>
            <p role="status" class="px-6 py-10 text-center text-xs text-muted-foreground">Loading the film…</p>
          </Match>
          <Match when={status() === "error"}>
            <div role="alert" class="m-3 flex flex-col gap-2 rounded-md border border-border-strong p-3 text-xs leading-4">
              <p class="font-450">Could not read the film production</p>
              <p class="break-words text-muted-foreground">{error()}</p>
              <Button variant="secondary" class="w-fit" onClick={() => { setStatus("loading"); void load(); }}>Try again</Button>
            </div>
          </Match>
          <Match when={!data.view}>
            <div class="flex flex-col items-center gap-1 px-6 py-10 text-center">
              <Icon name="video" class="text-muted-foreground" />
              <h2 class="text-xs font-450">No film production yet</h2>
              <p class="text-xs leading-4 text-muted-foreground">Ask the agent in Chat to produce a film in this project. Its brief, shots and reviews will appear here for you to approve.</p>
            </div>
          </Match>
          <Match when={data.view}>
            {(view) => (
              <Show
                when={view().shots.find((shot) => shot.id === openShot())}
                fallback={<Overview dir={project.dir()} view={view()} pending={pending()} decide={decide} actions={actions} />}
              >
                {(shot) => (
                  <ShotDetail
                    dir={project.dir()}
                    shot={shot()}
                    pending={pending()}
                    actions={actions}
                    onBack={() => {
                      const id = shot().id;
                      setOpenShot(null);
                      document.querySelector<HTMLElement>(`[data-shot="${CSS.escape(id)}"]`)?.focus();
                    }}
                  />
                )}
              </Show>
            )}
          </Match>
        </Switch>
      </div>
    </div>
  );
}

function Overview(props: {
  dir: string;
  view: ProductionView;
  pending: boolean;
  decide(call: (base: { dir: string; productionId: string; stateHash: string }) => Promise<ProductionView>): Promise<void>;
  actions: ShotActions;
}) {
  const intent = () => props.view.intent;

  return (
    <div class="flex flex-col">
      <div class="flex flex-col gap-2 p-3">
        <StatusBadge status={PRODUCTION_STATUS[props.view.state]} />
        <Show when={props.view.running}>
          {(job) => <p role="status" class="text-xs leading-4">Running now: {activity(job())}</p>}
        </Show>
        <Show when={props.view.interrupted.length}>
          <ul class="text-xs leading-4">
            <For each={props.view.interrupted}>{(job) => <li>Interrupted: {activity(job)}</li>}</For>
          </ul>
        </Show>
        <Show when={props.view.missing.length} fallback={<p class="text-xs">Nothing is missing. The film is ready.</p>}>
          <Heading>Still missing before the film is ready</Heading>
          <ul class="list-disc pl-4 text-xs leading-4">
            <For each={props.view.missing}>{(item) => <li class="break-words">{item}</li>}</For>
          </ul>
        </Show>
        <Show when={props.view.decisions.approvePlan}>
          <p class="text-xs leading-4 text-muted-foreground">Read what will be enforced, in the brief and each shot contract. Approve plan comes after them.</p>
        </Show>
        <Show when={props.view.final?.evidenceId} keyed>
          {(evidenceId) => <FinalVideo dir={props.dir} evidenceId={evidenceId} />}
        </Show>
        <Show when={props.view.decisions.approveFinal}>
          <NotPassed id="final-gates" gates={props.view.gates} />
          <Button class="w-fit" aria-describedby="final-gates" disabled={props.pending} onClick={() => void props.decide((base) => mainBridge.call(MAIN_CHANNELS.PRODUCTION_APPROVE_FINAL, base))}>Approve final film</Button>
        </Show>
      </div>

      <Fold title="Brief" open={props.view.decisions.approvePlan}>
        <Field name="Objective" text={intent().objective} />
        <Field name="Audience" text={intent().audience} />
        <Field name="Story" text={intent().narrative} />
        <Field name="Delivery" text={deliveryText(intent().delivery)} />
        <For each={Object.entries(intent().direction)}>{([name, text]) => <Field name={words(name)} text={text} />}</For>
        <Field name="Palette" text={intent().palette.join(", ")} />
        <Field name="Typography" text={intent().typography.join(", ")} />
        <Requirements title="Must have, in the whole film" items={intent().mandatory} />
        <Requirements title="Must not have" empty="Nothing is prohibited." items={intent().prohibitions} />
        <Field name="Preferences" text={intent().preferences.join("; ")} />
        <References items={intent().references} />
      </Fold>

      <section class="flex flex-col gap-1 border-t border-border p-2" aria-label="Shots">
        <div class="px-1"><Heading>Shots ({props.view.shots.length})</Heading></div>
        <Show when={props.view.shots.length} fallback={<p class="px-1 text-xs text-muted-foreground">No shots planned yet.</p>}>
          <ul class="flex flex-col gap-0.5">
            <For each={sortShots(props.view.shots)}>{(shot) => <li><ShotRow dir={props.dir} shot={shot} /></li>}</For>
          </ul>
        </Show>
      </section>

      <Show when={props.view.shots.length}>
        <section class="border-t border-border" aria-label="Shot contracts">
          <div class="px-3 py-2"><Heading>What will be enforced, shot by shot</Heading></div>
          <For each={sortShots(props.view.shots).map(({ id }) => id)}>
            {(id) => (
              <Fold title={id} open={props.view.decisions.approvePlan}>
                <Show when={props.view.shots.find((shot) => shot.id === id)}>{(shot) => <Contract contract={shot().contract} />}</Show>
              </Fold>
            )}
          </For>
        </section>
      </Show>

      <Show when={props.view.decisions.approvePlan}>
        <div class="border-t border-border p-3">
          <Button class="w-fit" disabled={props.pending} onClick={() => void props.decide((base) => mainBridge.call(MAIN_CHANNELS.PRODUCTION_APPROVE_PLAN, base))}>Approve plan</Button>
        </div>
      </Show>

      <Show when={props.view.gates.length}>
        <section class="flex flex-col gap-2 border-t border-border p-3" aria-label="Whole film checks">
          <Heading>Whole film checks</Heading>
          <Gates gates={props.view.gates} shot={null} onShow={props.actions.show} />
        </section>
      </Show>

      <Fold title="History">
        <Show when={props.view.history.length} fallback={<p class="text-muted-foreground">Nothing has happened yet.</p>}>
          <ol class="flex flex-col gap-2">
            <For each={props.view.history}>
              {(entry) => (
                <li>
                  <p class="break-words">{entry.text}</p>
                  <p class="text-muted-foreground">{date(entry.at)}{entry.shot ? ` · ${entry.shot}` : ""}</p>
                </li>
              )}
            </For>
          </ol>
        </Show>
      </Fold>

      <Fold title={`Checkpoints (${props.view.checkpoints.length})`}>
        <Show when={props.view.checkpoints.length} fallback={<p class="text-muted-foreground">No checkpoints yet.</p>}>
          <ul class="flex flex-col gap-2">
            <For each={props.view.checkpoints}>
              {(checkpoint) => (
                <li class="flex items-center justify-between gap-2">
                  <div class="min-w-0">
                    <p class="truncate">{checkpoint.shot ?? "Whole film"}</p>
                    <p class="text-muted-foreground">{date(checkpoint.createdAt)}</p>
                  </div>
                  <Button
                    variant="secondary"
                    disabled={props.pending}
                    aria-label={`Restore checkpoint of ${checkpoint.shot ?? "the whole film"} from ${date(checkpoint.createdAt)}`}
                    onClick={() => void props.decide((base) => mainBridge.call(MAIN_CHANNELS.PRODUCTION_RESTORE_CHECKPOINT, { ...base, checkpointId: checkpoint.id }))}
                  >
                    Restore
                  </Button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Fold>

      <Fold title="Usage">
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
          <For each={usageRows(props.view.usage)}>
            {([name, value]) => (
              <>
                <dt class="text-muted-foreground">{name}</dt>
                <dd>{value}</dd>
              </>
            )}
          </For>
        </dl>
      </Fold>
    </div>
  );
}

function ShotRow(props: { dir: string; shot: ShotView }) {
  const cover = () => {
    const pictures = props.shot.render?.pictures;
    return pictures?.[Math.floor(pictures.length / 2)];
  };
  return (
    <button type="button" data-shot={props.shot.id} class="flex w-full items-start gap-2 rounded-md p-1 text-left hover:bg-accent focus-ring" onClick={() => setOpenShot(props.shot.id)}>
      <div class="h-12 w-20 shrink-0 overflow-hidden rounded-sm border border-border-strong">
        <Show when={cover()} fallback={<div class="flex size-full items-center justify-center bg-accent text-xxs text-muted-foreground">No picture</div>}>
          {(picture) => <Picture source={{ dir: props.dir, evidenceId: picture().evidenceId }} alt="" class="size-full" />}
        </Show>
      </div>
      <span class="flex min-w-0 flex-1 flex-col gap-1">
        <span class="truncate text-xs font-450">{props.shot.id}</span>
        <StatusBadge status={SHOT_STATUS[props.shot.state]} />
        <span class="text-xs text-muted-foreground">Retries {props.shot.retries.used} of {props.shot.retries.budget}</span>
      </span>
    </button>
  );
}

function Field(props: { name: string; text: string }) {
  return (
    <Show when={props.text}>
      <div>
        <p class="text-muted-foreground">{props.name}</p>
        <p class="break-words">{props.text}</p>
      </div>
    </Show>
  );
}
