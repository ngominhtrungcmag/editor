# Architecture guardrails (issue #78)

A deterministic, source-grounded check keeps routine architecture review corrections out of ad hoc instructions. This is a **development guardrail, not a security sandbox**. The check parses application/package source with the locked TypeScript compiler API, checks first-party manifest edges, and does not execute imported user project code.

## Run

After a normal root `npm ci`, `npm run lint` and `npm run test` include the guardrails. A minimal credential-free run uses only the separately locked TypeScript parser (no Electron download or workspace dependencies):

```sh
npm ci --prefix scripts/architecture --ignore-scripts --workspaces=false
npm run lint:architecture
npm run test:architecture
```

The [architecture workflow](../.github/workflows/architecture.yml) runs these commands on PRs, main pushes and stable-version tag events with read-only contents permission, no signing keys, no model calls and no persisted checkout credentials. It is an independent check: it does **not** change the existing upstream-derived publishing workflows or block an already-running release job. Require this check in the contributor gate (#69). Include the same commands before release-candidate promotion; binding publishing to the gate belongs with the release workflow/identity work (#73). Do not package or publish merely because this check passes.

## Reviewed source/test ownership

| Code area | Allowed boundary / ownership | Regression checks |
|---|---|---|
| Renderer `apps/web/src` and browser-safe packages (`runtime`, `reconciler`, `assets`, `encoder`, JSX and peers) | Browser-safe package exports and shared contracts only; no Node built-ins, Electron, native add-ons, privileged hosts or credential storage. Use the browser-safe client and typed IPC. | Forbidden first-party edge, Node/native/host imports, computed import and public runtime/bridge fixtures. |
| `agent-chat`, `dapi`, `ai-providers`, `desktop-host` | Mixed packages have explicit browser partitions. Agent host/bin, BYOK socket, native/provider implementations stay host-side. Only catalog/source and contract files classified safe are reachable from browser-safe code. | Transitive boundary mutations in a browser-side shared module; exported vs host-only subpaths. |
| Desktop main, preload and DAPI host | Existing typed request/event maps and reviewed wire constants; raw listeners/senders confined to the corresponding bridge. | Wrong logical/wire direction, unregistered/untyped names, broadened preload exports/allowlists and fake Electron preload behavior. |
| Project descriptor and open/resolve coordinators | No new direct coupling to agent/provider/install code or unreviewed process/network starts, including selected privileged IPC calls. Existing local filesystem/project operations and the read-only macOS xattr probe remain. | Synthetic forbidden coupling; actual descriptor discovery and entry validation on temporary fixture, without executing its source/scripts. |
| Credential and BYOK IPC/vault | Trusted top-frame validation, dedicated provider operations and explicit provider-specific local-agent permission. | Actual host module tests with fake secure storage, fake bridge, mocked provider; reject untrusted and malformed calls, mask credential results and revoke agent permission. |
| Film approval and reviewer wrapper | Existing trusted sender + opened project binding; forward identity/state hash to approval engine. Explicit reviewer configuration is propagated; incomplete configuration must fail without reviewer invocation. | Mock review only, rejected wrong project/sender and invalid hash input; no production media, no real provider. |

The canonical allowed first-party edges, browser partitions, reviewed wire values, exception paths and project evaluator module map live in [policy.mjs](../scripts/architecture/policy.mjs). Source imports, re-exports, literal dynamic imports, TypeScript import types and common require forms are inspected. Project coordinators are explicitly listed, rather than assuming every file with “project” in its name opens a project.

One existing renderer handler imports a pure semantic-listen helper physically under the desktop tree: `apps/web/src/dapi/handlers/semantic-listen.ts` → `apps/desktop/src/voicestudio/semantic-listen.ts`. The exception is pinned to this importer/target only; the helper is itself checked as browser-safe, and its desktop speech dependency must be type-only. Moving these modules to a shared package is future maintenance requiring the full workspace and runtime verification, not an excuse to allow arbitrary renderer-to-desktop imports. The existing `desk()` helper in BYOK mode is permitted solely for desktop-presence checks, not for direct bridge calls.

## Review and fix a finding

Diagnostics have relative source file, line, column, rule code and next action. New imports within an already approved layer still need to use a browser-safe export where relevant.

- **ARCH001–002:** unknown layer or first-party dependency. Use a shared contract or explicitly propose the smallest graph change.
- **ARCH003–004:** inline bypass or browser→host/native import. Remove the suppression/coupling; expose a narrowly typed contract if needed.
- **ARCH005–006:** project-open privileged coupling or expanded evaluation module map. Design an explicit, reviewed user action and authority boundary before introducing it.
- **IPC001–005:** raw bridge access, malformed contract, invalid wire/logical direction or widened preload. Use the established typed bridge and review any protocol change in the contract and policy with both sender and receiver tests.

Do not add an inline ignore or emit free-form wire names. If intentionally changing architecture, explain the new dependency or protocol/permission boundary in the PR, edit the central policy if required, update the type contract, provide a passing case and a failing mutation, and get review from the affected layer owners. Existing project and agent functionality should remain intact; run the normal workspace check/lint/test/build and relevant packaged smoke tests.

## Evidence and remaining gates

At baseline `27ea3e8`, the no-install source check scanned 905 production files and 30 first-party edges. The architecture suite passed 15 Node tests: nine AST/graph/mutation tests and six behavior-level tests with explicit fakes (not Electron/native integration). The isolated parser installation was locked to the same TypeScript 5.9.3 version as the workspace. No runtime application sources, release channel configuration or publishing targets were changed by this guardrail.

These checks intentionally do not claim full security enforcement:

- TypeScript AST checks cover source-level edges, common import/bridge forms and named coordinator sites; they are not a general taint-analysis system, arbitrary JavaScript evaluator or complete third-party dependency integrity proof. Workspace typechecking and tests still matter.
- The harmless descriptor fixture proves inspection and entry validation do not execute its source or scripts. It does **not** prove the entire subsequent project-open/compile/evaluate flow is safe for untrusted code. Project-controlled build plugins and evaluated compositions still require the explicit trust design and runtime fixtures in #76. The evaluator's reviewed module map is not isolation.
- The film tests verify existing IPC ownership/identity forwarding and mocked reviewer configuration. They do **not** implement or verify per-run remote-review consent, human fallback end-to-end, stale production state at the real engine, or evidence-retention controls. These remain in #77. An absent reviewer setting currently permits host selection; do not confuse this baseline behavior with explicit provider consent.
- Credential tests verify behavior with fake storage and a renderer-facing response; they are not proof of real OS keychain access or that every renderer log is free of sensitive values. Native secure storage, real Electron sender/frame validation, live renderer behavior, agent provider transport and runtime permission-denied paths require independent acceptance. Never use real credentials or paid models in ordinary CI.
