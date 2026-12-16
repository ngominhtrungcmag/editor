import { createSignal, For, Index, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { Rect as ExplicitRect } from "@diffusionstudio/jsx";
import receiver, { ReceiverTile } from "./nested/receiver.js";
import { Tile, cycle, order } from "./nested";
import type { Unavailable } from "type-only-module";
import "./setup.js";

export { order };
export const readCycle = cycle;
export const commonJsReceiver = () => receiver.ReceiverTile === ReceiverTile && ReceiverTile();
export const esmReceiver = this;
export const load = () => import("./lazy.js");
export const loadStore = () => import("solid-js/store");

/** @inspect number path="Layout / Inset" min=-5 max=0x20 step=.5 */
const inset: number = (-(2));
// @inspect select label=Shade options="red, blue"
const shade = "red";
const [show, setShow] = createSignal(1);
const [state, setState] = createStore({ x: 3 });
export { setShow, setState };
export const reads = () => ({ inset, shade, shadowed: ((inset: string) => inset)("local") });

function _orbitalJsx() { return <group id="local-runtime-binding"/>; }
function Rect() { return <ellipse id="local-rect"/>; }
function _read() { return "local getter binding"; }
function useElement(node: unknown, read: () => string) {
  (node as { props: Record<string, string> }).props.directive = read();
}
let captured: { tag: string };
export const refTag = () => captured.tag;

export default function Project() {
  return <stage id="main">
    <scene duration={5}>
      <rect {...state} id="rect" x={state.x + inset} fill={shade}/>
      <_orbitalJsx/>
      <Rect/>
      <ExplicitRect id="alias"/>
      <Tile color={shade}/>
      <For each={["A", "B"]}>{(name, index) => <text id="label" x={index()}>{name} &amp; {shade}</text>}</For>
      <Index each={[11]}>{(value) => <rect id="index" x={value()}/>}</Index>
      <Show when={show() > 0} fallback={<ellipse id="fallback"/>}>
        <group id="shown"><rect id="nested-pin"/></group>
      </Show>
      <html>
        <div use:useElement={_read()} ref={captured}>
          <svg><defs><clipPath id="clip"><path d="M 0 0"/></clipPath></defs><rect id="svg-rect"/></svg>
          {show() > 0 && <span id="inside">visible</span>}
          <span id="after">{state.x}</span>
        </div>
      </html>
      <For each={[1]}>{() => <group id="outer-loop"><Index each={[1]}>{() => <rect id="inner-loop"/>}</Index></group>}</For>
      <html>
        <svg><svg:g id="namespaced" use:useElement={_read()}/></svg>
        <div id="reactive-props" innerHTML={show() > 0 ? "<input>" : ""} title={shade}/>
      </html>
    </scene>
  </stage>;
}

export function SiblingProps() {
  return <div>
    <div id="sibling-html" innerHTML={show() > 0 ? "<input>" : ""}/>
    <span id="sibling-title" title={shade}/>
  </div>;
}
