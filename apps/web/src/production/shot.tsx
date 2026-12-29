/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// One shot: its contact sheet, its gates and defects, the person's decisions,
// and the large frame review.

import { For, Show, createMemo, createSignal, onMount } from "solid-js";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Contract } from "./contract";
import { GATE_NAME, GATE_STATUS, SHOT_STATUS, defectPlace, frameLabel, nearestPicture, regionStyle, words, type Place } from "./model";
import { Fold, Heading, NotPassed, Picture, StatusBadge } from "./parts";

import type { Defect, GateResult, ProductionPicture, ShotView } from "@orbital/dapi";

export type ShotActions = {
  approve(shotId: string, approve: boolean): void;
  grantRetries(shotId: string): void;
  show(place: Place): void;
};

const aspect = (render: { width: number; height: number }) => ({ "aspect-ratio": `${render.width} / ${render.height}` });

export function ShotDetail(props: { dir: string; shot: ShotView; pending: boolean; actions: ShotActions; onBack(): void }) {
  let back!: HTMLButtonElement;
  // The frame the large review is on; null while it is closed.
  const [reviewing, setReviewing] = createSignal<number | null>(null);
  onMount(() => back.focus());

  const pictures = () => props.shot.render?.pictures ?? [];
  const defects = createMemo(() => props.shot.review?.gates.flatMap((gate) => gate.defects) ?? []);
  const review = (frame: number | null) => setReviewing(nearestPicture(pictures(), frame));

  return (
    <div class="flex flex-col">
      <div class="flex flex-col gap-2 p-3">
        <button ref={back} type="button" class="-ml-1 flex w-fit items-center gap-0.5 rounded-sm pr-1 text-xs text-muted-foreground hover:text-foreground focus-ring" onClick={() => props.onBack()}>
          <Icon name="caret-left" class="size-4" />
          All shots
        </button>
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="min-w-0 break-all text-xs font-450">{props.shot.id}</h2>
          <StatusBadge status={SHOT_STATUS[props.shot.state]} />
        </div>
        <p class="text-xs leading-4">{props.shot.contract.purpose}</p>
        <p class="text-xs text-muted-foreground">
          Retries used: {props.shot.retries.used} of {props.shot.retries.budget}. Frames {props.shot.contract.start} to {props.shot.contract.end - 1} of scene {props.shot.contract.scene}.
        </p>
        <Show when={props.shot.review?.hold}>
          <p class="rounded-md border border-border-strong p-2 text-xs leading-4">{props.shot.review?.hold}</p>
        </Show>
        <Show when={(props.shot.decisions.approve || props.shot.decisions.reject) && props.shot.review}>
          {(verdict) => <NotPassed id="shot-gates" gates={verdict().gates} />}
        </Show>
        <Show when={props.shot.decisions.approve || props.shot.decisions.reject || props.shot.decisions.grantRetries}>
          <div class="flex flex-wrap gap-2 pt-1">
            <Show when={props.shot.decisions.approve}>
              <Button aria-describedby="shot-gates" disabled={props.pending} onClick={() => props.actions.approve(props.shot.id, true)}>Approve shot</Button>
            </Show>
            <Show when={props.shot.decisions.reject}>
              <Button variant="secondary" aria-describedby="shot-gates" disabled={props.pending} onClick={() => props.actions.approve(props.shot.id, false)}>Reject shot</Button>
            </Show>
            <Show when={props.shot.decisions.grantRetries}>
              <Button variant="secondary" disabled={props.pending} onClick={() => props.actions.grantRetries(props.shot.id)}>Grant retries</Button>
            </Show>
          </div>
        </Show>
      </div>

      <Fold title="Contract: what is enforced">
        <Contract contract={props.shot.contract} />
      </Fold>

      <section class="flex flex-col gap-2 border-t border-border p-3" aria-label="Latest render">
        <Heading>Latest render</Heading>
        <Show when={props.shot.render} fallback={<p class="text-xs text-muted-foreground">Nothing has been rendered yet.</p>}>
          {(render) => (
            <ul class="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2">
              <For each={render().pictures}>
                {(picture, index) => (
                  <li>
                    <button type="button" class="flex w-full flex-col gap-1 rounded-md text-left focus-ring" onClick={() => setReviewing(index())}>
                      <div class="w-full overflow-hidden rounded-md border border-border-strong" style={aspect(render())}>
                        <Picture source={{ dir: props.dir, evidenceId: picture.evidenceId }} alt={frameLabel(picture)} class="size-full" />
                      </div>
                      <span class="text-xs font-450">{frameLabel(picture)}</span>
                      <Show when={picture.why}>
                        <span class="text-xs leading-4 text-muted-foreground">{picture.why}</span>
                      </Show>
                    </button>
                  </li>
                )}
              </For>
            </ul>
          )}
        </Show>
      </section>

      <section class="flex flex-col gap-2 border-t border-border p-3" aria-label="Gates">
        <Heading>Gates</Heading>
        <Show
          when={props.shot.review}
          fallback={<p class="text-xs text-muted-foreground">{props.shot.render ? "This render waits for its verdict." : "Gates run after the first render."}</p>}
        >
          {(verdict) => (
            <>
              <Gates gates={verdict().gates} shot={props.shot} onShow={props.actions.show} onPicture={pictures().length ? (defect) => review(defect.frame) : undefined} />
              <Show when={verdict().reviewer}>
                <p class="text-xs text-muted-foreground">Reviewed by {verdict().reviewer}</p>
              </Show>
            </>
          )}
        </Show>
      </section>

      <Dialog open={reviewing() !== null} onOpenChange={(open) => !open && setReviewing(null)}>
        <DialogPortal>
          <DialogContent class="flex max-h-[calc(100vh-2rem)] flex-col gap-3 overflow-y-auto p-4 sm:max-w-[min(1200px,calc(100vw-4rem))]">
            <DialogTitle class="pr-8">Frame review: {props.shot.id}</DialogTitle>
            <Show when={props.shot.render}>
              {(render) => (
                <FrameReview
                  dir={props.dir}
                  shot={props.shot}
                  render={render()}
                  defects={defects()}
                  index={Math.min(reviewing() ?? 0, render().pictures.length - 1)}
                  onIndex={setReviewing}
                  onShow={(place) => {
                    setReviewing(null);
                    props.actions.show(place);
                  }}
                />
              )}
            </Show>
          </DialogContent>
        </DialogPortal>
      </Dialog>
    </div>
  );
}

function FrameReview(props: {
  dir: string;
  shot: ShotView;
  render: NonNullable<ShotView["render"]>;
  defects: Defect[];
  index: number;
  onIndex(index: number): void;
  onShow(place: Place): void;
}) {
  const picture = (): ProductionPicture | undefined => props.render.pictures[props.index];
  // A defect that names no frame holds for every picture.
  const here = createMemo(() => props.defects.filter((defect) => defect.frame === null || defect.frame === picture()?.frame));
  const boxed = createMemo(() => here().filter((defect) => defect.region));
  const elsewhere = createMemo(() => [...new Set(props.defects.flatMap((defect) => (defect.frame === null || props.render.pictures.some((item) => item.frame === defect.frame) ? [] : [defect.frame])))]);
  const step = (by: number) => props.onIndex(Math.max(0, Math.min(props.render.pictures.length - 1, props.index + by)));

  return (
    <Show when={picture()} fallback={<p class="text-xs text-muted-foreground">This render has no pictures.</p>}>
      {(current) => (
        <div
          class="flex flex-col gap-3"
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            // The editor's own arrow shortcuts listen on the window: keep them from seeking behind the dialog.
            event.stopPropagation();
            step(event.key === "ArrowLeft" ? -1 : 1);
          }}
        >
          <div class="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="icon-square" aria-label="Previous picture" aria-disabled={props.index === 0} class="aria-disabled:opacity-50" onClick={() => step(-1)}>
              <Icon name="caret-left" />
            </Button>
            <Button variant="secondary" size="icon-square" aria-label="Next picture" aria-disabled={props.index === props.render.pictures.length - 1} class="aria-disabled:opacity-50" onClick={() => step(1)}>
              <Icon name="caret-right" />
            </Button>
            <p role="status" class="text-xs">
              <span class="font-450">{frameLabel(current())}</span>
              <span class="text-muted-foreground"> · {props.index + 1} of {props.render.pictures.length}{current().why ? ` · ${current().why}` : ""}</span>
            </p>
          </div>

          <div class="grid items-start gap-3" classList={{ "md:grid-cols-2": props.shot.contract.references.length > 0 }}>
            <figure class="flex min-w-0 flex-col gap-1">
              <Show when={props.shot.contract.references.length}>
                <figcaption class="text-xs font-450">Render</figcaption>
              </Show>
              <div class="relative mx-auto w-full overflow-hidden" style={{ ...aspect(props.render), "max-width": `calc(60vh * ${props.render.width / props.render.height})` }}>
                <Picture source={{ dir: props.dir, evidenceId: current().evidenceId }} alt={`Render, ${frameLabel(current())}`} class="size-full" />
                <For each={boxed()}>
                  {(defect, index) => (
                    <div aria-hidden="true" class="pointer-events-none absolute border-2 border-white outline-2 outline-black" style={regionStyle(defect.region!)}>
                      <span class="absolute top-0 left-0 bg-black px-1 text-xs font-450 text-white">{index() + 1}</span>
                    </div>
                  )}
                </For>
              </div>
            </figure>
            <Show when={props.shot.contract.references.length}>
              <div class="flex min-w-0 flex-col gap-3">
                <For each={props.shot.contract.references}>
                  {(reference) => (
                    <figure class="flex flex-col gap-1">
                      <figcaption class="text-xs font-450">{words(reference.kind)}</figcaption>
                      <div class="mx-auto w-full" style={{ ...aspect(props.render), "max-width": `calc(60vh * ${props.render.width / props.render.height})` }}>
                        <Picture source={{ dir: props.dir, path: reference.path }} alt={`${words(reference.kind)} ${reference.path}`} class="size-full" />
                      </div>
                      <p class="break-all text-xs text-muted-foreground">{reference.note ?? reference.path}</p>
                    </figure>
                  )}
                </For>
              </div>
            </Show>
          </div>

          <Show when={elsewhere().length}>
            <p class="text-xs text-muted-foreground">No picture of frame {elsewhere().join(", ")}, where defects were found.</p>
          </Show>
          <Show when={here().length} fallback={<p class="text-xs text-muted-foreground">No defects recorded on this picture.</p>}>
            <ul class="flex flex-col gap-2" aria-label="Defects on this picture">
              <For each={here()}>
                {(defect) => (
                  <DefectCard defect={defect} number={boxed().indexOf(defect) + 1 || undefined} shot={props.shot} onShow={props.onShow} />
                )}
              </For>
            </ul>
          </Show>
        </div>
      )}
    </Show>
  );
}

export function Gates(props: { gates: GateResult[]; shot: ShotView | null; onShow(place: Place): void; onPicture?(defect: Defect): void }) {
  // Trouble first; gates that passed cleanly fold into one line each.
  const ordered = createMemo(() => [...props.gates].sort((a, b) => Number(quiet(a)) - Number(quiet(b))));
  return (
    <ul class="flex flex-col gap-1.5">
      <For each={ordered()}>
        {(gate) => (
          <li class="flex flex-col gap-1.5" classList={{ "rounded-md border border-border-strong p-2": !quiet(gate) }}>
            <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <span class="text-xs font-450">{GATE_NAME[gate.gate]}</span>
              <StatusBadge status={GATE_STATUS[gate.status]} />
            </div>
            <Show when={gate.reason}>
              <p class="break-words text-xs leading-4 text-muted-foreground">{gate.reason}</p>
            </Show>
            <Show when={gate.defects.length}>
              <ul class="flex flex-col gap-2">
                <For each={gate.defects}>
                  {(defect) => <DefectCard defect={defect} shot={props.shot} onShow={props.onShow} onPicture={props.onPicture} />}
                </For>
              </ul>
            </Show>
          </li>
        )}
      </For>
    </ul>
  );
}

const quiet = (gate: GateResult) => (gate.status === "PASS" || gate.status === "NOT_APPLICABLE") && !gate.defects.length;

function DefectCard(props: { defect: Defect; number?: number; shot: ShotView | null; onShow(place: Place): void; onPicture?(defect: Defect): void }) {
  const place = () => defectPlace(props.defect, props.shot);
  const facts = () => [
    ["Measured", props.defect.measured],
    ["Expected", props.defect.expected],
    ["Repair", props.defect.repair],
  ].filter((fact): fact is [string, string] => fact[1] !== null);
  return (
    <li class="flex flex-col gap-1 border-l-2 border-border-strong pl-2 text-xs leading-4">
      <p class="break-words">
        <Show when={props.number}>
          <span class="mr-1 rounded-sm bg-foreground px-1 font-450 text-background">{props.number}</span>
        </Show>
        <span class="font-450">{words(props.defect.severity)}: </span>
        {props.defect.message}
      </p>
      <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
        <Show when={props.defect.frame !== null}>
          <dt class="text-muted-foreground">Frame</dt>
          <dd>{props.defect.frame}</dd>
        </Show>
        <For each={facts()}>
          {([name, value]) => (
            <>
              <dt class="text-muted-foreground">{name}</dt>
              <dd class="break-words">{value}</dd>
            </>
          )}
        </For>
      </dl>
      <div class="flex flex-wrap gap-2">
        <Show when={place()}>
          {(where) => <Button variant="secondary" size="small" onClick={() => props.onShow(where())}>Show in editor</Button>}
        </Show>
        <Show when={props.onPicture}>
          <Button variant="secondary" size="small" onClick={() => props.onPicture?.(props.defect)}>Show on picture</Button>
        </Show>
      </div>
    </li>
  );
}
