# BYOK upstream synchronization

## Sources

The manager checked the provider contracts on 2026-12-10.

- [Google speech generation](https://ai.google.dev/gemini-api/docs/speech-generation) documents the Interactions endpoint, `x-goog-api-key`, `gemini-3.8-flash-tts`, unary audio response, speech metadata, and `Kore` voice configuration.
- [fal FLUX 2 Klein API](https://fal.ai/models/fal-ai/flux-2/klein/9b/api) documents the model slug and text-to-image fields.
- [fal queue API](https://docs.fal.ai/model-apis/model-endpoints/queue) documents queue submission, status, result, cancellation, and response URLs.
- [Electron `safeStorage`](https://www.electronjs.org/docs/latest/api/safe-storage) documents platform secure-storage behavior.
- The shared plan cites the upstream BYOK discussion. Review it before proposing changes to the upstream tool contract. [Issue #39](https://github.com/diffusionstudio/editor/issues/39)

Re-check provider fields, hosts, URL behavior, output formats, and authentication before changing an adapter. Treat provider IDs and pricing as configuration data.

## Sync the editor fork

Use a clean integration checkout maintained by the manager. In this worktree, `origin` points to the fork. Add the upstream remote once if absent, then inspect incoming changes before merging.

```sh
git remote -v
git remote add upstream https://github.com/diffusionstudio/editor.git
git fetch upstream
git log --oneline HEAD..upstream/main
git diff HEAD...upstream/main -- apps/desktop/src/dapi apps/web/src/dapi apps/cli/src packages/dapi packages/assets package-lock.json
```

On the integration branch, run `git merge upstream/main` once the incoming changes and merge are approved. Resolve conflicts against the upstream Cloud/local behavior and reapply the BYOK boundaries at DAPI and Electron main. Compare the shared generate schema, CLI flags, MCP registrations, trusted IPC, output routing, and the dependency lockfile before accepting the merge.

## Update provider contracts

1. Read the official provider documentation and record the date and exact endpoint/model fields in the relevant adapter test fixture.
2. Compare the normalized registry capability with the provider contract. Update the adapter, mocked fixtures, and this document together when a contract changes.
3. Re-check redirect handling, cancellation semantics, output signatures, byte caps, and timeout behavior. Do not broaden accepted hosts to make a test pass.
4. Run the narrow provider package tests, DAPI/CLI/MCP routing tests, asset import tests, and the workspace baseline checks. Report pre-existing failures separately.
5. Review the diff for secret exposure, Cloud fallback, lockfile changes, and unintended changes to `docs/reference/models.md`.

From the repository root after installing dependencies, run these checks. The provider workspace command becomes available with the adapter package.

```sh
npm run test --workspace=@diffusionstudio/ai-providers
npm run test --workspace=@diffusionstudio/dapi
npm run test --workspace=@diffusionstudio/desktop
npm run check
npm run lint
npm run test
npm run build
npm run build:desktop
git diff --check
git diff -- docs/byok
```

Do not run live provider calls during routine synchronization. Credentials and explicit user approval are required for any paid smoke test.

## Compatibility and licensing

Prefer the documented HTTP contracts over copying provider SDK code. Preserve upstream notices and licenses for any copied schema or code. Keep Google and fal.ai trademarks attributable and avoid endorsement language. Product code and documentation remain under the repository MPL-2.0 license.
