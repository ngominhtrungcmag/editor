# Orbital Electron Baseline & Compatibility Inventory (S0-01)

Tài liệu này ghi nhận kết quả kiểm kê baseline của repository `/Users/ngominhtrung/sources/github/editor` trước khi triển khai các sprint trong `docs/ORBITAL-ELECTRON-AI-EXECUTION-PLAN.md`.

## 1. Pre-flight Repository Snapshot

- **Branch**: `main...origin/main`
- **Dirty / untracked files có sẵn trước khi chạy S0-01** (được giữ nguyên, không reset/stash/overwrite):
  - `M apps/web/src/components/canvas/canvas.tsx`
  - `M apps/web/src/components/sidebar-right/inspector/inspector.tsx`
  - `M docs/ORBITAL-ELECTRON-PLAN.md`
  - `?? apps/web/src/components/canvas/contextual-selection-bar.tsx`
  - `?? docs/ORBITAL-ELECTRON-AI-EXECUTION-PLAN.md`

---

## 2. Bảng mapping module hiện tại với contract mới

| Mảng trong contract mới | Owner module(s) | Entry points & file paths đã xác minh | Trách nhiệm hiện tại |
| --- | --- | --- | --- |
| **Runtime** (Composition, ECS World, Clock, Authoring, Assets) | `@orbital/runtime` (`packages/runtime`), `@orbital/jsx` (`packages/jsx`), `@orbital/reconciler` (`packages/reconciler`), `@orbital/assets` (`packages/assets`) | - `packages/runtime/src/index.ts`<br>- `packages/runtime/src/world/create-world.ts`, `serialize.ts`, `store.ts`<br>- `packages/runtime/src/traits/world.ts`<br>- `packages/runtime/src/systems/playback.ts`, `assets.ts`, `motion.ts`, `transform.ts`, `render.ts`<br>- `packages/runtime/src/utils/time.ts`, `packages/runtime/src/constants.ts`<br>- `packages/jsx/src/index.ts`, `time.ts`, `hooks.ts`, `types.ts`<br>- `packages/reconciler/src/index.ts`, `mount.ts`, `document.ts`, `renderer.ts`, `evaluate.ts`<br>- `packages/assets/src/index.ts`, `manifest.ts`, `library.ts`, `probe.ts`, `hash.ts` | - Quản lý Koota ECS world và world singletons (`Project`, `Stage`, `Root`, `Camera`, `Mode` (`'realtime' \| 'offline-video' \| 'offline-audio'`), `Silent`, `Time`, `FrameRate`, `RenderSurface`, `AudioEngine`, `Fonts`, `Library`, `Tickers`, `FramePromises`).<br>- `playbackSystem` cập nhật playhead (`advancePlayhead` trong `realtime`), visibility, decoder forwarding, audio bus sync, và `Tickers`.<br>- `@orbital/jsx` cung cấp authoring surface (`TIME_FPS = 30`, `parseTime`, `useTicker`, `useResolution`, `__inspect`).<br>- `@orbital/reconciler` mount bundle JSX/TSX đã compile vào `World` qua `mount(code, world)`.<br>- `@orbital/assets` quản lý `assets.yml` (`MANIFEST_VERSION = 1`), `normalizeManifest`, probing và hashing. |
| **Preview** (Canvas, Playback Loop, Timeline, Scrubber, History) | `@orbital/web` (`apps/web/src/engine`, `apps/web/src/context`) | - `apps/web/src/engine/create-engine.ts` (`createEngine`, `Engine`)<br>- `apps/web/src/engine/canvas.tsx` (`EngineCanvas`)<br>- `apps/web/src/engine/timeline/controller.ts`, `timeline.ts`, `view.ts`, `render/*`<br>- `apps/web/src/engine/editor.ts` (`DocumentEditor`), `apps/web/src/engine/history.ts`<br>- `apps/web/src/context/project.tsx`, `timeline.tsx`, `commands.tsx` | - `Engine` chạy vòng lặp `requestAnimationFrame` (`start`, `stop`, `mount`, `snapshot`, `dispose`) và xử lý pointer/keyboard/shortcut.<br>- `EngineCanvas` gắn `Engine` lên `<canvas>`.<br>- `createTimelineController` và `timeline/render/*` vẽ timeline, scrubber, playhead, waveform, thumbnails, workarea, snapping.<br>- `DocumentEditor` + `history.ts` ghi nhận undo/redo dựa trên `Source` stamp (`MAX_TRANSACTIONS = 100`, xóa khi remount). |
| **Capture** (Offline Single-Frame, Contact Sheets, Preflight Check, DAPI) | `@orbital/web` (`apps/web/src/engine/capture.ts`, `apps/web/src/dapi/handlers/*`) + `@orbital/encoder` (`packages/encoder`) | - `apps/web/src/engine/capture.ts` (`createCapture`)<br>- `packages/encoder/src/image-encoder.ts` (`createImageEncoder`)<br>- `packages/encoder/src/contact-sheet.ts` (`planSheet`, `planSheetSizes`, `composeSheet`)<br>- `packages/encoder/src/png.ts` (`encodePng`, `decodePng`)<br>- `apps/web/src/dapi/handlers/capture.ts`, `check.ts`, `context.ts`, `filmstrip.ts`, `grab.ts`, `screenshot.ts` | - `createCapture(source, node, options)` biên dịch lại project (trên desktop qua `compileProject` hoặc đọc bundle đã lưu), mount một offline `World` riêng với `<canvas>` ẩn trong viewport, cô lập node/scene mục tiêu dưới `Root`, gắn `FramePromises`.<br>- `createImageEncoder` bước từng frame theo thứ tự tăng dần (`renderFrames` / `render`) và encode PNG.<br>- `contact-sheet.ts` ghép tối đa `MAX_FRAMES_PER_SHEET = 12` frame thành sheet.<br>- `dapi/handlers/check.ts` duyệt cây entity kiểm tra `source-error`, `zero-duration`, coverage/black frame. |
| **Export / Encoder** (Video & Audio Offline Render) | `@orbital/encoder` (`packages/encoder`) + `@orbital/web` (`apps/web/src/context/render.ts`, `export.tsx`, `apps/web/src/dapi/handlers/export.ts`) | - `packages/encoder/src/index.ts`, `encoder.ts` (`createEncoder`, `captureScene`, `warmupAssets`, `resolverSystem`, `normalizeSceneTransform`)<br>- `packages/encoder/src/audio-worklet.js`<br>- `packages/encoder/src/export-job.ts` (`buildExportJob`, `resolveExportJob`)<br>- `packages/encoder/src/format.ts`, `buffer.ts`, `types.ts`, `interfaces.ts`, `utils.ts`<br>- `apps/web/src/context/render.ts` (`renderScene`, `renderOverlay`, `cancelRender`)<br>- `apps/web/src/context/export.tsx` (`ExportProvider`)<br>- `apps/web/src/dapi/handlers/export.ts` (`exportScene`) | - `createEncoder` điều khiển `mediabunny` (`Output`, `CanvasSource`, `AudioSampleSource`) cùng `OfflineAudioContext` + `AudioWorkletNode` (yêu cầu `SharedArrayBuffer`) để xuất `mp4`, `webm`, `ogg`, `mov`.<br>- `renderScene` là luồng render thống nhất cho cả UI export (`ExportProvider`) và agent export (`dapi/handlers/export.ts`).<br>- `export-job.ts` chứa preflight validator v1 độc lập cho pilot `footage-overlay` (chưa nối vào `createEncoder`). |
| **CLI & Tool Protocol** (CLI + MCP + Shared Schemas) | `@orbital/cli` (`apps/cli`) + `@orbital/dapi` (`packages/dapi`) | - `apps/cli/src/index.ts`<br>- `apps/cli/src/cli-client.ts` (`call`, `ping`, `launchApp`, `waitForApp`, `isAppDown`)<br>- `apps/cli/src/byok-client.ts`, `mcp-proxy.ts`<br>- `packages/dapi/src/index.ts`, `catalog.ts`, `schemas.ts`, `ipc.ts`, `mcp.ts`, `errors.ts`, `tools/*` | - CLI dùng `commander`, gọi tool tới app đang chạy qua `@modelcontextprotocol/sdk` (`StreamableHTTPClientTransport` tới `MCP_URL` hoặc Unix socket cho BYOK) và hỗ trợ `mcp` stdio proxy.<br>- `@orbital/dapi` định nghĩa Zod schemas, catalog tool, `DAPI_WIRE`, `DapiError` dùng chung giữa CLI, desktop main và web renderer. |
| **Electron Host** (Desktop Main, Preload, Compiler, Local Services, Credentials) | `@orbital/desktop` (`apps/desktop`) + `packages/desktop-host` | - `apps/desktop/src/main.ts`<br>- `apps/desktop/src/preload.ts`<br>- `apps/desktop/src/projects.ts` (`ENTRY_FILES`, `compileProject`, `initProject`, `watchProject`, `saveProject`, manifest/config)<br>- `apps/desktop/src/edit.ts`, `source.ts`<br>- `apps/desktop/src/dapi/server.ts` (`DapiServer`), `renderer-calls.ts`, `handler.ts`<br>- `apps/desktop/src/credentials/vault.ts` (`CredentialVault`), `ipc.ts`<br>- `packages/desktop-host/src/*` (`main-channels.ts`, `atomic.ts`, `edit-types.ts`, `mcp-config.ts`, `ai-providers/*`, `dapi/*`) | - Electron main process (`Orbital Studio`, `userData` tại `Diffusion Studio`, bật `CanvasDrawElement` và `SharedArrayBuffer`), quản lý cửa sổ (`WindowHost`), tray, auto-updater.<br>- `preload.ts` expose `window.desktop` với whitelist `MAIN_WIRE` và `DAPI_WIRE`.<br>- `projects.ts` biên dịch JSX/TSX bằng `esbuild` + `@babel/core` + `babel-preset-solid`.<br>- `DapiServer` mở MCP Streamable HTTP + BYOK socket server và forward renderer tools qua IPC.<br>- `CredentialVault` dùng Electron `safeStorage` (hiện chỉ lưu BYOK provider keys). |

---

## 3. Danh sách incompatibility của project hiện tại

### 3.1. Composition Contract v1 (S0-02, S1-02, S5-03)
- **Thiếu `CompositionDefinition` v1 dùng chung**: Chưa có schema/type chuẩn versioned chứa `id`, `width`, `height`, `fps`, `durationInFrames`, `inputProps`, `assets`, font requirements, dynamic metadata và error state. Hiện các thông số nằm phân tán ở nhiều ECS traits (`Computed`, `FrameRate`, `Workarea`, `Fonts`, `Library` trong `packages/runtime/src/traits/world.ts`) và `assets.yml` (`packages/assets/src/manifest.ts`).
- **Thiếu `inputProps` và dynamic metadata**: `mount(code, world)` trong `packages/reconciler/src/mount.ts` chưa nhận `inputProps` và chưa có bước tính dynamic metadata trước khi render.
- **Contract pilot tách rời**: `packages/encoder/src/export-job.ts` định nghĩa riêng `ExportJob` (`version: 1`, `irVersion: 1`, `kind: 'footage-overlay'`, `fonts: []`, `frameCount <= 3600`, chỉ `mp4/avc/aac`) — tách biệt khỏi `createEncoder` / `createImageEncoder`.

### 3.2. Deterministic Frame Clock (S1-01, S1-03)
- **Hai luồng clock tách biệt**: `apps/web/src/engine/create-engine.ts` (`requestAnimationFrame`) + `packages/runtime/src/systems/playback.ts` (`advancePlayhead`) chạy theo wall-clock `Time.delta` trong `realtime`, trong khi `packages/encoder/src/encoder.ts` và `packages/encoder/src/image-encoder.ts` tự gán `computed.localTimeInSeconds`, `computed.localTime` và `Time`.
- **Hardcoded FPS trong DAPI capture**: `apps/web/src/dapi/handlers/capture.ts` (dòng 31) đổi `times` sang frame bằng `Math.round(t * TIME_FPS)` (với `TIME_FPS = 30` từ `packages/jsx/src/time.ts`) thay vì đọc `world.get(FrameRate)?.value`, dẫn tới sai frame nếu composition dùng FPS khác 30.
- **Thiếu `FrameAdapter` contract**: Chưa có interface chuẩn (`prepare`, `seek`, `render`, `dispose`) để ép mọi animation/DOM/WebGPU/Three.js adapter dùng composition clock và chặn wall-clock/CSS animation khi export.

### 3.3. Readiness Barrier, Timeout, Retry, Cancel & Buffering Diagnostics (S2-01, S2-02, S2-03)
- **`FramePromises` không có cấu trúc barrier**: `packages/runtime/src/traits/world.ts` chỉ lưu mảng phẳng `(Promise<unknown> | null)[] | null` và luôn là `null` trong `realtime` mode (preview không có buffering/readiness state riêng).
- **Thiếu `hold(label)` / `release()` / `fail(error)`**: Không có label theo barrier, không có per-barrier timeout, không có retry có giới hạn cho asset chậm/lỗi tạm thời.
- **Cancel không lan truyền vào async work**: `warmupAssets` (`packages/encoder/src/encoder.ts`) lặp cứng tối đa 16 pass; `resolverSystem` gọi `Promise.all` không có `AbortSignal`. Khi gọi `cancel()`, cờ `canceled = true` chỉ được kiểm tra ở đầu vòng lặp frame, nên promise đang treo không bị hủy.

### 3.4. Capture, Frame Hash, Golden Capture, Progress & Render Manifest (S3-01, S3-02)
- **Chưa có frame hash & golden capture**: `packages/encoder/src/image-encoder.ts` chỉ trả về `CapturedImage = { png, timecode }`, chưa có pixel/buffer hash ổn định hay cơ chế so sánh golden capture.
- **Progress & manifest chưa đạt contract**: `packages/encoder/src/encoder.ts` throttle `onProgress` theo wall-clock (`1000 / 3` ms via `createThrottledCallback`), có thể rơi event với consumer chậm; `EncoderProgress` (`{ total, progress, remaining: Date }`) thiếu `completed`, `percentage`, `status`; encoder chưa xuất render manifest (composition, props, assets, output, errors).

### 3.5. CLI Contract & Command Surface (S3-03, S6-01)
- **Chưa chuẩn hóa tên & bộ lệnh `orbital`**: `apps/cli/src/index.ts` đang đặt `program.name("diffusion")`, `apps/cli/src/cli-client.ts` đặt `APP_NAME = "Diffusion Studio"`, `apps/desktop/src/dapi/server.ts` đặt `SERVER_NAME = "diffusion"`. Thiếu các lệnh `orbital init`, `orbital preview`, `orbital render` (hiện là `export`, chưa có `--props` và manifest), `orbital history`, `orbital registry`.
- **Exit code & JSON schema chưa chuẩn**: `fail()` trong `apps/cli/src/index.ts` luôn `process.exit(1)` và in plain text ra `stderr`, chưa tách exit code cho success / input error / render error / cancelled; JSON output chưa có schema `version`, chưa có `--timeout` hoặc cancel propagation.

### 3.6. Shared `CompositionPlayer` & Timeline Command API (S4-01..S4-03, S5-01..S5-02)
- **Chưa có `CompositionPlayer` dùng chung**: Logic playback/seek/viewport/capture đang phân tán ở `Engine` (`apps/web/src/engine/create-engine.ts`), `TimelineController` (`apps/web/src/engine/timeline/controller.ts`), và `createCapture` (`apps/web/src/engine/capture.ts`).
- **History gắn chặt vào renderer mount**: `apps/web/src/engine/history.ts` xóa trắng history mỗi lần remount bundle và chưa có Command API dùng chung giữa UI và agent với revision cho sync.

### 3.7. Electron Host, Local-Only Mode & Packaging Hygiene (S9-01..S9-03)
- **Chặn local-only mode**: `apps/web/src/app.tsx` bọc cả `/` (`DashboardRoute`) và `/projects/*ref` (`ProjectPage`) trong `<AuthGate>`, ép người dùng chưa đăng nhập về `<LoginPage />`.
- **Còn sót billing / credits / legacy callback**: `apps/web/src/app.tsx` vẫn render `<UpgradeDialog />` và `<PurchaseSuccess />`; `apps/web/src/context/auth.tsx` vẫn dùng `@diffusionstudio/api-contract` (`Plan`, `remainingCredits`, `creditLimit`, `isSubscribed`, `hasBillingAccount`, `FREE_CREDITS`) và redirect OAuth tới `https://app.diffusion.studio/auth/electron-callback.html` với `AUTH_PROTOCOL = "diffusion"` (`apps/desktop/src/main.ts`).
- **OAuth token chưa lưu qua `safeStorage`**: `apps/web/src/context/auth.tsx` giữ session qua Supabase client phía renderer; `CredentialVault` (`apps/desktop/src/credentials/vault.ts`) hiện chỉ lưu BYOK provider keys.
- **Lệch cấu hình workspace/package**:
  - Root `package.json` tham chiếu `--workspace=@diffusionstudio/web` và `--workspace=@diffusionstudio/desktop`, trong khi tên thực tế ở `apps/web/package.json` là `@orbital/web` và `apps/desktop/package.json` là `@orbital/desktop`.
  - `packages/desktop-host` không có `package.json` riêng (được import qua relative path từ `apps/desktop/src/*` và alias `@desktop-host/*` từ `apps/web`).
  - `packages/encoder/package.json` chỉ có `check: tsc --noEmit`, không khai báo script `test` dù có 2 file `.test.mjs`.

### 3.8. Registry, Design System & Agent Skills (S6-03, S7-01, S7-02, S8-01)
- Chưa có `packages/catalog`, chưa có `docs/brand/FRAME.md`, và `apps/desktop/docs/skills/` hiện chỉ có `editor.md` và `watch.md` (chưa có bộ skill P0 `/orbital`, `/orbital-compose`, `/orbital-check`, `/orbital-capture`, `/orbital-render`).

---

## 4. Danh sách test và fixture đang có

### 4.1. Test runners & scripts theo workspace

| Workspace / Thư mục | Package name | Scripts (`package.json`) | Test runner | Số lượng test files |
| --- | --- | --- | --- | ---: |
| `.` (root) | `@diffusionstudio/editor` | `lint`, `check`, `test` (`npm run test --workspaces --if-present`) | Workspaces | — |
| `apps/cli` | `@orbital/cli` | `build`, `check` (`tsc --noEmit`), `link`, `unlink`, `test` (`vitest run`) | Vitest | 1 |
| `apps/desktop` | `@orbital/desktop` | `build*`, `check` (`tsc --noEmit`), `dev`, `package`, `make`, `publish`, `test` (`vitest run`) | Vitest | 29 |
| `apps/web` | `@orbital/web` | `dev`, `build`, `build:desktop`, `preview`, `test` (`vitest run`), `check` (`tsc -p tsconfig.app.json --noEmit`), `lint` (`eslint .`) | Vitest | 29 |
| `packages/agent-chat` | `@orbital/agent-chat` | `check` (`tsc --noEmit`), `test` (`vitest run`) | Vitest | 11 |
| `packages/ai-providers` | `@orbital/ai-providers` | `check` (`tsc --noEmit`), `test` (`vitest run`) | Vitest | 1 |
| `packages/assets` | `@orbital/assets` | `check` (`tsc --noEmit`) | Chưa có | 0 |
| `packages/dapi` | `@orbital/dapi` | `check` (`tsc --noEmit`), `test` (`vitest run`) | Vitest | 3 |
| `packages/desktop-host` | *(không có `package.json`)* | *(test gián tiếp qua `apps/desktop`)* | — | 0 |
| `packages/encoder` | `@orbital/encoder` | `check` (`tsc --noEmit`) *(thiếu script `test`)* | Node `.mjs` | 2 |
| `packages/jsx` | `@orbital/jsx` | `build`, `check` (`tsc --noEmit`) | Chưa có | 0 |
| `packages/koota-solid` | `@orbital/koota-solid` | `check` (`tsc --noEmit`) | Chưa có | 0 |
| `packages/reconciler` | `@orbital/reconciler` | `check` (`tsc --noEmit`), `test` (`vitest run`) | Vitest | 2 |
| `packages/runtime` | `@orbital/runtime` | `check` (`tsc --noEmit`), `test` (`vitest run`) | Vitest | 6 |
| `packages/sam2` | `@orbital/sam2` | `check` (`tsc --noEmit`) | Chưa có | 0 |
| `tests/performance` | *(ngoài workspace)* | — | Node `.mjs` | 2 |

### 4.2. Danh sách test files đã kiểm kê

- **`packages/runtime`**:
  - `packages/runtime/src/media/track-cache.test.ts`
  - `packages/runtime/src/media/transcode.test.ts`
  - `packages/runtime/src/systems/motion.test.ts`
  - `packages/runtime/src/systems/playback.test.ts`
  - `packages/runtime/src/systems/transform.test.ts`
  - `packages/runtime/src/world/children.test.ts`
- **`packages/reconciler`**:
  - `packages/reconciler/src/document.test.ts`
  - `packages/reconciler/src/koota-sparse-set.test.ts`
- **`packages/encoder`**:
  - `packages/encoder/src/audio-worklet.test.mjs`
  - `packages/encoder/src/export-job.test.mjs`
- **`packages/dapi`**:
  - `packages/dapi/src/catalog.test.ts`
  - `packages/dapi/src/time.test.ts`
  - `packages/dapi/src/tools/tools.test.ts`
- **`packages/agent-chat` & `packages/ai-providers`**:
  - `packages/agent-chat/test/{acp-env,antigravity,claude-models,claude-session,codex,e2e,harness,local,pi,reduce,store}.test.ts`
  - `packages/ai-providers/src/adapters.test.ts`
- **`apps/cli`**:
  - `apps/cli/src/byok.test.ts`
- **`apps/web`**:
  - `apps/web/src/context/render.test.ts`
  - `apps/web/src/engine/capture.test.ts`, `create-engine.test.ts`, `generate/apple-import.test.ts`, `generate/captions.test.ts`, `input/shortcuts.test.ts`, `silence/detect.test.ts`, `timeline/pointer.test.ts`
  - `apps/web/src/dapi/bridge.test.ts`, `handlers/{byok,capture,cloud-tools,transcribe,waveform}.test.ts`, `lib/png.test.ts`, `local/sam.test.ts`
  - `apps/web/src/agent-chat/{effort,store}.test.ts`, `components/commands/{apple-gating.test.ts,remove-silence.test.tsx}`, `components/genai/{byok-models,byok-voice}.test.ts`, `lib/{analytics,api,apple-ai,byok-mode,byok,clipboard}.test.ts`, `lib/persist-route.test.tsx`, `projects/edits.test.ts`
- **`apps/desktop`**:
  - `apps/desktop/src/ai-providers/{e2e,fal-recovery,gateway,ipc}.test.ts`
  - `apps/desktop/src/credentials/{ipc,vault}.test.ts`
  - `apps/desktop/src/dapi/{byok-images,byok-server,byok-socket,docs,http,present,tools-session}.test.ts`, `apps/desktop/src/dapi/handlers/logs.test.ts`
  - `apps/desktop/src/{ai-source,apple-ai,cli-windows,cloud-sync-windows,edit,legacy-generations,main-manager,mcp-config,squirrel,window-host}.test.ts`
  - `apps/desktop/src/projects.{compile,drafts,init,locate,watch}.test.ts`
- **`tests/performance`**:
  - `tests/performance/m2-audio-worker.test.mjs`
  - `tests/performance/m2-fixture.test.mjs`

### 4.3. Fixtures, sample projects & examples đang có

- **`docs/examples/`** (và bản staged tại `apps/desktop/docs/examples/`):
  - `01-basics.tsx`, `03-ticker.tsx`, `04-html-in-canvas.tsx`, `05-anime-timeline.tsx`, `06-three.tsx`, `07-webgpu.tsx`, `08-shader-paint.tsx`, `09-inspect-variables.tsx`, `10-typegpu.tsx`, `11-redraw.tsx`, `README.md`, `tsconfig.json`.
- **Performance & test fixtures**:
  - `scripts/benchmarks/m2-fixture.mjs`
  - `tests/performance/m2-fixture.test.mjs`
  - `tests/performance/mount-parity.tsx`
  - `apps/desktop/src/ai-providers/fixtures.ts`
- **Agent docs / skills hiện có**:
  - `apps/desktop/docs/skills/editor.md`
  - `apps/desktop/docs/skills/watch.md`
- **Khoảng trống cần bổ sung ở S0-03**: Chưa có fixture project chuẩn có `assets.yml` + render manifest mẫu + golden frame hash cho deterministic render regression.
