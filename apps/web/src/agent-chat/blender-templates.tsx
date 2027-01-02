/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { For, type JSX } from "solid-js";

type BlenderTemplate = {
  title: string;
  prompt: string;
  preview: () => JSX.Element;
};

const MOVE_LETTERS = "M48 49V23l9 15 9-15v26m17-26a7 7 0 0 1 7 7v12a7 7 0 0 1-14 0V30a7 7 0 0 1 7-7Zm17 0 7 26 8-26m24 0h-14v26h14m-14-13h10";

// Each brief is usable as written, with concrete subjects and timings to swap out.
const TEMPLATES: readonly BlenderTemplate[] = [
  {
    title: "Product reveal",
    prompt: "Create a 6-second, 16:9 studio reveal of an amber fragrance bottle on a sandstone plinth. Start close on the ribbed cap, arc out to a three-quarter view, then hold the front label, FIELD NOTES, for the last second. Use a warm side light and a soft reflection in the bottle. Keep the label and bottle material editable.",
    preview: () => (
      <>
        <rect width="160" height="72" fill="#2c2019" />
        <path d="M91 0h69v72H57Z" fill="#4c3225" />
        <path d="M0 57h160v15H0Z" fill="#201711" />
        <path d="m43 56 15-8h55l13 8-17 5H58Z" fill="#c29368" />
        <path d="M43 56h83v16H43Z" fill="#a67650" />
        <path d="M105 56h21v16h-21Z" fill="#785139" />
        <ellipse cx="83" cy="54" rx="24" ry="3" fill="#574033" />
        <rect x="76" y="8" width="15" height="10" rx="2" fill="#bbaa91" />
        <path d="M80 9v7m4-7v7m4-7v7" stroke="#6b5947" />
        <path d="M76 18h15c0 6 9 5 9 11v19q0 5-5 5H71q-5 0-5-5V29c0-6 10-5 10-11Z" fill="#ad522e" />
        <path d="M75 23q-5 2-5 6v17m25-20v22" fill="none" stroke="#e18350" />
        <rect x="75" y="31" width="16" height="13" rx="1" fill="#f1d7ac" />
        <path d="M79 36h8m-7 3h6" stroke="#6e4934" />
      </>
    ),
  },
  {
    title: "Kinetic type",
    prompt: 'Create a 5-second, 16:9 kinetic type shot using editable 3D text: "MAKE IT MOVE". Bring each word in on a new beat with staggered letters, a small overshoot and a quick settle. Use chunky lime lettering on charcoal, with side light that shows the extrusion. Keep the final lockup steady and readable for the last second.',
    preview: () => (
      <>
        <rect width="160" height="72" fill="#232720" />
        <path d="M0 55h160M34 0v72m92-72v72" stroke="#515740" />
        <path d="M12 37h22m-12 7h12m83-32h25m-9 6h15" stroke="#899653" stroke-width="2" />
        <g transform="translate(0 1) skewX(-12) scale(.93 1)" fill="none" stroke-linejoin="round" stroke-linecap="round">
          <path d={MOVE_LETTERS} stroke="#72792f" stroke-width="8" transform="translate(4 3)" />
          <path d={MOVE_LETTERS} stroke="#e5f184" stroke-width="6" />
        </g>
      </>
    ),
  },
  {
    title: "Seamless loop",
    prompt: "Create a seamless 4-second, 1:1 loop at 24 fps. Three blue ceramic rings tilt in sequence around the same center, with soft reflections on a dark navy stage and a locked camera. Match motion, lighting and pose across the loop boundary, without exporting a duplicate endpoint frame.",
    preview: () => (
      <>
        <rect width="160" height="72" fill="#172437" />
        <circle cx="80" cy="34" r="30" fill="#22374d" />
        <path d="M12 58h136" stroke="#2c4155" />
        <ellipse cx="80" cy="60" rx="37" ry="4" fill="#121c2a" />
        <g fill="none" stroke-width="6">
          <ellipse cx="80" cy="33" rx="27" ry="16" stroke="#547fae" transform="rotate(50 80 33)" />
          <ellipse cx="80" cy="33" rx="30" ry="12" stroke="#729ecc" transform="rotate(-33 80 33)" />
          <ellipse cx="80" cy="33" rx="32" ry="10" stroke="#a8dfeb" transform="rotate(10 80 33)" />
        </g>
        <path d="M53 28c10-6 32-2 43 3m-29-8c6-4 12-6 17-6" fill="none" stroke="#d2f6f7" stroke-linecap="round" />
      </>
    ),
  },
  {
    title: "Rigid bodies",
    prompt: "Create a 6-second, 16:9 rigid-body study: a rubber ball rolls down a ramp, clips the first of five red blocks and sets off a domino chain. Keep the ramp and final block in frame with a low three-quarter camera. Bake the simulation and check that the impacts read clearly, the blocks do not intersect, and the last block settles before the cut.",
    preview: () => (
      <>
        <rect width="160" height="72" fill="#332126" />
        <path d="M0 67 93 45l67 7v20H0Z" fill="#503336" />
        <path d="m14 37 35 22 8-2-35-22Z" fill="#e5ad83" />
        <path d="M14 37v22h35Z" fill="#785049" />
        <circle cx="31" cy="33" r="7" fill="#f1cc9c" />
        <path d="m55 54 11-8 22 11-12 4Z" fill="#e57862" />
        <path d="m55 54 21 7 12-4v6l-12 4-21-8Z" fill="#982f32" />
        <path d="m81 35 9-3 9 24-9 4Z" fill="#e57862" />
        <path d="m90 32 6 2 9 22-6 1Z" fill="#982f32" />
        <path d="m105 28 9-3v27l-9 4Zm17-3 9-3v27l-9 4Zm17-3 9-3v27l-9 4Z" fill="#e16c56" />
        <path d="m114 25 5 3v22l-5 2Zm17-3 5 3v22l-5 2Zm17-3 5 3v22l-5 2Z" fill="#982f32" />
      </>
    ),
  },
  {
    title: "Cloth reveal",
    prompt: "Create a 7-second, 16:9 shot of coral satin lifting off a small stone sculpture. Open on its covered silhouette, pull the cloth up and to the left over three seconds, then hold on the uncovered sculpture. Use a soft rim light to pick out the folds. Bake the cloth simulation and check for clipping around the sculpture.",
    preview: () => (
      <>
        <rect width="160" height="72" fill="#322534" />
        <path d="M0 58h160v14H0Z" fill="#403043" />
        <ellipse cx="95" cy="64" rx="36" ry="4" fill="#291f2c" />
        <path d="m69 59 25-34 23 34Z" fill="#dfbba0" />
        <path d="m94 25 23 34h-16Z" fill="#a5776e" />
        <path d="M71 59h44v5H71Z" fill="#895b60" />
        <path d="M9 14C42 17 47 45 76 38c22-5 31-18 53-23-8 24-30 35-53 35C39 50 35 25 9 28Z" fill="#d46e78" />
        <path d="M9 14c31 2 39 32 67 24 18-5 31-18 53-23-20 9-27 22-49 28C48 52 35 24 9 20Z" fill="#f4a495" />
        <path d="M11 25c28-3 36 25 65 25 24 0 40-11 48-24" fill="none" stroke="#903e59" />
      </>
    ),
  },
  {
    title: "Material macro",
    prompt: "Create a 5-second, 16:9 macro shot that glides past the beveled edge of a green glass prism. Keep the camera move slow and shift focus from a sharp edge highlight to the bubbles inside the glass. Light it with one broad strip light on a dark stage. Keep the shader editable and check that the bright edges retain detail.",
    preview: () => (
      <>
        <rect width="160" height="72" fill="#172b2b" />
        <path d="m0 64 160-21v29H0Z" fill="#203a38" />
        <ellipse cx="83" cy="60" rx="56" ry="6" fill="#102423" />
        <path d="m48 42 28-28 40 6 20 20-32 19-44-5Z" fill="#458774" />
        <path d="m48 42 28-28 12 23-28 17Z" fill="#82c4a2" />
        <path d="m76 14 40 6 20 20-48-3Z" fill="#8fc29a" />
        <path d="m88 37 48 3-32 19-44-5Z" fill="#468d7c" />
        <path d="m76 14 3 7 44 7-7-8Z" fill="#d0eeba" />
        <path d="m60 54 28-17 48 3m-60-26 12 23" fill="none" stroke="#d0eeba" />
        <path d="m71 53 30 2 22-11-33-2Z" fill="#2e6764" />
        <circle cx="94" cy="48" r="3" fill="none" stroke="#a2d5b7" />
        <circle cx="104" cy="46" r="2" fill="none" stroke="#c7ebbd" />
        <circle cx="112" cy="45" r="1" fill="#c7ebbd" />
      </>
    ),
  },
];

export function BlenderTemplateGallery(props: { onSelect(prompt: string): void; disabled?: boolean }) {
  return (
    <section class="@container flex min-w-0 flex-col gap-2" aria-label="Blender templates">
      <ul class="grid grid-cols-2 gap-1.5 @md:grid-cols-3" role="list">
        <For each={TEMPLATES}>
          {(template) => (
            <li class="min-w-0">
              <button
                type="button"
                disabled={props.disabled}
                onClick={() => props.onSelect(template.prompt)}
                class="focus-ring flex h-full w-full min-w-0 flex-col gap-1 rounded-md border border-border bg-secondary p-1 text-left text-xs text-foreground enabled:hover:bg-secondary-hover enabled:active:bg-secondary-pressing disabled:opacity-50"
              >
                <svg viewBox="0 0 160 72" aria-hidden="true" class="block aspect-[20/9] w-full shrink-0 rounded-sm">
                  {template.preview()}
                </svg>
                <span class="px-1 pb-0.5 font-450">{template.title}</span>
              </button>
            </li>
          )}
        </For>
      </ul>
    </section>
  );
}
