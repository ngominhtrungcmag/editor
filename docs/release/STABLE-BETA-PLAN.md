# Stable and Beta release plan

## Goal

Beta can continue moving quickly while Stable remains a predictable application
that users can install and keep beside Beta.

## Channel contract

| Concern | Beta | Stable |
| --- | --- | --- |
| Version | `x.y.z-beta.n` | `x.y.z` |
| App name | Orbital Studio Beta | Orbital Studio |
| Bundle id | `studio.diffusion.editor.beta` | `studio.diffusion.editor` |
| Protocol | `diffusion-beta://` | `diffusion://` |
| Profile | Orbital Studio Beta | Orbital Studio |
| Purpose | active development and early feedback | supported user release |

The channel is derived from the packaged version at runtime. The packaging
commands also set the channel metadata so the two applications have distinct
bundle identifiers, names, protocols, and profile directories.

## Workflow

1. Develop and test on Beta. Keep the version prerelease and record known
   limitations in the Beta evidence document.
2. When a candidate is ready, freeze the candidate commit and run the stable
   gate. This includes typecheck, focused tests, packaged smoke, clean-profile
   launch, signing, notarization, updater/upgrade verification, and the
   platform artifact checks.
3. Build a separate Stable application with `npm run package:stable`. Inspect
   its bundle id, app name, protocol, version, and profile before installation.
4. Publish only a plain-semver stable tag after the signed artifacts pass the
   gate. Beta development continues from the main line after the stable cut.
5. Fixes needed by Stable are applied to Beta first, then promoted through a
   new stable candidate. Do not patch an installed Stable app in place.

## Agent reporting rules

Every agent report must include the channel, version, artifact path, and gate
status. A local package is evidence of packaging only. It does not prove
signing, notarization, updater behavior, or release publication.
