# Motion graphics timing

Numbers and habits for designed type, counters, charts and logo lockups. The
steps for making the film are in [orbital-animation.md](../../skills/orbital-animation.md);
the full curve list and the pixel-snapping rule are in [easings.md](./easings.md).
The numbers assume 30 fps and are starting points for a short beat.

## Motion table

| Role | Duration at 30 fps | Curve | Orbital construction |
| --- | ---: | --- | --- |
| Entrance | 12f / 400ms | `snappyOut`, `cubicBezier(0,0.6,0.4,1)` | A `keyframeTrack` on `opacity` and `offsetX` or `offsetY`. |
| Settle | 6f / 200ms | `expoOut`, `cubicBezier(0,1,0,1)` | Land the last position keyframe before the reading hold. |
| Stagger | 3–7f / 100–230ms | as the entrance | Offset each sibling's `start`, from the first or the focal item. |
| Reading hold | 15f plus 9f per word | none | Keep the text visible for about 0.5s plus 0.3s per word. |
| Exit | 6f / 200ms | `expoIn`, `cubicBezier(1,0,1,0)` | Shorter than the entrance, overlapping the next one. |

Finish a count or a chart in 1.2 to 1.6 seconds, or in about 70% of a shorter
clip, then hold the exact final value. A clip plays `[start, end)`: a value that
only arrives at `end` is never seen.

A move below roughly one pixel per frame sits still and jumps. Travel further, or
use opacity, blur or colour during a hold.

## Text

One title that reads as a lockup is one `<text>`. To bring its words in one by
one, give each word a `<textRange>` with its own `<solidPaint opacity>` and leave
`color` off the `<text>`, so kerning and wrapping stay real. Use separate text
nodes when the user should move the lines on their own.

At 1080×1920 keep readable copy inside `x 64–900` and `y 200–1520`.

## Transitions with a cause

| Cause | Build it in Orbital |
| --- | --- |
| Action continues | Put clips in a `<sequence>` and cut hard while the outgoing keyframe is still moving. |
| Same object changes state | Carry the same node across the cut, or match its final and first keyframes. |
| New idea begins | End the first node and start the next at the cut. Use a `dissolve` only when both shots show the same subject. |
| End of the piece | A short `fadeToBlack` on the outgoing clip, or fade the lockup. |

## Defaults that look generated

- The same fade and slide on every element.
- Linear motion on type, counters and bars.
- A title that enters, sits still and exits, with a hold not sized to its copy.
- A transition between every pair of clips.
- A chart that never shows its values.

Inspired by HyperFrames, released under Apache-2.0, and rewritten for Orbital.
