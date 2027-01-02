# Motion graphics and drawing blocks

Ready parts for titles, numbers, charts, logos and vector graphics. Install one with
`orbital registry add <id> --dir <projectDir>`. To combine several in one film,
start from [13-motion-graphics.tsx](../examples/13-motion-graphics.tsx); the
[animation skill](../skills/orbital-animation.md) covers the whole job.

The title, counter, chart and logo blocks use the composition clock through
`useTicker`. They take `width`, `height`, `start` and `end`, and lay out content
inside the brand safe area for landscape and portrait frames.

| Block | Required content props | Use |
| --- | --- | --- |
| `kinetic-title` | `words` | A short title whose words enter in sequence. |
| `count-up` | `from`, `to` | A number that lands on an exact final value. |
| `bar-chart` | `bars` | Proportional values with short labels. |
| `logo-sting` | `src`, `wordmark` | A supplied image and wordmark lockup. |
| `vector-art` | `shape` or `d`, and the placement for your scene | Vector drawing, gradient fills and stroke reveals. |

`bar-chart` accepts finite, non-negative values. Negative values are rejected
because this block has no signed-axis treatment.

Every block has a `.demo.tsx` composition with `@inspect` copy and colour
controls. The demo files are typechecked by `tsc -p docs/blocks --noEmit` and
by the repository `npm run check` command.

The JSX imports use the same `@diffusionstudio/jsx` specifier as the examples
and brand assets. The registry copies the block source and demo from this
directory, so the files remain editable after installation. Registry assets
under `assets/` are copied to the project's root `assets/` directory.

## Vector drawing and fills

Run `orbital registry add vector-art --dir <projectDir>` once, then import
`Vector`, `LinearFill` and `RadialFill` from `./src/blocks/vector-art` in the
project's entry file.

```tsx
<Vector shape="arrow" x={480} y={210} width={160} height={80} start={0} end={4}>
  <LinearFill colors={[palette.light, palette.accent]} />
</Vector>
<Vector shape="check" x={280} y={210} width={100} height={80} start={1} end={4}
  stroke={palette.accent} strokeWidth={8} draw={0.6} />
```

- `Vector` has `arrow`, `diamond`, `star`, `check` and `wave` presets.
  Use `d` for a custom SVG path and `viewBox` to scale its coordinates.
  `check` and `wave` are open paths intended for strokes.
- `draw` animates path trim in seconds from the clip start. Use it with
  a stroke for a line reveal. `drawEase` defaults to `"easeInOut"`.
- `LinearFill` and `RadialFill` work under a vector, rect, text or stroke.
  Use at least two colors. Strings are evenly spaced and
  `[offset, color, opacity?]` sets an explicit stop. Placement props match
  the [native paints](../reference/jsx/paints.md).
- Define the palette once and pass its colors to all the shapes in a scene.
  For repeated geometry, keep the items in an array and use Solid's `<For>`.

The [demo](vector-art.demo.tsx) shows a gradient background, a filled icon
and a timed stroke reveal. Preview the changed times with `capture --check`.
