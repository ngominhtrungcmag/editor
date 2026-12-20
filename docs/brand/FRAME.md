# Orbital Brand & Video Frame Specification (`FRAME.md`)

Canonical visual, typographic, motion, and accessibility design tokens for Orbital compositions. Every project without custom client branding inherits these rules.

## Camera-Safe Area

- **Action-safe margin**: `5%` inset from all frame edges (`actionSafePercent: 5`).
- **Title-safe margin**: `10%` horizontal inset (`horizontalPercent: 10`) and `10%` vertical inset (`verticalPercent: 10`). All text, lower thirds, and captions must stay inside the title-safe box.
- **Vertical / 9:16 portrait clearance**: reserve `14%` top and `20%` bottom clearance when targeting social feeds with platform overlays.

## Typography Scale

- **Primary font family**: `Inter, system-ui, sans-serif` (weights `400`, `600`, `700`).
- **Display**: `72px` (`line-height: 1.08`, weight `700`) — hero opening titles.
- **Headline**: `56px` (`line-height: 1.12`, weight `700`) — section headers and callouts.
- **Title**: `40px` (`line-height: 1.18`, weight `600`) — lower-third speaker names and card titles.
- **Body**: `28px` (`line-height: 1.32`, weight `400`) — supporting descriptions and subtitles.
- **Caption**: `24px` (`line-height: 1.25`, weight `600`) — minimum `16px`, never smaller than `24px` for 1080p deliverables.

## Motion Rules

- **Frame-driven only**: all animation values must derive deterministically from `frameIndex` and `fps` (`frameDrivenOnly: true`). Never use `Date.now()`, `Math.random()`, or wall-clock `requestAnimationFrame`.
- **Enter duration**: `12` frames (`enterFrames: 12`).
- **Exit duration**: `10` frames (`exitFrames: 10`).
- **Minimum readable hold**: `30` frames (`minHoldFrames: 30`) for any title or lower third.
- **Default easing**: `cubic-bezier(0.22, 1, 0.36, 1)` (decelerating editorial ease-out).

## Caption Hierarchy

- **Maximum lines**: `2` lines per cue (`maxLines: 2`).
- **Maximum characters per line**: `42` characters (`maxCharsPerLine: 42`).
- **Bottom safe margin**: `>= 10%` (`bottomSafePercent: 10`).
- **Active word highlight**: use `accent` (`#6E56CF`) or crisp weight shift on a dark scrim (`rgba(15, 23, 42, 0.78)`) rather than blurring or darkening the full frame.

## Contrast & Accessibility

- **Primary text contrast**: WCAG 2.1 AA minimum `4.5:1` against `background` (`#F8FAFC` on `#0F172A` = `17.85:1`).
- **Secondary text contrast**: WCAG 2.1 AA minimum `4.5:1` against `background` (`#CBD5E1` on `#0F172A` = `11.58:1`).
- **Large display / UI accents**: minimum `3.0:1`.
- **Flash safety**: no full-frame luminance flashes exceeding `3Hz`.

## Brand Colors

| Token | Hex | Role |
|---|---|---|
| `background` | `#0F172A` | Primary canvas backdrop |
| `surface` | `#1E293B` | Card and caption scrim surface |
| `primaryText` | `#F8FAFC` | Primary headlines and body copy |
| `secondaryText` | `#CBD5E1` | Roles, subtitles, and metadata |
| `accent` | `#6E56CF` | Accent bars, active caption highlight |
| `danger` | `#EF4444` | Error diagnostics and alerts |
| `success` | `#22C55E` | Verification and status indicators |

## Logo & Transition Rules

- **Maximum logo height**: `8%` of frame height (`maxLogoHeightPercent: 8`).
- **Minimum logo clear space**: `24px` (`minClearSpacePx: 24`) on all sides, inside the title-safe area.
- **Approved transitions**: hard cut (`0` frames), cross-dissolve (`10` frames, `defaultTransitionFrames: 10`), or directional wipe (`12` frames). Avoid gratuitous 3D flips, lens flares, or UI chrome.
