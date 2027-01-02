/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Everything a person agrees to when they approve a plan. All of it is the
// author's text: rendered as text, never as markup.

import { For, Show, type JSX } from "solid-js";

import { Icon } from "@/components/ui/icon";
import { GATE_NAME, checkGate, checkText, frameRange, words } from "./model";

import type { GateId, Reference, Severity, ShotContract } from "@orbital/dapi";

function Part(props: { title: string; empty?: string; count: number; children: JSX.Element }) {
  return (
    <Show when={props.count || props.empty}>
      <div>
        <p class="text-muted-foreground">{props.title}</p>
        <Show when={props.count} fallback={<p>{props.empty}</p>}>{props.children}</Show>
      </div>
    </Show>
  );
}

const List = <T,>(props: { items: readonly T[]; children(item: T): JSX.Element }) => (
  <ul class="flex list-disc flex-col gap-1 pl-4">
    <For each={props.items}>{(item) => <li class="break-words">{props.children(item)}</li>}</For>
  </ul>
);

const Enforced = (props: { gate: GateId; severity: Severity }) => (
  <span class="block text-muted-foreground">{words(props.severity)} · {GATE_NAME[props.gate]}</span>
);

export function Requirements(props: { title: string; empty?: string; items: readonly { gate: GateId; severity: Severity; text: string }[] }) {
  return (
    <Part title={props.title} empty={props.empty} count={props.items.length}>
      <List items={props.items}>{(item) => <>{item.text}<Enforced gate={item.gate} severity={item.severity} /></>}</List>
    </Part>
  );
}

export function References(props: { items: readonly Reference[] }) {
  return (
    <Part title="References" count={props.items.length}>
      <List items={props.items}>
        {(item) => <>{words(item.kind)}: <span class="break-all">{item.path}</span><Show when={item.note}><span class="block">{item.note}</span></Show></>}
      </List>
    </Part>
  );
}

export function Contract(props: { contract: ShotContract }) {
  const shot = () => props.contract;
  return (
    <>
      <p class="break-words">{shot().purpose}</p>
      <p class="break-words text-muted-foreground">Scene {shot().scene}, {frameRange(shot().start, shot().end)}.</p>
      {/* First, because these are the only lines that make the plan easier to pass. */}
      <Show when={shot().allowedDeviations.length} fallback={<p>No allowed deviations.</p>}>
        <div class="flex flex-col gap-1 rounded-md border border-primary p-2">
          <p class="flex items-center gap-1 font-450">
            <span aria-hidden="true" class="contents"><Icon name="alert-warning" class="size-3.5 shrink-0 text-primary-ink" /></span>
            Allowed deviations: these loosen the plan
          </p>
          <List items={shot().allowedDeviations}>{(text) => text}</List>
        </div>
      </Show>
      <Requirements title="Requirements" items={shot().requirements} />
      <Requirements title="Forbidden" empty="Nothing extra is forbidden." items={shot().forbidden} />
      <Part title="Measured checks" empty="Nothing is measured." count={shot().checks.length}>
        <List items={shot().checks}>{(check) => <>{checkText(check)}<Enforced gate={checkGate(check)} severity={check.severity} /></>}</List>
      </Part>
      <Part title="Continuity with other shots" count={shot().continuity.length}>
        <List items={shot().continuity}>
          {(item) => <><span class="font-450">{item.key}</span>: {item.state}<Show when={item.change}><span class="block">Changes: {item.change}</span></Show></>}
        </List>
      </Part>
      <Part title="Keyframes that must be looked at" count={shot().keyframes.length}>
        <p class="break-words">Frames {shot().keyframes.join(", ")}</p>
      </Part>
      <Part title="Subjects" count={shot().subjects.length}>
        <List items={shot().subjects}>
          {(item) => (
            <>
              <span class="font-450">{item.id}</span>: {item.description}
              <span class="block break-all text-muted-foreground">{item.node}{item.object3d ? `, 3D object ${item.object3d}` : ""}</span>
            </>
          )}
        </List>
      </Part>
      <References items={shot().references} />
    </>
  );
}
