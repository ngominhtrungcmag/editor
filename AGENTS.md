# Orbital Studio release channels

Orbital has two installable channels.

- **Beta** is the development channel. It may contain unfinished work and uses
  prerelease versions such as `0.216.1-beta.5`.
- **Stable** is the user channel. Only a version that has passed the stable gate
  may be packaged or published, and it uses a plain semver such as `0.216.1`.

## Separation rules

- Never install beta over stable or share their Electron profile.
- Stable uses the application name `Orbital Studio`, bundle id
  `studio.diffusion.editor`, the `diffusion` protocol, and the `Orbital Studio`
  profile directory.
- Beta uses `Orbital Studio Beta`, bundle id
  `studio.diffusion.editor.beta`, the `diffusion-beta` protocol, and the
  `Orbital Studio Beta` profile directory.
- A beta change becomes stable only through the stable gate and a new stable
  version. Do not relabel a beta artifact as stable.

## Build commands

```sh
npm run package:beta   # development artifact, current prerelease version
npm run package:stable # separate stable artifact, prerelease suffix removed
```

The stable command produces a local application only. Publishing requires the
stable release checklist, signing, notarization, updater verification, and an
explicit release tag without a prerelease suffix.

AI agents must read `docs/INSTRUCTIONS.md` and preserve this channel boundary
when editing, testing, packaging, or reporting release status.

## Bug issue rule

When an agent confirms a product bug, it must create a GitHub issue in this
repository before finishing the task. Include the observed behavior, a concise
reproduction path, evidence such as logs or failing checks, the expected
behavior, and acceptance criteria. Report the issue URL with the work result.
