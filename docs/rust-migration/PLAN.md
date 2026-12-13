# Orbital Studio — Progressive Rust Migration Plan

> **Preserve the experience. Replace the bottlenecks.**
>
> Chiến lược chuyển đổi từng phần sang Rust, lấy cảm hứng từ cách Microsoft tích hợp Rust và WebAssembly vào Visual Studio Code.

| Thông tin | Giá trị |
| --- | --- |
| Repository | [ngominhtrungcmag/editor](https://github.com/ngominhtrungcmag/editor) |
| Sản phẩm | Orbital Studio — fork độc lập của Diffusion Studio |
| Upstream | [diffusionstudio/editor](https://github.com/diffusionstudio/editor) |
| Baseline đã đọc | [`f510beb2a7e5583a877174baa67dc6522501d54f`](https://github.com/ngominhtrungcmag/editor/commit/f510beb2a7e5583a877174baa67dc6522501d54f), branch `main` |
| Phiên bản baseline | `0.216.1-beta.1` |
| Ngày lập kế hoạch | 2026-12-12 |
| Trạng thái | Đề xuất triển khai — chưa build, chưa benchmark, chưa sửa repository |
| License baseline | MPL-2.0; kiểm tra riêng license thư viện, codec và thương hiệu |
| Tên chương trình nội bộ đề xuất | Orbital Oxide (không đổi tên sản phẩm) |

**Cách sử dụng:** Đưa file này vào `docs/rust-migration/PLAN.md` của repository, giao AI Agent thực hiện từng milestone theo thứ tự. Các đường dẫn baseline đã được đọc hoặc xác nhận trong cây thư mục; các đường dẫn mới, tên flag, API, chỉ số và thời lượng dưới đây là thiết kế đề xuất, cần cập nhật theo kết quả kiểm tra. Không coi một milestone là hoàn thành chỉ vì đã viết tài liệu hoặc tạo crate rỗng.

## 1. Mục tiêu và nguyên tắc

### 1.1 Mục tiêu sản phẩm

- Giữ nguyên trải nghiệm code-first: agent sửa JSX/TSX, editor phản ánh thay đổi; người dùng chỉnh canvas/timeline và thay đổi được ghi ngược vào source.
- Giữ UI SolidJS, Electron, project format, khả năng mở nhiều scene, CLI `diffusion` / `dapi`, DAPI và MCP hiện hành trong các milestone đầu.
- Đưa Rust vào các đường xử lý có chi phí CPU, bộ nhớ, độ trễ hoặc độ ổn định đáng kể; dùng WASM cho tính toán dùng chung web/desktop và Rust native cho tác vụ phù hợp với hệ điều hành.
- Nâng hiệu quả sản xuất WhyGrain: đo cả vòng lặp agent sửa source → compile/reload → capture → review → chỉnh tiếp → export. Không tối ưu thời gian render cuối cùng bằng cách làm chậm các bước trước đó.
- Tiếp tục nhận thay đổi upstream; migration không làm gián đoạn BYOK, Cloud/local mode hay tính năng mới.

### 1.2 Non-goals

- Không rewrite toàn bộ sang Rust; không đặt mục tiêu phần trăm dòng Rust.
- Không thay Electron bằng Tauri, SolidJS bằng framework Rust, hoặc Koota ECS bằng Bevy trong phạm vi M0–M3.
- Không ép các project JSX/TSX hiện có chuyển sang JSON hay Rust. Scene graph/IR mới chỉ là biểu diễn nội bộ có version.
- Không chuyển adapter AI, agent SDK hoặc secure credential vault sang Rust chỉ để đồng nhất ngôn ngữ.
- Không thay đổi billing, provider routing, cơ chế opt-in hoặc transport bảo mật BYOK; không tự gọi API tính phí.
- Không tuyên bố giảm RAM/tăng tốc trước khi có benchmark end-to-end. Việc giữ Electron không tự loại bỏ chi phí Chromium.

## 2. Học hỏi từ Visual Studio Code

Nguồn chính thức đã đối chiếu ngày 2026-12-12:

| Nguồn | Điều Microsoft công bố | Áp dụng cho Orbital Studio |
| --- | --- | --- |
| [VS Code 1.148 — 25/11/2026](https://code.visualstudio.com/updates/v1_148) | Diff engine Rust/WASM thử nghiệm; CLI Rust được tối ưu kích thước | Chọn một hotspot nhỏ, giữ interface cũ, đóng gói native binary độc lập khi thích hợp |
| [VS Code 1.149 — 02/12/2026](https://code.visualstudio.com/updates/v1_149) | TextMate Rust/WASM và GPU renderer Rust/WASM được bật qua setting; GPU renderer có đường quay về DOM | Feature flag độc lập, renderer song song, fallback theo phiên, không bắt người dùng đổi project |
| [vscode-textmate PR #315](https://github.com/microsoft/vscode-textmate/pull/315) | Port dưới `rust/`, JS API tương thích, oracle đối chiếu và benchmark riêng native/WASM; PR merge 29/11/2026 | Port từng module, giữ TypeScript làm oracle, kiểm tra dữ liệu thật và đóng gói WASM qua npm |
| [vscode-ripgrep](https://github.com/microsoft/vscode-ripgrep) | Node package cung cấp cách sử dụng native binary ripgrep | Sidecar CLI/media worker chạy theo OS/arch, thay vì nhúng mọi chức năng vào renderer |

Microsoft báo cáo các cải thiện hiệu năng cho workload VS Code của họ, không phải cho Orbital Studio. Đặc biệt, cải thiện TextMate còn đến từ thay đổi regex engine. Không có cơ sở dùng số liệu của VS Code làm dự báo tốc độ video editor. Các tài liệu trên xác nhận việc port từng thành phần, không xác nhận kế hoạch thay toàn bộ VS Code/Electron bằng Rust.

**Quy trình bắt buộc cho mỗi module:** Profile → xác định contract → đóng băng oracle → port → parity → benchmark → experimental → review → stable hoặc giữ TypeScript. Chấp nhận kết quả no-go nếu Rust không mang lại lợi ích thực tế.

## 3. Kiến trúc baseline và điểm tích hợp

| Thành phần đang có | Đường dẫn baseline | Nhận xét / hướng xử lý |
| --- | --- | --- |
| Desktop Electron | `apps/desktop/src/main.ts`, `preload.ts`, `main-channels.ts` | Giữ Electron, context isolation và allowlist IPC; thêm bridge hẹp tại boundary hiện có |
| UI/editor | `apps/web/src/engine/create-engine.ts`, `editor.ts` | Engine tạo Koota world, gắn DOM input, AudioContext, frame loop; không chuyển tất cả state một lần |
| Pure math | `packages/runtime/src/math/{common,matrix2d,aabb,path,shape}.ts` | Pilot `common`, `matrix2d`, `aabb`; `path`/`shape` cần tách phần phụ thuộc Canvas |
| Transform/playback/motion | `packages/runtime/src/systems/{transform,playback,motion}.ts` | Giữ ECS owner trong TS ban đầu; tạo batch computation, không FFI từng entity |
| Renderer | `packages/runtime/src/systems/render.ts`, `systems/gradients.ts` | Baseline sử dụng Canvas 2D/OffscreenCanvas; Rust/WGPU phải tái hiện behavior, không chỉ đổi shader |
| Media | `packages/runtime/src/media/` | Mediabunny, decode, frame cache, audio sync, waveform, shader, mask; chuyển qua từng contract |
| Timeline | `apps/web/src/engine/timeline/`, `apps/web/src/engine/overlap.ts` | Layout, snapping, media, peaks, drawing; không đưa DOM/Koota object qua WASM |
| Silence detection | `apps/web/src/engine/silence/{detect,worker,remove.tsx}` | Worker đã decode theo block bằng Mediabunny; có thể port phép tính envelope trước khi thay decoder |
| Asset library | `packages/assets/` | Giữ manifest `assets.yml`, ID, hashing, import/cache behavior; xác minh thuật toán hiện hành trước khi port |
| JSX API | `packages/jsx/src/`, `packages/reconciler/` | Solid universal renderer; giữ tag vocabulary, project compiler và semantics của JavaScript |
| Source write-back | `apps/desktop/src/edit.ts`, `source.ts`, `projects.ts` | `ts-morph`, Babel/Solid compiler, esbuild; tránh mất ID, loop semantics, code/comment của người dùng |
| Encoder | `packages/encoder/src/` | Mediabunny; browser-grade Canvas, OfflineAudioContext, AudioWorklet, SharedArrayBuffer; native export là dự án riêng có gate |
| CLI/MCP | `apps/cli/`, `packages/dapi/`, `apps/desktop/src/dapi/` | Giữ tên tool, schema, exit code, transport và semantics; thêm worker trước khi thay CLI |
| BYOK/AI | `packages/ai-providers/`, `apps/desktop/src/credentials/`, `apps/desktop/src/ai-providers/` | Credential vault, routing, job ID, paid execution; giữ main process làm chủ |
| Agent host | `packages/agent-chat/src/host/` | Giữ các adapter Codex/Claude/Pi và SDK hiện có; tối ưu latency theo trace |

Tham khảo [README](https://github.com/ngominhtrungcmag/editor/blob/main/README.md), [runtime manifest](https://github.com/ngominhtrungcmag/editor/blob/main/packages/runtime/package.json), [encoder manifest](https://github.com/ngominhtrungcmag/editor/blob/main/packages/encoder/package.json), [desktop manifest](https://github.com/ngominhtrungcmag/editor/blob/main/apps/desktop/package.json), [BYOK architecture](https://github.com/ngominhtrungcmag/editor/blob/main/docs/byok/ARCHITECTURE.md) và [BYOK security](https://github.com/ngominhtrungcmag/editor/blob/main/docs/byok/SECURITY.md). Đọc lại tại HEAD thực tế trước mỗi milestone vì upstream có thể đổi cấu trúc.

## 4. Kiến trúc mục tiêu

```mermaid
flowchart TD
    UI[SolidJS UI / Electron renderer] --> APP[Existing editor / Koota / JSX reconciler]
    AGENT[Codex / Claude Code / Pi / external agents] --> DAPI[Existing CLI + MCP / DAPI]
    DAPI --> MAIN[Electron main: project, credentials, job policy]
    MAIN <--> APP
    APP --> SELECT[Per-module backend adapter]
    SELECT --> TS[TypeScript oracle / stable fallback]
    SELECT --> WASM[Rust WASM: math / timeline / animation]
    SELECT --> GPU[Experimental Rust WASM + WebGPU renderer]
    MAIN --> SERVICE[Private native worker transport]
    SERVICE --> NATIVE[Rust native: media / file tasks / render jobs]
    WASM --> CORE[Shared Rust computation / versioned IR]
    GPU --> CORE
    NATIVE --> CORE
    MAIN --> AI[Existing BYOK / Cloud / local routing]
```

### 4.1 Quyết định kiến trúc (ADR đề xuất)

| ADR | Quyết định ban đầu | Điều kiện xem xét lại |
| --- | --- | --- |
| ADR-001 | Electron + SolidJS tiếp tục là host chính | Chỉ đánh giá Tauri sau M7 nếu số liệu cho thấy shell là bottleneck và có phương án browser API tương thích |
| ADR-002 | TypeScript là oracle và source owner cho đến khi module mới đạt parity | Sau stable, có thể giữ oracle/test fixture mà không cần chạy hai engine trong production |
| ADR-003 | Rust pure core không phụ thuộc Electron, DOM, Node, provider SDK | Native/WASM binding nằm ở crate riêng |
| ADR-004 | WASM dùng `wasm-bindgen` và Vite integration; single-thread trước | Worker/SIMD/threads chỉ khi benchmark chứng minh và đã kiểm tra feature support/CSP |
| ADR-005 | Sidecar native cho job dài, có process isolation, timeout và protocol version | Cân nhắc N-API (`napi-rs`) nếu job nhỏ có chi phí IPC lớn; cần ABI/package tests |
| ADR-006 | Duy trì API và project format hiện tại; IR không thay source | Versioned IR xuất từ reconciler/snapshot; code tùy ý chỉ chạy trong môi trường hiện có hoặc đã được review |
| ADR-007 | Không dùng Rust như yêu cầu bắt buộc với mọi module | No-go được ghi trong ADR, có thể giữ TypeScript lâu dài |

### 4.2 Cấu trúc đề xuất (tạo khi cần, không scaffold toàn bộ từ đầu)

```text
apps/
  desktop/                        # giữ nguyên host
  web/                            # giữ nguyên UI
  cli/                            # giữ CLI cũ khi chưa đạt parity
packages/
  runtime/
  encoder/
  jsx/
  reconciler/
  assets/
  dapi/
  rust-bridge/                    # M1: bindings, loader, selector, typed arrays
rust/
  Cargo.toml                      # M1: Cargo workspace
  Cargo.lock
  rust-toolchain.toml
  crates/
    orbital-math/                 # M1: pilot pure Rust
    orbital-wasm/                 # M1: binding
    orbital-timeline/             # M2 (khi được duyệt)
    orbital-animation/            # M2
    orbital-audio/                # M2/M3
    orbital-worker/               # M3: native executable
    orbital-media/                # M3
    orbital-render/               # M4
    orbital-project-ir/           # M4
    orbital-encoder/              # M5
  fixtures/                       # sanitized, deterministic, generated corpus
  benches/
scripts/
  rust/                           # build/verify/package helpers, cross-platform
  benchmarks/                     # reproducible workloads
tests/
  parity/                         # TS oracle vs WASM/native
  golden-frames/                  # golden image/PCM fixtures
  performance/
docs/
  rust-migration/
    PLAN.md                       # tài liệu này
    STATUS.md
    ADR.md
    MODULE-MAP.md
    BENCHMARKS.md
    COMPATIBILITY.md
    ROLLBACK.md
```

Chỉ tạo `orbital-math`, `orbital-wasm` và `rust-bridge` ở M1. Những crate còn lại là dự kiến. Không thêm dependency lớn (Bevy, wgpu, Skia, FFmpeg) vào pilot.

## 5. Contract giữa TypeScript, WASM và native

### 5.1 WASM boundary

- Bên trong Rust dùng kiểu `f64` cho các phép toán tương ứng JavaScript Number; giữ quy ước góc độ, ma trận Canvas `{a,b,c,d,e,f}`, thứ tự multiply, units, EPS và hành vi giá trị biên.
- Boundary hiệu năng dùng `Float64Array`/`Float32Array`/`Uint32Array` với layout versioned, stride và length được kiểm tra; không serialize JSON từng entity hoặc từng frame.
- Batching theo tập entity/scene/operation; không gọi Rust cho mỗi phép cộng, mỗi pixel hoặc mỗi keyframe riêng lẻ. Đo riêng chi phí copy vào/ra WASM và cold init.
- M1 ưu tiên copy có kiểm soát, ownership rõ; chưa giả định zero-copy. Nếu dùng view vào linear memory sau này, phải xử lý memory growth, lifetime và concurrency.
- Adapter đồng bộ sau khi WASM đã khởi tạo; trước khi ready, dùng TS. Không tạo Promise trong hot frame loop chỉ để gọi WASM.
- JS giữ reference Koota entity, DOM/Canvas, filesystem handle và UI state; Rust nhận snapshot phẳng, trả output/diff thuần dữ liệu. Không giữ stale ECS IDs hoặc mutation ngầm.

Ví dụ interface đề xuất cho pilot (không phải API đã tồn tại):

```ts
export type MathBackendName = 'typescript' | 'rust-wasm';

export interface MathBatchBackend {
  readonly name: MathBackendName;
  readonly abiVersion: 1;
  // Input: [x,y,rotation,scaleX,scaleY,pivotX,pivotY,skewX,skewY] * n
  // Output: [a,b,c,d,e,f] * n
  compose2DBatch(input: Float64Array, output: Float64Array): void;
  // Input: [a,b,c,d,e,f,w,h] * n; output: [minX,minY,maxX,maxY] * n
  transformedAabbBatch(input: Float64Array, output: Float64Array): void;
  dispose(): void;
}
```

Tên public helper hiện tại như `compose2D`, `multiply2D`, `decompose2D`, `invert2D` giữ nguyên. Batch adapter mới chỉ nối vào một call site có bằng chứng profiling; không refactor toàn bộ caller để ép WASM. Trước khi commit output của Rust vào world, kiểm tra shape/version và revision tương ứng. Nếu có lỗi, bỏ output trung gian rồi tính lại bằng TS từ input gốc.

### 5.2 Native worker boundary (từ M3)

- Electron main spawn worker bằng executable path xác định lúc đóng gói; không thông qua shell, không nhận arbitrary command string từ UI/agent.
- Dùng stdio private giữa parent/child, frame protocol length-prefixed hoặc NDJSON giới hạn kích thước cho control plane. stdout chỉ protocol, stderr là log đã redacted. Không tạo network listener mới chỉ vì migration.
- Handshake trả protocol version, worker build ID, platform, arch và capabilities. ABI mismatch/missing binary -> unavailable.
- Mỗi request có `requestId`, `projectId`, `revision`, `operation`, `deadlineMs`; response trả `requestId`, status và typed result/error. Cancellation idempotent; kết quả trễ không được áp vào project/revision khác.
- Dữ liệu lớn truyền bằng file/descriptor hoặc buffer có kiểm soát, không dùng base64 từng frame 4K. RGBA8 3840×2160 ~31.64 MiB/frame; 30 FPS ~949 MiB/s nếu copy mỗi frame một lần.
- Giới hạn số worker, queue size, memory, payload, file sizes, timeout. Khi cancel phải giải phóng decoder/GPU/audio handles; crash worker không làm editor mất source.
- Main xác thực quyền truy cập project, canonical path và đích xuất. Output ghi file tạm cùng filesystem rồi finalize theo policy; không ghi đè khi job/revision hết hạn. Kiểm tra path traversal, symlink/reparse point và race trên file không tin cậy.
- Không mở rộng trust boundary của BYOK: worker media/math không nhận provider credential, cookie, toàn bộ environment hay quyền trả phí.

### 5.3 Backend selection và rollback

Đề xuất user-level settings (tích hợp vào hệ thống settings hiện có, không tạo project config bắt buộc):

```json
{
  "experimental.rust.math": false,
  "experimental.rust.timeline": false,
  "experimental.rust.animation": false,
  "experimental.rust.audioAnalysis": false,
  "experimental.rust.media": false,
  "experimental.rust.renderer": false,
  "experimental.rust.encoder": false,
  "experimental.rust.agentBackend": false
}
```

- Chỉ hiển thị flag đã có implementation; flag chưa làm không xuất hiện như tính năng khả dụng.
- Settings không bật tính năng trên máy người dùng nếu chưa opt-in trong giai đoạn experimental. Capability detection phải diễn ra trước backend selection.
- State machine mỗi module: `disabled → initializing → active → degraded/fallback`; `unsupported` cho môi trường không hỗ trợ. Chuyển lại TS ở safe boundary; không retry liên tục mỗi frame.
- Với phép toán thuần: retry bằng TS từ cùng input. Với renderer: swap surface/state tại frame boundary; giữ undo/redo, selection và project revision.
- Với file/export: fallback chỉ trước commit output, hoặc sau khi hủy sạch job cũ và người dùng xác nhận khi cần; không tự ghi đè output có sẵn.
- Với paid AI request: **không tự retry, không fallback provider/Cloud**. Giữ semantics BYOK hiện có.
- Diagnostics local: backend thực tế, reason code, build ID, số lần fallback; không gửi source, asset path, credential, prompt hoặc media ra ngoài. Không tự bật telemetry.

## 6. Roadmap và backlog triển khai

M0 → M1 → M1.5 → M2/M3 → M4 → M5 → M6 → M7 → M8. M2 và M3 có thể song song sau khi M1.5 đạt gate nếu không chạm cùng boundary. M6 thu thập trace từ M0 nhưng chỉ tối ưu sau khi có nguyên nhân. Các mốc là cổng chất lượng, không phải cam kết thời gian.

### M0 — Baseline, profiling và golden corpus

**Mục tiêu:** Xác định bottleneck thật và thiết lập cách đo lặp lại được.

- [ ] M0.01: Kiểm tra `git status`, HEAD, branch, upstream, hướng dẫn repo/AGENTS nếu có, npm scripts, CI và các tài liệu BYOK. Ghi lại commit baseline và các thay đổi chưa commit; không ghi đè công việc người dùng.
- [ ] M0.02: Chạy workspace checks hiện có và lưu kết quả PASS/FAIL/NOT RUN. Phân biệt lỗi baseline với regression.
- [ ] M0.03: Tạo corpus fixture nhỏ, trung bình, nặng; gồm project JSX, asset có license phù hợp và dữ liệu tổng hợp. Không commit media riêng tư/hospital data hoặc API key.
- [ ] M0.04: Instrument các span `project.open`, `source.compile`, `reconcile`, `transform`, `timeline.layout`, `capture`, `media.decode`, `encode`, `mcp.dispatch` bằng ID correlation; tránh instrumentation gây nhiễu benchmark.
- [ ] M0.05: Thu baseline macOS Apple Silicon; ghi CPU/GPU, OS, Node/Electron, RAM, resolution, FPS, power state, package build và git SHA. Mỗi lần đo có warm/cold tách biệt.
- [ ] M0.06: Xác định 3 hotspot lớn nhất theo tổng thời gian end-to-end; liệt kê độ trễ provider/model riêng, không quy cho renderer.

**Đầu ra:** `STATUS.md`, `BENCHMARKS.md`, corpus manifest có checksum, benchmark script và raw results. **Gate:** có số liệu hoặc ghi rõ môi trường không đo được; không chọn hotspot lớn tiếp theo theo cảm tính. M1 pilot có thể được duyệt như thử nghiệm tích hợp kể cả khi pure math chưa phải hotspot số 1; không vì thế bật Rust mặc định.

### M1 — Rust foundation + pure math pilot

**Phạm vi PR đầu tiên:** `rust/crates/orbital-math`, `orbital-wasm`, `packages/rust-bridge`, test/CI, settings flag math và tối đa một call site batch có cơ sở. Giữ `matrix2d.ts` và `aabb.ts` làm oracle.

- [ ] M1.01: Thêm Cargo workspace, pin Rust toolchain/MSRV sau khi kiểm tra dependency, lockfile, MPL-2.0 header; không sửa license upstream.
- [ ] M1.02: Port `common.ts`, `matrix2d.ts`, `aabb.ts` tương ứng; đặt tên Rust idiomatic nhưng lưu mapping hàm và public behavior.
- [ ] M1.03: Tạo Rust unit/property tests và TS oracle runner; xuất fixture deterministic từ TypeScript (seed cố định, tagged representation cho NaN/±Infinity/-0 vì JSON thường làm mất semantics).
- [ ] M1.04: Kiểm tra identity, compose, multiply, decompose, translate/rotate/scale/skew, inverse, transformed bounds, point/quad, reflection, pivot, singular matrices, scale 0, touching edges, thứ tự đỉnh, rotation/skew lớn.
- [ ] M1.05: Không tiện tay sửa hành vi baseline: `invert2D` hiện chia determinant trực tiếp; `quadsIntersect` hiện kiểm tra vertex containment, không phải SAT toàn diện. Các sửa lỗi semantics tách PR và thay oracle theo quyết định riêng.
- [ ] M1.06: Thêm WASM bindings, batch layout, validation và loader; tránh dependency DOM trong `orbital-math`.
- [ ] M1.07: Tạo TS adapter, auto fallback, một flag `experimental.rust.math`, diagnostic; flag off giữ nguyên đường chạy cũ. Test missing/corrupt WASM, ABI mismatch, panic/trap, invalid input, unsupported environment.
- [ ] M1.08: Đóng gói WASM qua workspace npm/Vite: kiểm tra path relative, CSP/worker, offline desktop, web build, clean clone và production bundle; không chỉ test Node CLI.
- [ ] M1.09: Benchmark batch 1/100/1.000/10.000 entity, tách kernel và full adapter; thử tại transform call site chỉ nếu M0 xác định hợp lý. Nếu scalar/batch chậm hơn TS, giữ Rust experimental, không bật mặc định.
- [ ] M1.10: CI format/clippy/test, build WASM, TS parity, packaged smoke test trên môi trường khả dụng. Ghi các platform chưa test; không tuyên bố đã đạt đa nền tảng.

**Gate:** toàn bộ mandatory parity pass, flag off không regression, flag on hoạt động trong editor đã build, fallback được kiểm thử, kết quả benchmark lưu được. Nếu Rust chưa nhanh hơn, M1 vẫn có thể hoàn thành ở trạng thái infrastructure-only, nhưng chưa được promote math stable.

### M1.5 — Đo và tối ưu quá trình mount JSX/TSX bằng TypeScript

[Baseline M0](BENCHMARKS.md) đo trung vị 0,8 / 28 / 10.464,7 ms cho span `reconcile` ở 16 / 128 / 1.000 hình chữ nhật. Span này bao trọn `mount(code, world)`, gồm cả đánh giá bundle. Ba kích thước chưa đủ để kết luận độ phức tạp hoặc quy lỗi cho SolidJS, Koota hay reconciler. Giữ `experimental.rust.math` mặc định tắt.

- [ ] M1.5.01: Chạy lại baseline trước khi sửa. Giữ fixture và hash M0, thêm mốc 256/512 và một scene lồng nhóm có vòng lặp Solid. Đo riêng mount lần đầu và reload sau một thay đổi TSX. Lưu raw, SHA, môi trường và seed.
- [ ] M1.5.02: Tách evaluate, khởi tạo document, render và dispose. Dùng CPU profile và bộ đếm để kiểm tra chi phí tạo entity, gắn con, observer, reactive update, duyệt cây và cập nhật cache. Không cộng trùng span lồng nhau. Xác nhận nguyên nhân bằng thí nghiệm có đối chứng, tắt instrumentation chi tiết khi đo hiệu năng.
- [ ] M1.5.03: Thêm regression test trước khi sửa. Tối ưu nhỏ nhất tại nguyên nhân đã xác nhận trong TypeScript. Giữ thứ tự node, ID, semantics của props động, vòng lặp, observer và cleanup. Nếu chưa xác nhận được nguyên nhân, ghi HOLD.
- [ ] M1.5.04: So trước/sau cùng input về cây scene, thứ tự timeline, PNG ở nhiều frame, sửa TSX → reload → chỉnh qua editor → ghi source → mở lại. Kiểm tra undo/redo, nhiều scene, dispose/remount và mount lỗi. Chạy workspace checks và diễn tập rollback.
- [ ] M1.5.05: So sánh xen kẽ baseline/candidate cùng cấu hình release theo mục 8. Báo median, p95 khi đủ mẫu, RSS, raw và tổng thời gian vòng lặp. Cập nhật STATUS.md sau từng task và BENCHMARKS.md khi có số đo. Không ghi đè raw M0.

**Gate:** Có bằng chứng nguyên nhân, parity bắt buộc và rollback PASS. Trên fixture 1.000 rect, median mount giảm ≥ 20% và median toàn vòng giảm ≥ 10%. Kiểm tra p95 không tăng quá 5% trên workload mục tiêu với ít nhất 20 mẫu đo mỗi bên. Kiểm tra cả scene nhỏ, vừa và lồng nhóm để phát hiện regression. Thiếu bằng chứng, lỗi chưa xử lý hoặc không đạt ngưỡng thì HOLD và dừng trước M2/M3. Không dùng kết quả mount để suy ra lợi ích playback hoặc export.

### M2 — Timeline, transform, animation và audio computation

**Điểm bắt đầu:** `systems/transform.ts`, `systems/motion.ts`, `engine/timeline/layout.ts`, `snapping.ts`, `engine/overlap.ts`, `engine/silence/detect.ts`. Chọn từng module theo M0, không bắt buộc port tất cả.

- [ ] M2.01: Tách input/output thuần dữ liệu từ ECS cho hierarchy transform; giữ entity IDs, parent order, visibility, clip và hit test semantics.
- [ ] M2.02: Port row layout, overlap, snapping hoặc timeline query có hotspot; test tie-break, nested groups, row heights, collapsed nodes, trim, split, keyframe rows, boundary frame.
- [ ] M2.03: Port nhóm animation interpolation/easing có contract rõ; giữ Anime.js và custom shader/JS behavior ngoài phạm vi. Test keyframe exact endpoints, repeat, reverse, fractional timing, duration 0.
- [ ] M2.04: Port silence envelope và waveform aggregation theo block nếu có lợi; giữ Mediabunny decode ban đầu. Test mono/stereo, sample rate, chunk boundary, no-audio, short/long silence và timestamps.
- [ ] M2.05: Tạo differential/property tests, batch benchmark, integration tests kéo/thả/seek/edit/undo; tách flag từng module.

**Gate:** parity và hiệu năng theo từng module; không thay ECS/source format; không ghi thay đổi sai vào TSX khi transform/timeline Rust active. Module no-go giữ TS.

### M3 — Native media utilities và worker

**Thứ tự:** probe → waveform/silence → thumbnail/filmstrip → asset indexing/hashing → đánh giá CLI adapter. Chưa thay playback engine hay encoder.

- [ ] M3.01: Xây `orbital-worker` với handshake, capability, framed IPC, bounded queue, cancellation, crash/restart policy; test fake worker.
- [ ] M3.02: So sánh FFmpeg sidecar, GStreamer và thư viện Rust phù hợp bằng spike có license/codec matrix. Chọn một backend theo workload, packaging và khả năng support; không mặc định cài cả hai.
- [ ] M3.03: Native probe/capture thumbnail theo contract hiện có; so sánh duration, rotation, SAR, color space, pixel format, keyframe/seek, VFR, media hỏng, file thiếu audio/video.
- [ ] M3.04: Audio peak/silence processing cho file dài; bounded memory, không decode toàn bộ RAM, cache versioning, test cancellation và cache invalidation.
- [ ] M3.05: Port asset hash/index chỉ nếu giữ chính xác digest, ID, cache key, manifest và dedup semantics. Nếu đổi hash, cần migration riêng tương thích ngược; không thuộc M3 mặc định.
- [ ] M3.06: DAPI `probe`, `grab`, `filmstrip`, `waveform` gọi adapter nội bộ; CLI `diffusion`/`dapi` hiện tại tiếp tục hoạt động. Đối chiếu JSON schema, stderr/exit code, timestamp và path policy.
- [ ] M3.07: Package executable theo OS/arch, verify checksum và provenance, code signing/notarization khi phát hành; không load binary từ thư mục project không tin cậy. Web standalone giữ browser implementation.

**Gate:** kết quả media đúng contract, hủy không rò tài nguyên, lỗi worker không crash editor, package smoke test và license review pass; ít nhất một tác vụ end-to-end có cải thiện đo được trước khi bật backend mặc định.

### M4 — Experimental Rust/WASM GPU renderer

**Đây là milestone lớn nhất về tính tương thích hình ảnh.** Chưa bỏ `render.ts`. WGPU là ứng viên GPU abstraction; Vello hoặc Skia là ứng viên 2D/text/compositing. Spike trước, chọn stack sau. Không mặc định text/font/filter semantics của Canvas 2D được tái hiện chính xác bằng WebGPU.

- [ ] M4.01: Lập feature inventory từ `render.ts`, `systems/gradients.ts`, `utils/text`, `utils/surface`, decoder/shader/media và docs JSX. Ma trận supported/unsupported cho scene.
- [ ] M4.02: Định nghĩa `SceneIR` có version, stable IDs, order, transform, timing, clips, assets, paints, text và capabilities. Reconciler/source vẫn là owner; IR chỉ snapshot nội bộ. Dùng dirty updates sau khi snapshot đúng.
- [ ] M4.03: Proof-of-concept offscreen: rectangle, ellipse, path, group/transform, solid fill/stroke và alpha blending; compare golden frames.
- [ ] M4.04: Bổ sung gradient, image/video frame, text layout/shaping/font fallback, Vietnamese diacritics, Unicode/emoji, clipping/mask, blend, effects và transitions theo thứ tự sử dụng thực tế.
- [ ] M4.05: Hỗ trợ custom shader/WebGPU/three.js project theo contract riêng. Scene chưa hỗ trợ chọn TS renderer toàn scene (không silently bỏ element); đánh giá compositing hybrid sau nếu thật sự cần.
- [ ] M4.06: Integrate preview surface, hit regions, camera/pointer, resizing, DPR, playback; giữ interaction/selection/timeline/source write-back. Preview và capture sử dụng cùng behavior được kiểm thử.
- [ ] M4.07: Xử lý GPU adapter/device loss, texture/cache budget, resize, context reset, unsupported features và shutdown. Một failure circuit breaker theo window/session.
- [ ] M4.08: Benchmark frame time p50/p95/p99, dropped frames, input-to-preview latency, CPU, RAM/VRAM và GPU time trên same scene. Test cold start, nhiều scene, 1080p/4K; fixed visual settings.

**Gate:** từng nhóm scene có capability coverage và golden results; unsupported scene fallback nguyên vẹn; không promote nếu preview khác export hoặc có lỗi font/text/video nghiêm trọng. Rust renderer experimental có thể phát hành cho subset scene, phải công khai subset.

### M5 — Native headless rendering và encoding

- [ ] M5.01: Xác định đường thực thi headless hiện tại, phân biệt headless browser-grade context với native không Chromium. Giữ browser-grade fallback.
- [ ] M5.02: Thiết kế snapshot job immutable: source revision, IR version, asset hash/path policy, frame range, rational FPS, resolution, font/audio config, seed/time behavior và render capabilities.
- [ ] M5.03: Tiếp tục compiler Solid/JSX hiện hành ở Node/host khi cần; native worker tiêu thụ IR và media. Với composition tùy ý, custom shader hoặc animation dựa trên JS, dùng fallback nếu IR không biểu đạt được. Không chạy JS không tin cậy trong process có secret.
- [ ] M5.04: Native offscreen rendering và native encoding spike; chọn CPU/GPU decode/encode theo capability, màu, codec, license và driver; thử Metal/VideoToolbox trên macOS, backend tương ứng trên Windows/Linux nếu khả dụng.
- [ ] M5.05: Audio mixing, resampling, playback speed, sample-accurate timestamps và A/V sync. Rational FPS 23.976/29.97/30/60 và VFR input; không tích lũy rounding error.
- [ ] M5.06: Streaming frame pipeline, bounded buffers, backpressure, cancellation, progress, temp output, atomic finalize, disk-full/error handling. Không lưu toàn bộ frame video dài trong RAM.
- [ ] M5.07: Headless CLI/agent integration qua DAPI, test `capture`/export không mở cửa sổ với scene đã support. Test crash giữa job, duplicate request ID, project switch, asset thay đổi, output đã tồn tại.
- [ ] M5.08: Benchmark render 1080p/4K, visual quality tại codec/bitrate tương đương, A/V drift, RAM/VRAM và throughput 1/2 workers. Chọn concurrency theo CPU/GPU/RAM, không chạy vô hạn.

**Gate:** scene được công bố hỗ trợ render headless, có parity hình/âm thanh và export metadata, không hỏng project; unsupported project trả thông tin rõ hoặc dùng fallback theo policy. Không tuyên bố full native headless cho mọi JSX khi còn phụ thuộc browser runtime.

### M6 — Agent production performance

- [ ] M6.01: Trace toàn bộ Codex/Claude/Pi edit–reload–capture–review loop, phân tách model waiting, tool overhead, compile, render và user wait. Đo deterministic replay trước, live agent smoke riêng khi được phép.
- [ ] M6.02: Tối ưu compile/reload và asset/scene cache; coalesce file watcher events mà không mất edit; invalidation theo project/source revision và dependencies.
- [ ] M6.03: Kiểm tra JSX parser/write-back: chỉ spike Oxc/SWC nếu profiling xác nhận `ts-morph`/compile là hotspot. Không thay parser bằng AST khác mà làm mất comments, expression, loops, formatting hoặc stable IDs; fixture round-trip bắt buộc.
- [ ] M6.04: Batch tool/capture chỉ khi phù hợp contract; nếu thêm endpoint mới, version và document nó, không đổi schema tool cũ.
- [ ] M6.05: Cân nhắc Rust CLI (`clap`) và MCP (`rmcp`) khi có lợi ích đo được; giữ `diffusion`, alias `dapi`, tool namespace, config discovery, JSON result, error/exit code, cancellation. Không tạo MCP server thứ hai có quyền BYOK rộng hơn.
- [ ] M6.06: Giữ agent adapters Node/SDK nếu không phải bottleneck. AI gateway migration là ADR riêng, phải review billing, credential, URL validation, job lifecycle và platform security trước khi triển khai.

**Gate:** deterministic production loop cải thiện theo mục tiêu M0, các agent tiếp tục edit và người dùng chỉnh lại được, không thêm paid calls hoặc thay đổi project ngầm.

### M7 — Stabilization, rollout và upstream sync

- [ ] M7.01: Review toàn bộ module experimental, ghi coverage, benchmark, regression và support matrix; phân loại promote/hold/reject.
- [ ] M7.02: Test upgrade từ phiên bản cũ, project cũ, downgrade/rollback, offline, flag off/on, thiếu WASM/native artifact và nhiều project mở đồng thời.
- [ ] M7.03: Release experimental opt-in → preview → stable từng module sau review. Giữ đường tắt disable/fallback và support diagnostics. Không chuyển tất cả flag cùng lúc.
- [ ] M7.04: Cross-platform CI + packaged smoke test; review security, MPL notices, third-party deps/codec obligations và binary signing.
- [ ] M7.05: Đồng bộ upstream, cập nhật oracle, test corpus, contract và ADR; không đổi oracle chỉ để làm test pass.

**Gate:** đầy đủ evidence, không P0/P1 regression, rollback được diễn tập, release notes trung thực. TypeScript implementation chỉ cân nhắc xóa sau ít nhất hai chu kỳ release ổn định đề xuất và maintainer phê duyệt; giữ oracle hoặc fixtures nếu cần.

### M8 — Desktop architecture review (tùy chọn)

Đo memory/process overhead của Electron còn lại, WebView capability matrix, browser API/GPU/codec, packaging và ảnh hưởng upstream. Chỉ thực hiện spike Tauri nếu lợi ích đáng kể và có yêu cầu sản phẩm rõ. Kết luận có thể là tiếp tục Electron vĩnh viễn. Không coi thay shell là định nghĩa hoàn thành Rust migration.

## 7. Test strategy — oracle, parity và dữ liệu thật

| Lớp | Kiểm thử bắt buộc |
| --- | --- |
| Pure Rust | Unit, deterministic property tests, edge case, overflow/NaN, malformed input; seed ghi rõ |
| TS vs WASM/native | Gọi cùng input/fixture, kiểm tra value/error/order; báo mismatch với seed, module, commit và input tối giản |
| Integration | Project open/save, reload, drag/trim/split, undo/redo, timeline, multi-scene, capture, export, đóng/mở lại project |
| Source round-trip | Agent sửa source → UI update → người dùng sửa UI → source update; giữ stable ID, comments/expressions cần thiết, không mất nội dung khác |
| Visual | Golden frame raw PNG ở nhiều thời điểm và resolution; font/environment pin; compare per pixel + perceptual metric + review các fixture quan trọng |
| Audio | PCM fixture, peak/silence, sample rate, channel, start/end, fractional FPS, audio/video drift, file dài |
| Failure/fallback | WASM không tải, ABI mismatch, invalid payload, device loss, worker crash/hang, cancel, out-of-disk, stale revision, project switch |
| Security | Path traversal/symlink, malformed IPC, unauthorized local request, redacted logs, BYOK/no Cloud fallback; mocked provider only |
| Packaging | Clean checkout, web build, Electron packaged offline, binary OS/arch đúng, license/signing, missing artifacts |

### 7.1 Corpus đề xuất

| ID | Workload | Nội dung |
| --- | --- | --- |
| F01 | Pure geometry | Ma trận, AABB, degenerate transforms, nested rect, deterministic random fixtures |
| F02 | Small composition | 10–30 nodes, text tiếng Việt, SVG/path, 1080p 30fps, 10–30s |
| F03 | WhyGrain motion graphics | Project mẫu được phép dùng, 1080p/4K, nhiều scene, keyframes, gradients, captions, voiceover |
| F04 | Large timeline | 500–2.000 clips/nodes tổng hợp, nested groups, nhiều track, snapping/seek liên tục |
| F05 | Mixed media | H.264/HEVC/VP9/AV1/AAC/PCM theo codec có hỗ trợ; VFR, portrait/rotation, mono/stereo, missing track, corrupt file |
| F06 | Long-form production | 15–20 phút hoặc proxy fixture cùng complexity, 1080p/4K, audio + animation; đo RAM growth và A/V sync |
| F07 | Custom composition | Solid loops/signals, dynamic props, external JS/three.js/custom shader, project unsupported; kiểm tra fallback |
| F08 | Agent loop | Chuỗi sửa TSX đã ghi/định nghĩa trước, reload, capture 10–20 lần, edit UI, export; không gọi LLM để benchmark deterministic |

Các kích thước trên là fixture mục tiêu, chưa có sẵn trong repository. Dùng project WhyGrain thật chỉ khi được cấp quyền, ưu tiên proxy/generative fixture và license rõ. Mỗi fixture có manifest: SHA/source, duration, resolution, FPS, expected capability, asset checksums, license, seed.

### 7.2 Quy tắc so sánh

- Integer, ID, enum, row/clip order, error code, frame index: exact equality.
- Pure `f64` hữu hạn: ngưỡng ban đầu đề xuất `abs(actual - expected) <= 1e-9 + 1e-9 * abs(expected)`; dùng circular angle comparison khi contract yêu cầu. `NaN`, ±Infinity và signed zero kiểm tra semantics riêng; không nới ngưỡng để che lỗi.
- Golden visual: bắt đầu bằng exact PNG cho cùng renderer/font/environment; cross-renderer đề xuất SSIM ≥ 0.99 và kiểm tra vùng text/edge/alpha, kèm visual review. Chốt ngưỡng theo M0 trước khi xem output Rust. Không dùng SSIM đơn lẻ để cho qua missing element.
- Audio: timestamps/selection semantics theo oracle, sample compare khi decoder/mixer giống nhau; khi codec khác, định nghĩa RMS/peak tolerance và drift budget trước. Mục tiêu ban đầu long-form drift tuyệt đối ≤ 1 frame tại các mốc kiểm tra; không lấy ngưỡng này thay cho test sample-level.
- Golden thay đổi chỉ khi có lý do nghiệp vụ và review độc lập; không regenerate expected output từ Rust để làm pass parity.

## 8. Benchmark và tiêu chí promote

### 8.1 Quy trình đo

1. Release build cùng input, platform, font, GPU/codec settings, output quality; ghi SHA, binary version và flags. Không so debug Rust với release JS hoặc ngược lại.
2. Warm-up tối thiểu 3 lần, đo 10–20 lần cho task ngắn; task dài đo ít nhất 3 lần nếu khả thi. Ghi median, p95/p99 khi đủ mẫu, min/max và raw samples. Không loại outlier tùy ý.
3. Đo cold startup/module init riêng; alternation TS/Rust để giảm bias cache/thermal; ghi power/thermal, concurrent workload và GPU availability.
4. Đo microbench kernel, full adapter gồm copy/IPC, và end-to-end app. Với memory, ghi cả renderer/main/worker RSS hoặc metric tương đương và VRAM nếu đo được, không chỉ WASM heap.
5. Chạy agent replay deterministic trước; live-agent run có model/provider/version riêng, không quy thời gian LLM biến động cho Rust. Không dùng paid provider khi chưa được phê duyệt.
6. CI thông thường kiểm tra correctness; performance gate chỉ áp trên runner/hardware đủ ổn định. Nếu runner ồn, dùng manual controlled benchmark thay vì tạo kết quả giả.

### 8.2 Mục tiêu nghiệm thu đề xuất (không phải số liệu thực tế)

| KPI | Mục tiêu để xem xét promote |
| --- | --- |
| Functional parity | 100% mandatory fixtures/tests pass, zero unresolved mismatch nghiêm trọng |
| Module hot path | Median full-adapter latency giảm ≥ 20% hoặc memory giảm ≥ 20% trên workload đã chọn |
| End-to-end UX | Hotspot liên quan giảm ≥ 10% trên workload chính, hoặc lợi ích ổn định/khả năng native được maintainer chấp thuận |
| Tail latency | p95 không regression > 5% trên workload mục tiêu; đánh giá noise trước khi kết luận |
| Frame budget | 30fps: 33.33 ms/frame; 60fps: 16.67 ms/frame; đo p95 full frame và dropped frames, không chỉ kernel |
| Agent cycle | Mục tiêu giảm ≥ 20% phần thời gian local edit/reload/capture; tổng thời gian live agent báo riêng |
| Startup/package | Flag off không regression > 5% startup median; theo dõi kích thước package và memory, lập budget sau M0 |
| Stability | Zero blocker/P0/P1 mới, cancel/fallback test pass, không tăng RAM không giới hạn qua workload dài |
| Compatibility | UI/source/CLI/MCP/project/BYOK contract giữ nguyên; target platform được kiểm thử thực tế |

Các ngưỡng này có thể được điều chỉnh bằng ADR dựa trên baseline trước khi triển khai, không chỉnh hậu nghiệm để hợp thức hóa kết quả. Module Rust chỉ có microbenchmark tốt nhưng end-to-end không tốt -> hold/no-go hoặc giữ experimental.

### 8.3 Mẫu kết quả (điền bằng số đo thật)

```text
module: math
baseline_sha: <git SHA>
candidate_sha: <git SHA>
platform: <os/arch/cpu/gpu/ram>
workload: F01/F03
build: release
backend: typescript | rust-wasm | rust-native
cold_init_ms: NOT_RUN
kernel_p50_ms: NOT_RUN
adapter_p50_ms: NOT_RUN
adapter_p95_ms: NOT_RUN
end_to_end_p50_ms: NOT_RUN
rss_peak_mib: NOT_RUN
vram_peak_mib: NOT_RUN
parity: NOT_RUN
fallback: NOT_RUN
decision: HOLD
raw_results: <relative path>
```

## 9. Build, CI, distribution và dependency policy

### 9.1 Lệnh baseline hiện có (đọc từ `package.json`)

```bash
npm ci
# Tạo .env theo .env.example nếu cần; không commit key hoặc ghi đè cấu hình đang có.
npm run check
npm run lint
npm run test
npm run build
npm run build:desktop
```

`npm run build` là build web, không mặc nhiên bao gồm packaged Electron. Đọc scripts hiện hành, dùng `npm run make` hoặc workflow đóng gói đúng nền tảng khi kiểm tra release; ghi rõ lệnh và lỗi baseline. Nếu checkout chưa sạch, không tự reset/stash/xóa file người dùng.

### 9.2 Lệnh Rust đề xuất sau khi M1 tạo cấu trúc

```bash
rustup target add wasm32-unknown-unknown
cargo fmt --manifest-path rust/Cargo.toml --all -- --check
cargo clippy --manifest-path rust/Cargo.toml --workspace --all-targets -- -D warnings
cargo test --manifest-path rust/Cargo.toml --workspace --locked
cargo build --manifest-path rust/Cargo.toml -p orbital-wasm --target wasm32-unknown-unknown --release --locked
# M1 phải cung cấp script đã pin wasm-bindgen toolchain để sinh JS/.d.ts/.wasm.
# Các npm scripts dưới đây chưa tồn tại; cần triển khai, document và test.
npm run rust:build:wasm
npm run rust:test:parity
npm run rust:bench
```

- Pin toolchain và `wasm-bindgen` CLI/runtime tương thích, `Cargo.lock`, npm lock. Generated bindings tạo qua script, không sửa tay. Build sạch từ checkout và kiểm tra artifact checksum.
- Giữ workflow TS hiện có không bắt buộc cài Rust đối với stable path ở giai đoạn thử nghiệm, theo cách đóng gói artifact được duyệt. Experimental CI phải build thật từ Rust source, không dùng stub pass giả. Release Rust-enabled package phải fail nếu thiếu artifact bắt buộc, không quảng cáo feature bị bỏ.
- Test WASM trong Chromium/Electron, standalone web nếu được support, Vite dev và production. Không tự tắt CSP/context isolation để load WASM. Worker/SAB/SIMD cần capability detection; tránh giả định mọi browser có cùng WebGPU/WebCodecs.
- Native worker build theo matrix macOS arm64/x64, Windows x64/arm64, Linux x64/arm64 **chỉ những target maintainer cam kết support**. Ưu tiên macOS arm64 trước; công bố rõ target chưa support. CI compile không thay thế GPU/codec/hardware runtime tests.
- Release lưu artifact provenance, dependency/license inventory (SBOM nếu phù hợp), third-party notices, signing/notarization theo platform. Kiểm tra FFmpeg/GStreamer plugin và cấu hình codec LGPL/GPL; không assume mọi binary phát hành cùng license.
- Định kỳ audit Rust deps (ví dụ cargo-audit/cargo-deny theo khả năng CI), npm deps, unsafe code; ưu tiên minimal dependency và safe Rust; review riêng mọi unsafe/FFI.

## 10. BYOK, MCP và bảo mật không được regression

Dựa trên [docs/byok/SECURITY.md](https://github.com/ngominhtrungcmag/editor/blob/main/docs/byok/SECURITY.md), [ARCHITECTURE.md](https://github.com/ngominhtrungcmag/editor/blob/main/docs/byok/ARCHITECTURE.md) và `apps/desktop/src/dapi/server.ts` tại baseline. Tài liệu mô tả yêu cầu thiết kế, không tự chứng minh implementation đã đầy đủ; agent phải xác minh test hiện có và trạng thái HEAD.

- [ ] Không truyền raw credential vào WASM, renderer, native media worker, log, error, project hay environment của agent không được cấp quyền.
- [ ] Giữ Electron main credential vault và chính sách fail-closed; không đưa key vào project/IR hoặc làm API get-secret generic.
- [ ] Giữ Cloud/BYOK/local routing rõ ràng; legacy loopback TCP không được nâng quyền BYOK. Private socket và per-provider opt-in giữ policy hiện tại; nền tảng chưa support không tự mở TCP fallback.
- [ ] Preserve job IDs (`byok:`), original project/destination, session, cancellation và output routing; không resubmit ambiguous paid request, không tự fallback Cloud.
- [ ] Kiểm tra file path, permissions, IPC sender/runtime schema, payload limits, media signature, timeout. Native worker chỉ được đọc/ghi theo request hợp lệ.
- [ ] Không thay namespace/tool schema của MCP nếu chưa có versioning và migration được duyệt. Test CLI/agent hiện có, bao gồm error/exit behavior.
- [ ] Chỉ mocked provider tests trong migration CI. Live provider/API tính phí cần phê duyệt riêng.

## 11. Upstream sync, branch và quy trình PR

- Dùng branch `feat/rust-foundation` cho M0/M1 hoặc chia `perf/baseline` và `feat/rust-foundation` để review độc lập. Các module sau dùng `feat/rust-<module>`/`perf/<module>`; không push thẳng main nếu chưa được phép.
- Tách PR nhỏ: oracle/benchmark trước, port + parity, integration flag, rollout. Giữ source TS gần upstream; ưu tiên adapter/wrapper riêng thay vì fork sâu `render.ts`/`projects.ts` quá sớm.
- Trước khi sync, đọc [docs/byok/UPSTREAM-SYNC.md](https://github.com/ngominhtrungcmag/editor/blob/main/docs/byok/UPSTREAM-SYNC.md). Fetch upstream nếu được phép; xem diff contract và module đã port, cập nhật oracle và chạy parity sau merge. Không tự động merge upstream khi chưa review.
- Mỗi PR có mục: phạm vi, source files và contract, fixture/test evidence, benchmark trước/sau, unsupported cases, fallback, platform, security/license review, rollback, upstream impact.
- Giữ commit có thể revert. Không squash làm mất logic cần trace nếu policy repo không cho phép. Không commit build output khổng lồ, asset riêng, secret hay dữ liệu nhạy cảm.

## 12. Rủi ro và quyết định go/no-go

| Rủi ro | Dấu hiệu | Biện pháp / quyết định |
| --- | --- | --- |
| WASM FFI chậm hơn JS | Microbench tốt nhưng full adapter chậm | Batch, reuse buffer, đo copy; nếu không có lợi ích, giữ TS |
| Hai engine lệch semantics | Timing, matrix, selection, text khác | Oracle/differential test, shared fixture; không promote |
| Rust renderer không đủ feature | Mất mask, font, blend, shader | Capability matrix, fallback cả scene; không bỏ element |
| Native worker làm tăng overhead | IPC/RSS nhiều process | Bounded worker pool, reuse process; giữ media browser nếu phù hợp |
| GPU/codec khác nền tảng | Device loss, màu sai, seek lệch | Platform test, color metadata, device fallback, unsupported report |
| JSX arbitrary execution khó headless | IR thiếu behavior động | Giữ JS host/sandbox hiện có; native subset rõ ràng |
| Khó merge upstream | Conflicts ở hot files | Small adapters, mapping file, sync parity tests |
| Rò key hoặc paid retry | Log/raw env, route Cloud | Fail closed, giữ BYOK boundary, mock tests, security gate |
| License/packaging blocker | Codec/GPL hoặc unsigned binary | Review legal/license trước distribute; đổi dependency hoặc giữ backend cũ |
| Quá nhiều công việc song song | Nhiều crate rỗng, feature chưa dùng | Một vertical slice/M1, WIP limit, no-go được chấp nhận |

## 13. Checklist bàn giao mỗi milestone

- [ ] Status cập nhật với task ID, SHA/branch, module/flag, kết quả và owner/reviewer (nếu có).
- [ ] Implementation chạy được trong app hoặc phạm vi worker/CLI được công bố, không chỉ scaffold.
- [ ] Có lệnh chạy lại và fixture/seed; test PASS/FAIL/NOT RUN trung thực, lỗi baseline tách riêng.
- [ ] Benchmark raw + bảng so sánh, ghi rõ môi trường và giới hạn. Không số đo tự tạo.
- [ ] Parity/visual/audio/source-round-trip tương ứng pass; unsupported cases công bố.
- [ ] Rollback diễn tập, không mất source/project; flag off đã được kiểm tra.
- [ ] License, security, BYOK, project compatibility, upstream impact đã review theo phạm vi.
- [ ] Không nâng experimental thành default nếu chưa đạt gate và maintainer chưa đồng ý.
- [ ] Bàn giao next action rõ ràng: promote, hold, reject, hoặc milestone tiếp theo.

Mẫu `STATUS.md`:

```markdown
| ID | Status | Evidence | Blocker | Next action |
| --- | --- | --- | --- | --- |
| M0.01 | NOT_STARTED | - | - | inspect HEAD |
| M1.01 | NOT_STARTED | - | M0 | create workspace after baseline |

Allowed statuses: NOT_STARTED, IN_PROGRESS, BLOCKED, PASS, FAIL, HOLD.
PASS requires implementation and reproducible evidence. NOT_RUN is a test result,
not proof of success. Update baseline/candidate SHA and supported platforms.
```

## 14. Prompt triển khai M0–M1 cho Codex / Claude Code / Pi Agent

Sao chép đoạn sau vào agent đang có quyền truy cập checkout thật. Phạm vi mặc định là M0–M1, không tự triển khai các milestone sau khi chưa qua gate.

```text
Bạn là kỹ sư phụ trách Progressive Rust Migration cho Orbital Studio.
Repository: https://github.com/ngominhtrungcmag/editor
Đọc docs/rust-migration/PLAN.md làm nguồn yêu cầu chính.

Mục tiêu: triển khai M0 (baseline/profiling) và M1 (Rust/WASM math pilot)
theo mô hình Microsoft VS Code. Giữ nguyên Electron, SolidJS, Koota,
JSX/TSX project format, source write-back, CLI/MCP, BYOK và upstream behavior.
Không chuyển Tauri, không rewrite renderer, không thay codec/provider.

1. Đọc AGENTS.md nếu có, README, package manifests, docs/byok, CI và code
   liên quan. Kiểm tra git status/HEAD; bảo toàn mọi thay đổi người dùng.
   Baseline tài liệu là f510beb2, nhưng dùng HEAD thực tế và ghi chênh lệch.
2. Chạy baseline checks khả dụng. Tạo benchmark/corpus và đo thực tế;
   lưu raw results, phân biệt lỗi baseline. Không bịa số liệu hoặc test pass.
3. Tạo Cargo workspace dưới rust/ với orbital-math, orbital-wasm và
   packages/rust-bridge. Pin toolchain/dependencies, MPL headers, lockfiles.
   Không tạo crate rỗng của các milestone tương lai.
4. Dùng TypeScript common.ts, matrix2d.ts, aabb.ts làm oracle; port pure math,
   test edge cases và differential parity. Không sửa semantics baseline
   như singular inverse hoặc vertex-containment quadsIntersect trong PR này.
5. Thêm WASM batch API, typed adapter, flag experimental.rust.math mặc định
   off, capability detection, fallback và diagnostic. Không gọi FFI từng
   entity. Chỉ integrate một call site có bằng chứng profiling; nếu chưa
   có, bàn giao pilot ở trạng thái experimental/infrastructure-only.
6. Test flag off/on, missing/corrupt artifact, panic, ABI mismatch, browser/
   Electron build và project round-trip tương ứng. Đo kernel, full adapter,
   app end-to-end, cold init và memory; giữ raw results.
7. Thêm build scripts/CI, hướng dẫn tái hiện clean build; giữ npm stable
   workflow và BYOK security. Không gọi API tính phí, không đưa secret
   vào WASM/worker/log. Không tự thay provider hoặc mở network listener.
8. Cập nhật STATUS.md, ADR.md, MODULE-MAP.md, BENCHMARKS.md,
   COMPATIBILITY.md, ROLLBACK.md với kết quả thực tế. Báo rõ blockers,
   platform chưa test, test FAIL/NOT RUN và module go/no-go.
9. Thực hiện thay đổi chạy được và test trong checkout; không chỉ viết plan.
   Không tự push, merge, publish hay promote feature default nếu chưa có
   yêu cầu. Nếu được phép commit, dùng branch nhỏ và commit có thể revert.
   Dừng ở gate M1, bàn giao SHA/diff, command tái hiện và next milestone.
```

## 15. Nguồn tham khảo kỹ thuật và việc cần xác minh

- Microsoft: [VS Code 1.148](https://code.visualstudio.com/updates/v1_148), [VS Code 1.149](https://code.visualstudio.com/updates/v1_149), [TextMate Rust port PR #315](https://github.com/microsoft/vscode-textmate/pull/315), [vscode-ripgrep](https://github.com/microsoft/vscode-ripgrep).
- Orbital Studio: [commit baseline](https://github.com/ngominhtrungcmag/editor/commit/f510beb2a7e5583a877174baa67dc6522501d54f), [runtime math](https://github.com/ngominhtrungcmag/editor/tree/main/packages/runtime/src/math), [renderer](https://github.com/ngominhtrungcmag/editor/blob/main/packages/runtime/src/systems/render.ts), [encoder](https://github.com/ngominhtrungcmag/editor/tree/main/packages/encoder), [JSX write-back](https://github.com/ngominhtrungcmag/editor/blob/main/apps/desktop/src/edit.ts), [BYOK docs](https://github.com/ngominhtrungcmag/editor/tree/main/docs/byok).
- Ứng viên cần spike/version/license review trước khi chọn: [wasm-bindgen](https://wasm-bindgen.github.io/wasm-bindgen/), [wgpu](https://github.com/gfx-rs/wgpu), [Vello](https://github.com/linebender/vello), [rust-skia](https://github.com/rust-skia/rust-skia), [FFmpeg](https://ffmpeg.org/legal.html), [GStreamer Rust](https://gitlab.freedesktop.org/gstreamer/gstreamer-rs), [napi-rs](https://napi.rs/), [Oxc](https://oxc.rs/), [MCP Rust SDK](https://github.com/modelcontextprotocol/rust-sdk).

**Giới hạn của kế hoạch:** Các nguồn Microsoft và cấu trúc/một số file baseline Orbital Studio đã được kiểm tra, không phải audit đầy đủ repository. Chưa có checkout build, CPU/GPU profile, benchmark, corpus WhyGrain thực tế hay platform/codec support matrix được chạy trong phiên lập plan. Tên Orbital Oxide, kiến trúc bridge, milestone, flag, fixture, ADR và performance thresholds là quyết định đề xuất để maintainer xác nhận hoặc điều chỉnh dựa trên M0. Không có thay đổi, commit hay push vào repo trong quá trình xuất file này.

**Next action:** Xem [STATUS.md](STATUS.md) và triển khai riêng M1.5. Mục 14 là prompt gốc cho M0–M1, chỉ dùng khi cần tái lập hai milestone đó.
