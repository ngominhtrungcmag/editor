# Motion graphics blocks

Ready parts for one title, number, chart or logo. Install one with
`orbital registry add <id> --dir <projectDir>`. To combine several in one film,
start from [13-motion-graphics.tsx](../examples/13-motion-graphics.tsx); the
[animation skill](../skills/orbital-animation.md) covers the whole job.

These source-editable blocks use the composition clock through `useTicker`.
Each component takes `width`, `height`, `start`, and `end`, and lays out its
content inside the brand safe area for landscape and portrait frames.

| Block | Required content props | Use |
| --- | --- | --- |
| `kinetic-title` | `words` | A short title whose words enter in sequence. |
| `count-up` | `from`, `to` | A number that lands on an exact final value. |
| `bar-chart` | `bars` | Proportional values with short labels. |
| `logo-sting` | `src`, `wordmark` | A supplied image and wordmark lockup. |

`bar-chart` accepts finite, non-negative values. Negative values are rejected
because this block has no signed-axis treatment.

Every block has a `.demo.tsx` composition with `@inspect` copy and colour
controls. The demo files are typechecked by `tsc -p docs/blocks --noEmit` and
by the repository `npm run check` command.

The JSX imports use the same `@diffusionstudio/jsx` specifier as the examples
and brand assets. The registry copies the block source and demo from this
directory, so the files remain editable after installation. Registry assets
under `assets/` are copied to the project's root `assets/` directory.
