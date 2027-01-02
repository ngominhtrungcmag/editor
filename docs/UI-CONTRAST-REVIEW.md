# UI review: shared action and status contrast

Issue [#80](https://github.com/ngominhtrungcmag/editor/issues/80).

## Audit and evidence

Following the evon:ui-ux review (V1: objective defects, not style preferences), this
pass targets the SolidJS renderer's existing Kobalte/shadcn-inspired UI and
Tailwind v4 theme. The design system in `DESIGN.md` keeps blue primary/selected
roles, both light and dark themes, compact desktop typography and existing
layout. No redesign or handler changes are needed.

The shared token pairs in `apps/web/src/index.css` failed the 4.5:1
normal-size text contrast benchmark. Small labels occur in `Button`, `Badge`,
menu/select highlighted states, selected chat choices and text selections.
These are addressable by the theme rather than changes to each layout.

Contrast ratios below use the sRGB relative-luminance formula with alpha
composited onto the theme's background; rounded to two decimal places.

| State | Light before → after | Dark before → after |
| --- | ---: | ---: |
| Primary fill and label | 3.03 → 5.08 | 3.03 → 5.08 |
| Selected (tertiary) fill and label | 2.67 → 4.87 | 8.65 → 8.65 |
| Text selection | 2.67 → 4.87 | 8.65 → 8.65 |
| Secondary badge | 1.14 → 16.20 | 14.57 → 14.57 |
| Destructive action fill and label | 4.38 → 6.38 | 4.38 → 6.38 |
| Destructive status badge | 1.23 → 7.16 | 12.79 → 12.79 |
| Success status badge | 1.23 → 7.41 | 13.21 → 13.21 |

The previous destructive foreground existed as a CSS variable but was missing
from Tailwind's theme exports. The fix exports it, separates the destructive
solid action from the standalone error text, and separates standalone blue
ink from the solid primary fill so improving light-on-blue does not make links
difficult to read in dark mode. Primary badges and filled icons use the same
foreground role as primary buttons; the selected/destructive button outline
uses its contrasting foreground when keyboard-focused.

## Verification

```sh
node --test tests/ui-theme-contrast.test.mjs
```

The existing read-only architecture workflow also runs this check on pull
requests and main branch pushes without installing workspace dependencies.
The no-dependency regression uses actual CSS declarations, resolves aliases,
checks the Tailwind mapping and verifies enabled normal-size text pairs across
background, card and popover surfaces in both themes (including normal,
hover and pressed fills). It does not test browser layout or assert disabled
text contrast.

Before/after token state specimens were also rendered in headless Chromium
at 960 × 620 and visually compared: the original blue hue and red/green
status roles remain, but light-mode labels no longer disappear into the pale
badges. The specimens use actual source token definitions and representative
labels; they are **not** full editor screenshots. The full workspace dependency
install, compiled Tailwind/renderer, keyboard traversal, Electron native
vibrancy and resizing/overflow audits were not run in the constrained review
environment. Verify these on the actual application before closing the issue
or claiming overall accessibility compliance.
