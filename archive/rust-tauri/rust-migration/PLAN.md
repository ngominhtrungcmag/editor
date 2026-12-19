# Orbital Studio — Full Rust + Tauri 2 Migration Plan

> **Preserve the experience. Replace the bottlenecks.**
>
> Mục tiêu là hoàn tất chuyển đổi toàn bộ desktop runtime sang Rust + Tauri 2 trong một đợt cutover có kiểm soát.

| Thông tin | Giá trị |
| --- | --- |
| Repository | [ngominhtrungcmag/editor](https://github.com/ngominhtrungcmag/editor) |
| Sản phẩm | Orbital Studio — fork độc lập của Diffusion Studio |
| Upstream | [diffusionstudio/editor](https://github.com/diffusionstudio/editor) |
| Baseline đã đọc | [`f510beb2a7e5583a877174baa67dc6522501d54f`](https://github.com/ngominhtrungcmag/editor/commit/f510beb2a7e5583a877174baa67dc6522501d54f), branch `main` |
| HEAD dùng để rà soát plan | `906a71f9011b495fe1c1122442c7cc6c5c06e494` (`feat/rust-foundation`, 2026-12-18); worker phải dùng HEAD thực tế của checkout và ghi SHA mới trong evidence |
| Phiên bản baseline | `0.216.1-beta.1` |
| Ngày lập kế hoạch | 2026-12-12 |
| Ngày cập nhật chiến lược | 2026-12-18 |
| Trạng thái | Mục tiêu là chuyển đổi toàn bộ desktop runtime sang **Rust + Tauri 2** trong một đợt cutover. Tauri 2 (`apps/desktop-tauri2`) dùng Wry/WKWebView, Rust core và Bun sidecar qua RPC cho Agent SDK / BYOK / MCP. Electron chỉ tồn tại như bản khôi phục trước cutover và sẽ được gỡ khỏi đường phát hành sau khi nghiệm thu tổng thể. |
| License baseline | MPL-2.0; kiểm tra riêng license thư viện, codec và thương hiệu |
| Tên chương trình nội bộ đề xuất | Orbital Oxide (không đổi tên sản phẩm) |

[STATUS.md](STATUS.md) ghi kết quả và gate đã chạy. Các checklist dưới đây mô tả phạm vi từng milestone. Thiết kế M5 và các mục tiêu hiệu năng vẫn là giả thuyết cần xác minh.

## Báo cáo hiện trạng và mục tiêu full cutover (2026-12-18)

Phần này là snapshot hiện trạng. Các tỷ lệ chỉ dùng để đo phần việc còn thiếu trước một lần cutover duy nhất, không phải các mốc phát hành từng phần.

**Quyết định triển khai:** không promote từng module độc lập và không phát hành trạng thái lai. Tất cả hạng mục desktop, media, renderer, export, auth, MCP, updater và packaging phải đạt checklist tổng thể trước khi đổi mặc định sang Tauri 2.

| Hạng mục | Mức độ | Trạng thái | Việc còn lại |
| --- | ---: | --- | --- |
| Desktop host, window, tray, fullscreen | 90% | PASS local | Kiểm tra Intel và macOS 14 |
| IPC, DAPI, sidecar, project filesystem | 85% | PASS local | Hoàn tất production parity và rollback |
| Vault, BYOK, MCP, CLI, agent | 75–80% | Tích hợp | OAuth production, workflow audit, CLI cutover |
| Native compiler, editor, math | 75–100% | PASS parity | Mở rộng consumer sau gate M8 |
| Updater và packaging | 65–70% | Fixture/local PASS | Developer ID, notarization, stapling, Gatekeeper |
| Media, audio, video export | 40% | HOLD | Codec, timing, RSS, native exporter parity |
| Renderer/GPU | 35% | Pilot only | Mở rộng capability, fallback và device-loss coverage |
| Production rollout | 50% | HOLD | Clean-machine rehearsal và rollback rehearsal |

```text
Tauri host             ████████████████████ 90%
IPC / project          ██████████████████░░ 85%
Vault / MCP / agent    ███████████████░░░░░ 75%
Compiler / math        █████████████████░░░ 85%
Packaging / updater    █████████████░░░░░░░ 68%
Media / export         ████████░░░░░░░░░░░░ 40%
Renderer / GPU         ███████░░░░░░░░░░░░░ 35%
Production rollout     ██████████░░░░░░░░░░ 50%
```

### Phạm vi đã hoàn thành

- Rust/Tauri 2 host dùng WKWebView, có lifecycle, tray, fullscreen, callback scheme và instance isolation.
- Rust bridge xử lý IPC, DAPI routing, cancellation, streaming, giới hạn payload và close lifecycle.
- Filesystem, project snapshot, Recent, import/export staging và atomic write đã có implementation Rust.
- Vault macOS Keychain, private BYOK socket, recovery và credential re-entry đã được tích hợp.
- Native JSX compiler/editor và orbital-math có contract test. Math differential đạt 1.011/1.011 mẫu native và WASM.
- Updater fixture, packaged smoke, create/edit/reopen/audio import/export/clean shutdown đã PASS trên macOS arm64 local.

### Phạm vi vẫn giữ TypeScript hoặc đang HOLD

- SolidJS UI, timeline, motion, transform systems, media runtime và Canvas renderer vẫn là production path.
- Rust media worker, codec probe, PCM streaming, SceneIR/WebGPU và native export mới ở pilot hoặc fixture.
- Real WKWebView export, codec/timing/RSS parity, Intel, macOS 14, Developer ID, notarization, Gatekeeper và OAuth production chưa được nghiệm thu.
- Electron vẫn còn trong một số workflow/release target. Chưa thực hiện retirement hoặc cutover production.

### Backlog cho một lần full cutover

| Ưu tiên | Công việc | Điều kiện hoàn tất |
| ---: | --- | --- |
| P0 | Hoàn tất Rust media, renderer và export | Codec, timing, RSS, golden parity, device loss và rollback PASS trên toàn bộ workload |
| P0 | Hoàn tất desktop integration | Auth, OAuth/PKCE, BYOK, MCP, CLI, agent, updater và project lifecycle PASS cùng một bundle |
| P0 | Hoàn tất distribution gate | Intel/macOS 14, Developer ID, notarization, stapling, clean Gatekeeper PASS |
| P0 | Chạy full cutover rehearsal | Backup, manifest, profile migration, Recent, project, agent registration và rollback PASS |
| P1 | Gỡ Electron khỏi đường phát hành | CI, release workflow, installer và default launch không còn Electron target |
| P1 | Nghiệm thu tổng thể | Full test matrix, packaged smoke, production GUI, performance, security và recovery PASS |

Snapshot chi tiết và evidence vẫn được ghi tại [STATUS.md](STATUS.md), [MODULE-MAP.md](MODULE-MAP.md) và [orbital-transition.md](../orbital-transition.md).

### Thứ tự kiểm chứng cục bộ

Đối chứng dùng TypeScript, Canvas và Mediabunny với math OFF. Dùng profile Electron riêng, fixture nội bộ và từng thay đổi độc lập. Khi sai kết quả, crash, thiếu dữ liệu hoặc vượt ngân sách, giữ đối chứng. Việc phát hành, đóng gói và đổi mặc định cần gate riêng.

| Mốc | Bằng chứng hiện có | Quyết định |
| --- | --- | --- |
| M1 | M1 qua kiểm tra artifact và batch synthetic. Compose adapter chậm hơn TS và một lượt startup vượt 5%. | Chỉ kiểm artifact và opt-in synthetic. Giữ math OFF. |
| M1.5 | Gate replay edit/reload đạt với blob document.ts `0287cdb`. Median mount 1.000 rect giảm từ 10.037,80 xuống 65,40 ms. | Giữ tối ưu TypeScript. Chỉ áp dụng kết quả cho replay chỉnh sửa. |
| M2 | Parity đạt, 58/58 mẫu retained heap vượt trần 512 KiB. | HOLD. Giữ TypeScript. |
| M3 | FFprobe parity đạt trên 17/17 fixture smoke và 13/13 fixture đo thời gian, nhưng chậm hơn Mediabunny trên cả 13 ca. PCM16LE 15 phút khớp harness và nhanh hơn, ca ngắn chậm hơn. | HOLD. Giữ probe Mediabunny. Thử waveform desktop ngầm, trả kết quả TypeScript và đo chi phí thực trước khi chốt ngưỡng độ dài. |
| M4 | 16/16 capture khớp từng byte trong tập con WebGPU, 18/22 workload fallback Canvas. Preview và tail latency chưa đạt gate. | HOLD. Giữ Canvas và dùng lại golden, kiểm fallback và device loss. |

[Trạng thái gate](STATUS.md#december-13-local-gate-follow-up-status) · [Số đo M1.5](BENCHMARKS.md#m1505-release-gate)

### Định hướng ưu tiên mới (cập nhật 2026-12-14)

Thay thước đo tiến độ theo tỷ lệ `%` dòng code Rust bằng **3 KPI sản phẩm cốt lõi** mà người dùng trực tiếp cảm nhận:
1. **RAM nền & RAM làm việc lâu:** Không phình bộ nhớ sau nhiều lần reload/chuyển scene; giữ mức tiêu thụ nền tối thiểu.
2. **Độ mượt vòng lặp edit–reload–kéo timeline:** Phản hồi nhanh khi sửa TSX, kéo-thả canvas và thao tác timeline.
3. **Tốc độ & peak RAM khi export 1080p/4K:** Tách khỏi giới hạn của Chromium và trả RAM về hệ điều hành ngay sau khi xuất xong.

**Phương án thực thi:** các milestone bên dưới chỉ là workstream nội bộ để chia trách nhiệm và kiểm tra. Không phát hành từng phần. Tất cả workstream phải hoàn thành rồi mới thực hiện một lần full cutover sang Rust + Tauri 2, bao gồm runtime, media, renderer, export, auth, MCP, updater và packaging. Electron chỉ được giữ trong bản rollback cho đến khi nghiệm thu tổng thể.

> **Vận hành tự chủ cho worker:** Tuân thủ quy trình vòng lặp, luật 2 vòng thử, checklist kiểm chứng và điều kiện dừng cứng tại [AUTONOMOUS-RUNBOOK.md](AUTONOMOUS-RUNBOOK.md).

## 0. Hướng dẫn thực thi cho worker

Phần này biến roadmap thành các gói việc có thể nhận độc lập. Worker không tự suy ra phạm vi từ phần trăm tiến độ hoặc từ tên milestone. **`STATUS.md` và evidence là nguồn sự thật về trạng thái; PLAN.md là nguồn yêu cầu; code tại HEAD là nguồn sự thật về đường dẫn và API.** Nếu ba nguồn lệch nhau, dừng ở bước intake, ghi rõ lệch nhau ở `STATUS.md` và không tự chọn kết quả có lợi hơn.

### 0.1 Quy tắc nhận việc bắt buộc

Trước khi sửa file, worker phải chạy và lưu kết quả của các lệnh sau trong log bàn giao:

```bash
git status --short
git rev-parse HEAD
git branch --show-current
git diff --name-only
find .. -name AGENTS.md -print
```

- Không `reset`, `clean`, `stash`, checkout đè file hoặc xóa artifact nếu chưa xác định đó là output do chính worker tạo.
- Đọc `AGENTS.md`, `README.md`, manifest của package bị chạm, mục tương ứng trong `STATUS.md`, `COMPATIBILITY.md`, `ROLLBACK.md` và evidence được liên kết trước khi lập patch.
- Kiểm tra target của mỗi link evidence bằng `test -e <path>`. Evidence đã bị prune hoặc chỉ còn trong Git history là bằng chứng lịch sử, không phải artifact có thể chạy lại. Khi file không còn ở HEAD, dùng SHA/archive được ghi trong `STATUS.md` để dựng lại disposable input và ghi `historical-only` trong evidence mới.
- Một worker chỉ sở hữu các file đã nêu trong task packet. Muốn chạm file ngoài phạm vi phải ghi lý do, cập nhật packet và kiểm tra caller/test/config/export liên quan.
- Không tạo crate, setting, endpoint, schema, dependency hoặc migration chỉ để “chuẩn bị cho sau này”. Crate đã có ở HEAD phải được kiểm tra trước khi tạo mới.
- Không gọi provider trả phí, không dùng credential thật và không đưa source, asset path, prompt, token hoặc API key vào raw benchmark/log.
- Mỗi thay đổi phải chạy theo thứ tự `test trước → patch nhỏ nhất → test lại → parity → benchmark → rollback`. Nếu không thể chạy một bước, ghi `NOT_RUN` cùng lý do, không ghi `PASS`.
- Chỉ một thay đổi production trong mỗi vòng đo. Fixture, seed, build mode, flags và thứ tự chạy phải giữ nguyên giữa baseline và candidate.

### 0.2 Quy trình bàn giao một gói việc

Mỗi task phải có một file evidence riêng hoặc một mục có định danh trong file evidence hiện có. Tên đề xuất là `docs/rust-migration/evidence/<task-id>/README.md`. README của task ghi tối thiểu:

```markdown
# <TASK-ID>
baseline_sha: <sha>
candidate_sha: <sha hoặc NONE>
branch: <branch>
platform: <os/arch/cpu/gpu/ram>
scope: <files và contract>
commands: <lệnh có thể chạy lại>
tests: PASS | FAIL | NOT_RUN
parity: PASS | FAIL | NOT_RUN
benchmark: <raw result hoặc NONE>
rollback: PASS | FAIL | NOT_RUN
decision: PROMOTE | HOLD | NO-GO
blockers: <một dòng hoặc NONE>
next_action: <một hành động cụ thể>
```

Bàn giao cuối task phải trả lời đủ sáu câu hỏi sau:

1. Đã sửa file nào và vì sao file đó thuộc contract của task?
2. Đã kiểm tra những caller, test, fixture, config, export và package nào?
3. Kết quả baseline và candidate khác nhau ở đâu, với số đo raw nào?
4. Những trường hợp chưa hỗ trợ hoặc chưa chạy là gì?
5. Có thể quay về đường TypeScript/browser/Electron hiện tại bằng lệnh hoặc flag nào?
6. Task tiếp theo được mở khóa bởi bằng chứng nào, hoặc vì sao phải giữ `HOLD`?

Định dạng trả lời ngắn của worker:

```text
Status: PASS | FAIL | HOLD | NO-GO
Files changed: <paths>
Tests: <commands and result>
Build: <commands and result>
Issues: <blockers, NOT_RUN, unsupported platforms>
Important decisions: <fallback, gate, next action>
```

### 0.3 Đồ thị phụ thuộc và trạng thái hiện tại

```text
M0 baseline/corpus
  └─> M1 math/WASM contract (đã PASS infrastructure, không tự promote)
       └─> M1.5 TypeScript edit loop (đã PASS trên fixture local)
            └─> M2 retention/cache (HOLD, cần thí nghiệm mới)
M0 ──> M3 worker protocol ──> M3 media/audio (HOLD)
M5.00 Tauri/WKWebView baseline ──> M5.04a native export ──> M5.07a headless CLI
M3 stable + M5 stable + distribution ──> M8 full cutover
M8 full cutover ──> M9 post-migration
M4 renderer ──> FROZEN/HOLD, không nhận work mới nếu không có ADR mở lại
```

Trạng thái có nghĩa như sau:

| Trạng thái | Worker được làm gì | Điều kiện chuyển trạng thái |
| --- | --- | --- |
| `NOT_STARTED` | Chỉ làm intake và chuẩn bị fixture | Có scope và owner cụ thể |
| `IN_PROGRESS` | Sửa trong scope, chạy test và ghi log | Có candidate SHA và evidence |
| `PASS` | Chỉ dùng làm prerequisite, không tự mở rộng scope | Implementation + evidence tái lập được |
| `HOLD` | Chỉ làm unblock task được nêu trong `next_action` | Blocker được chứng minh đã hết |
| `FAIL` | Giữ oracle và tái hiện lỗi | Có quyết định sửa, rollback hoặc NO-GO |
| `NO-GO` | Không tiếp tục port cùng contract | ADR mới hoặc thay đổi yêu cầu |

`PASS` của một pilot không đồng nghĩa với được bật mặc định. `HOLD` không được “chữa” bằng cách nới ngưỡng, bỏ fixture, đổi oracle hoặc coi `NOT_RUN` là pass.

### 0.4 Bảng gói việc để giao cho worker

Các đường dẫn dưới đây là phạm vi mặc định. Worker vẫn phải xác nhận chúng tồn tại ở HEAD trước khi sửa. Các gói cùng hàng không được chỉnh chung một file production trong cùng vòng nếu chưa có owner chung.

| Gói | Trạng thái theo snapshot 2026-12-18 | Phạm vi file chính | Phụ thuộc | Lệnh kiểm tra tối thiểu | Đầu ra và điều kiện dừng |
| --- | --- | --- | --- | --- | --- |
| `W0-baseline` | Có thể chạy khi HEAD thay đổi | `scripts/benchmarks/`, `tests/performance/`, `docs/rust-migration/{STATUS,BENCHMARKS}.md` | Không | `npm run check`, `npm run lint`, `npm test`, `npm run build:web_v1`, `npm run build` | Corpus manifest, raw baseline, top-3 hotspot. Dừng nếu fixture không tái lập hoặc có lỗi baseline chưa tách được. |
| `W1-math-contract` | PASS infrastructure, giữ experimental | `packages/runtime/src/math/`, `rust/crates/orbital-math/`, `rust/crates/orbital-wasm/`, `packages/rust-bridge/`, `scripts/rust/`, `tests/parity/` | `W0` hoặc baseline đã có | `(cd rust && cargo fmt --all -- --check && cargo clippy --workspace --all-targets --all-features --locked -- -D warnings && cargo test --workspace --locked)`, `npm run rust:test:parity` | Differential fixtures, ABI/build hash, fallback evidence. Dừng, không integrate call site, nếu full adapter chậm hoặc parity lệch. |
| `W2-edit-loop` | PASS local, chỉ sửa regression | `packages/reconciler/`, `scripts/benchmarks/mount-*`, `tests/performance/mount-parity.tsx` | `W0` | `node_modules/.bin/vitest run --no-cache packages/reconciler/src/document.test.ts`, `npm run check`, `npm test` | Exact scene/source/PNG parity và release-gate raw. Dừng nếu lỗi liên quan scene disposal, source write-back hoặc p95. |
| `W3-retention` | HOLD | Koota patch/dependency, `scripts/benchmarks/m2-retain-*`, evidence M2.05 nếu còn ở HEAD | Snapshot M2.05 và disposable dependency install | Lệnh reproduction từ evidence hoặc archive SHA, `npm test` | Xác định owner của retainers bằng heap/profile. Nếu evidence đã prune thì dựng lại trước khi sửa. Không sửa dependency hoặc nới trần nếu chưa có before/after và rollback. |
| `W4-cache-budget` | HOLD | renderer cache modules và `scripts/benchmarks/m2-*` | `W3` không bắt buộc, renderer baseline phải chạy được | Lệnh evidence M2.06 hoặc harness mới có provenance, Electron baseline/candidate | Exact RGBA parity, áp lực bộ nhớ, RSS process-tree và rollback. Dừng nếu candidate tăng RSS hoặc baseline không ổn định. |
| `W5-worker-protocol` | Pilot/HOLD | `rust/crates/orbital-worker/`, `scripts/rust/m3/`, native worker tests | `W0`, contract M3.01 | `cargo test --workspace --locked`, fake-worker/protocol tests | Handshake, framing, deadline, cancellation, stale revision, crash recovery. Dừng nếu stdout lẫn log hoặc worker không bị reap. |
| `W6-media-audio` | HOLD | `packages/runtime/src/media/`, `apps/web/src/engine/silence/`, `scripts/rust/m3/`, DAPI handlers | `W5` | M3 test/bench commands trong evidence, `npm test` | Codec/PCM/waveform parity, bounded RSS, path policy và license matrix. Dừng nếu short-path hoặc long-form regression. |
| `W7-tauri-baseline` | BLOCKED/HOLD | `apps/desktop-tauri2/`, `scripts/tauri2/`, `scripts/benchmarks/oxide-local.mjs`, M5 evidence | Clean isolated GUI account, stock bundle | `npm run check`, `npm test`, `npm run make:tauri2`, packaged smoke | Real WKWebView export baseline, decoded oracle, process-tree RSS. Synthetic self-test không mở khóa M5.04a. |
| `W8-native-export` | Chưa được mở | `rust/crates/orbital-render/`, worker/export adapter, `packages/encoder/`, M5 evidence | `W7` PASS, SceneIR v1 và one-overlay contract | M5.00 baseline + native pilot commands, exact decode checks | Chỉ hỗ trợ capability đã khai báo, atomic output, A/V drift ≤ 1 frame và bounded RSS. Dừng sau hai vòng thất bại. |
| `W9-headless-cli` | Chưa được mở | `apps/cli/`, `packages/dapi/`, DAPI handlers, worker adapter | `W8` PASS | CLI/DAPI schema, exit-code, concurrency and cancellation tests | Multi-project isolation, JSON/NDJSON progress, no UI, no shared temp/port. Scene ngoài IR phải báo unsupported/fallback. |
| `W10-agent-loop` | HOLD | `apps/desktop/src/source.ts`, `projects.ts`, agent host, benchmark M6 | M0 replay và Electron smoke | deterministic replay trước live-agent smoke, workspace checks | Chỉ giữ thay đổi nếu end-to-end đạt gate. Không dùng thời gian LLM để chứng minh Rust gain. |
| `W11-full-cutover` | BLOCKED | `apps/desktop-tauri2/`, workflows, release/package manifests, auth/vault/sidecar | M3 + M5 stable, distribution gates | full matrix trong M8 và clean-machine rehearsal | Chỉ đổi default sau rollback rehearsal, OAuth/signing/notarization/Gatekeeper và Electron retirement scan. |

### 0.5 Mẫu task packet tối thiểu

Người giao việc nên copy mẫu này thay vì giao “làm M3” hoặc “tối ưu Rust”:

```markdown
## Task <W*-...>
Owner:
Allowed files:
Read-only references:
Prerequisites:
Baseline command:
Single hypothesis:
Acceptance checks:
Evidence path:
Rollback command/path:
Hard stop:
Next action:
```

Ví dụ một task đúng phạm vi là “đo peak RSS của M3.04 trên PCM16LE 60 giây và 15 phút, không đổi production path”. Ví dụ không đủ phạm vi là “làm audio Rust nhanh hơn”.

## 1. Mục tiêu và nguyên tắc

### 1.1 Mục tiêu sản phẩm

- Giữ nguyên trải nghiệm code-first: agent sửa JSX/TSX, editor phản ánh thay đổi; người dùng chỉnh canvas/timeline và thay đổi được ghi ngược vào source.
- Giữ UI SolidJS, Electron, project format, khả năng mở nhiều scene, CLI `diffusion` / `dapi`, DAPI và MCP hiện hành trong các milestone đầu.
- Đưa Rust vào các đường xử lý có chi phí CPU, bộ nhớ, độ trễ hoặc độ ổn định đáng kể; dùng WASM cho tính toán dùng chung web/desktop và Rust native cho tác vụ phù hợp với hệ điều hành.
- Nâng hiệu quả sản xuất WhyGrain: đo cả vòng lặp agent sửa source → compile/reload → capture → review → chỉnh tiếp → export. Không tối ưu thời gian render cuối cùng bằng cách làm chậm các bước trước đó.
- Tối ưu **RAM tối thiểu và hiệu năng thực tế**: xử lý dứt điểm rò rỉ bộ nhớ, áp đặt trần bộ nhớ (cache budget) cho media/frame trong renderer, đẩy tác vụ nặng/dài sang Rust native và hướng tới hạ RAM nền ở giai đoạn sau.
- Hỗ trợ **chế độ Headless CLI** (không cần mở cửa sổ UI desktop) để chạy độc lập hoặc song song nhiều project (probe, capture, render/export hàng loạt cho agent, script và CI) với bộ nhớ tối thiểu và cô lập tài nguyên giữa các project.
- Tiếp tục nhận thay đổi upstream; migration không làm gián đoạn BYOK, Cloud/local mode hay tính năng mới.

### 1.2 Non-goals

- Không rewrite toàn bộ sang Rust; không đặt mục tiêu phần trăm dòng Rust.
- Không rewrite UI SolidJS sang framework Rust (GPUI, Iced, egui) hoặc thay Koota ECS bằng Bevy trong lộ trình hiện hành để giữ 100% UI/UX, JSX/TSX và khả năng sync upstream; giữ UI web trong **Tauri 2 + WKWebView** (`apps/desktop-tauri2`) và chỉ mượn mô hình **Bun/Node sidecar qua RPC** (tương tự cách `rscode` tách Extension Host) cho Agent SDK / BYOK / MCP ở M8.
- Không ép các project JSX/TSX hiện có chuyển sang JSON hay Rust. Scene graph/IR mới chỉ là biểu diễn nội bộ có version.
- Không chuyển adapter AI, agent SDK hoặc secure credential vault sang Rust chỉ để đồng nhất ngôn ngữ.
- Không thay đổi billing, provider routing, cơ chế opt-in hoặc transport bảo mật BYOK; không tự gọi API tính phí.
- Không tuyên bố giảm RAM/tăng tốc trước khi có benchmark end-to-end. Việc giữ Electron không tự loại bỏ chi phí Chromium.

### 1.3 Lộ trình thử nghiệm hiệu năng EP02

Các vòng EP02 chạy song song với lộ trình milestone. Thứ tự dưới đây là dự kiến và sẽ được cập nhật theo chi phí đã đo, mức độ lặp lại và phạm vi ảnh hưởng.

| Vòng | Ưu tiên | Phạm vi |
| --- | --- | --- |
| R4 | P0 | Profile bộ nhớ theo tiến trình và vòng đời tài nguyên trên đối chứng TypeScript. |
| R5 | P0 | Xác định đối tượng còn bị giữ và sửa đường giải phóng tài nguyên. |
| R6 | P0 | Đo và tối ưu decode, streaming, giới hạn bộ đệm và số lần sao chép. |
| R7 | P1 | Đo độ mượt playback, độ trễ seek và chuyển scene. |
| R8 | P1 | Đánh giá Rust cho các tác vụ media còn nghẽn sau tối ưu TypeScript, tính cả IPC và sao chép. |
| R9 | P1 | Đánh giá native export offline sau khi có đối chứng export hợp lệ. |
| R10 | P2 | Đánh giá GPU renderer khi số đo xác nhận render là điểm nghẽn. |

Ưu tiên bỏ công việc thừa, giải phóng tài nguyên đúng vòng đời, giảm sao chép, đặt trần bộ đệm và xử lý theo luồng trong TypeScript trước khi thử Rust. R4 chỉ thu đối chứng để xếp thứ tự R5/R6.

Mục tiêu cho ứng viên sau R4 gồm giảm ít nhất 20% peak RSS toàn cây tiến trình và 10% median end-to-end trên workload mục tiêu, p95 tăng tối đa 5%, bộ nhớ giữ lại sau giải phóng không tăng tuyến tính theo số vòng, playback ổn định 30 fps, parity và tương thích. Áp dụng gate milestone chặt hơn khi có và giữ đường rollback hiện có. [Giao thức đo](BENCHMARKS.md#ep02-round-4-protocol) · [Rollback](ROLLBACK.md).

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
| ADR-001 | Rust + Tauri 2 là đích duy nhất cho desktop, giữ SolidJS | Giữ Electron làm phương án dự phòng đến khi đạt Gate M8 |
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

Ở baseline ban đầu chỉ dự kiến tạo `orbital-math`, `orbital-wasm` và `rust-bridge` ở M1. HEAD hiện tại đã có thêm `orbital-worker` và `orbital-render` do các pilot trước đó. Worker phải đọc `rust/Cargo.toml`, `git ls-files rust packages/rust-bridge` và STATUS trước khi tạo crate; không xóa hoặc tạo bản sao crate hiện có. Những crate còn lại trong sơ đồ chỉ là dự kiến cho đến khi một task packet mở chúng. Không thêm dependency lớn (Bevy, wgpu, Skia, FFmpeg) vào M1 hoặc vào pilot chưa có spike, license review và gate riêng.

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

- Trong M3–M7, Electron main spawn worker bằng executable path xác định lúc đóng gói. Sau khi M8 đạt, Tauri Rust Host là process cha và giữ nguyên wire contract. Không thông qua shell, không nhận arbitrary command string từ UI/agent.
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

Lộ trình thực thi hiện hành ưu tiên theo 3 giai đoạn: **Giai đoạn 1** (dừng mở rộng WASM M1/M2 và đóng băng M4; dứt điểm M2.05 RAM + cache budget + bật M3 streaming file dài) → **Giai đoạn 2** (M5.00 + M5.04a Native Export kiểu `fframes`) → **Giai đoạn 3** (M6 + M8 hoàn thiện Tauri 2 + WKWebView + Rust Core + Lazy JS Sidecar Bun/Node qua RPC). Các mốc là cổng chất lượng, không phải cam kết thời gian.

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

> **Trạng thái cập nhật (2026-12-14):** Hướng port M2 sang Rust WASM đã **dừng/NO-GO** do chi phí copy qua biên WASM và chưa chứng minh được lợi ích end-to-end. Trọng tâm thực tế của M2 là dứt điểm **M2.05 memory retention** (Koota `SparseSet`/retainers), merge tối ưu timeline TypeScript (`712 → 230 ms`), và bổ sung **LRU memory budget** cho frame/texture cache trong renderer.

**Điểm bắt đầu:** `systems/transform.ts`, `systems/motion.ts`, `engine/timeline/layout.ts`, `snapping.ts`, `engine/overlap.ts`, `engine/silence/detect.ts`. Chọn từng module theo M0, không bắt buộc port tất cả.

- [ ] M2.01: Tách input/output thuần dữ liệu từ ECS cho hierarchy transform; giữ entity IDs, parent order, visibility, clip và hit test semantics.
- [ ] M2.02: Port row layout, overlap, snapping hoặc timeline query có hotspot; test tie-break, nested groups, row heights, collapsed nodes, trim, split, keyframe rows, boundary frame.
- [ ] M2.03: Port nhóm animation interpolation/easing có contract rõ; giữ Anime.js và custom shader/JS behavior ngoài phạm vi. Test keyframe exact endpoints, repeat, reverse, fractional timing, duration 0.
- [ ] M2.04: Port silence envelope và waveform aggregation theo block nếu có lợi; giữ Mediabunny decode ban đầu. Test mono/stereo, sample rate, chunk boundary, no-audio, short/long silence và timestamps.
- [ ] M2.05: Tạo differential/property tests, batch benchmark, integration tests kéo/thả/seek/edit/undo; tách flag từng module.

**Gate:** parity và hiệu năng theo từng module; không thay ECS/source format; không ghi thay đổi sai vào TSX khi transform/timeline Rust active. Module no-go giữ TS.

### M3 — Native media utilities và worker

**Thứ tự cục bộ:** giữ probe Mediabunny, đo waveform và khoảng lặng PCM16LE trên fixture ngắn và 15 phút. Chỉ mở rộng thumbnail, filmstrip và CLI sau khi waveform desktop đạt gate riêng.

- [x] M3.01: Xây `orbital-worker` với handshake, capability, framed IPC, bounded queue, cancellation, crash/restart policy; test fake worker. [Kiểm chứng contract cục bộ](evidence/w5-w6-20261219/README.md).
- [ ] M3.02: So sánh FFmpeg sidecar, GStreamer và thư viện Rust phù hợp bằng spike có license/codec matrix. Chọn một backend theo workload, packaging và khả năng support; không mặc định cài cả hai.
- [ ] M3.03: Native probe/capture thumbnail theo contract hiện có; so sánh duration, rotation, SAR, color space, pixel format, keyframe/seek, VFR, media hỏng, file thiếu audio/video.
- [ ] M3.04: Audio peak/silence processing cho file dài; bounded memory, không decode toàn bộ RAM, cache versioning, test cancellation và cache invalidation.
- [ ] M3.05: Port asset hash/index chỉ nếu giữ chính xác digest, ID, cache key, manifest và dedup semantics. Nếu đổi hash, cần migration riêng tương thích ngược; không thuộc M3 mặc định.
- [ ] M3.06: DAPI `probe`, `grab`, `filmstrip`, `waveform` gọi adapter nội bộ; CLI `diffusion`/`dapi` hiện tại tiếp tục hoạt động. Đối chiếu JSON schema, stderr/exit code, timestamp và path policy.
- [ ] M3.07: Package executable theo OS/arch, verify checksum và provenance, code signing/notarization khi phát hành; không load binary từ thư mục project không tin cậy. Web standalone giữ browser implementation.

**Gate:** kết quả media đúng contract, hủy không rò tài nguyên, lỗi worker không crash editor, package smoke test và license review pass; ít nhất một tác vụ end-to-end có cải thiện đo được trước khi bật backend mặc định.

### M4 — Experimental Rust/WASM GPU renderer

> **Trạng thái cập nhật (2026-12-14): Tạm đóng băng (FROZEN / HOLD).** Pilot hiện mới phủ 4/22 workload và không thắng Canvas 2D ở scene nhỏ. Tạm dừng đầu tư tự xây lại 2D/text/compositing bằng WebGPU/WASM để dồn nguồn lực cho **M5 Native Export**; chỉ mở lại nếu có nhu cầu preview đặc thù sau khi M5 đạt gate.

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

- [ ] M5.00: Đo Canvas/Mediabunny từ mở bản sao project, compile/mount mới, asset/decode, update, render, copy, encode/mux đến đóng file. Ghi các span chồng lấp và thời gian chờ. `videoSource.add` chỉ đo thời gian chờ lần thêm frame. Đo vector 1080p, footage 4K, footage + overlay + AAC, subtitle tiếng Việt, nhiều layer, WhyGrain và ca HTML dùng để kiểm fallback.
- Smoke cục bộ bằng `node scripts/benchmarks/oxide-local.mjs` dùng compiler và `createEncoder` production trên fixture TSX 16 rect, MP4 AVC 15 frame ở 30 fps với đích ghi file trong profile tạm. Kiểm metadata, timestamp và decode frame đầu/cuối khi Electron chạy được. Đây là phép thử ở biên encoder với capture world dành cho fixture.

- [ ] M5.01: Xác định đường thực thi headless hiện tại, phân biệt headless browser-grade context với native không Chromium. Giữ browser-grade fallback.
- [ ] M5.02: Thiết kế snapshot job immutable: revision, phiên bản IR, hash asset, range, FPS hữu tỉ, timestamp nguồn, crop, transform, thứ tự, opacity, màu/alpha, font/audio và seed. TS resolve tuần tự. SceneIR v1 chỉ mô tả frame đã resolve, còn thiếu asset, clip và text.
- [ ] M5.03: Tiếp tục compiler Solid/JSX hiện hành ở Node/host khi cần; native worker tiêu thụ IR và media. Với composition tùy ý, custom shader hoặc animation dựa trên JS, dùng fallback nếu IR không biểu đạt được. Không chạy JS không tin cậy trong process có secret.
- [ ] M5.04: Chọn một job MP4 H.264/AAC với một overlay. Kiểm capability toàn job trước khi ghi và chỉ song song hóa các frame độc lập.
- [ ] M5.04a: [Spike có điều kiện](m5-fframes-skia-proposal.md). Đo công đoạn chi phối rồi thử decoder native, tiny-skia CPU trước Skia GPU, hoặc VideoToolbox tính cả copy/chuyển màu, tùy hotspot. Dừng nếu bỏ toàn bộ chi phí có thể tiết kiệm vẫn hụt mục tiêu. FFrames là tài liệu tham khảo.
- [ ] M5.05: Audio mixing, resampling, playback speed, sample-accurate timestamps và A/V sync. Rational FPS 23.976/29.97/30/60 và VFR input; không tích lũy rounding error.
- [ ] M5.06: Streaming frame pipeline, bounded buffers, backpressure, cancellation, progress, temp output, atomic finalize, disk-full/error handling. Không lưu toàn bộ frame video dài trong RAM.
- [ ] M5.07: Headless CLI/agent integration qua DAPI, test `capture`/export không mở cửa sổ với scene đã support. Kiểm UI và DAPI trước CLI/MCP. Kiểm crash giữa job, disk full, thiết bị mất, project/revision đổi, asset thay đổi và file đích đã tồn tại. Chỉ retry từ đầu với snapshot còn hợp lệ. Hủy hoặc revision cũ thì loại kết quả và dọn file tạm.
- [ ] M5.07a: **Chế độ Headless CLI đa project (không mở UI):** Cho phép gọi trực tiếp qua CLI (`diffusion`/`dapi`) chỉ dùng compiler (Node/Bun) + `orbital-worker` Rust native mà không khởi động cửa sổ desktop cho các scene nằm trong tập con `SceneIR` hỗ trợ. Cô lập hoàn toàn temp, cache, lock và output theo từng `projectId`/`jobId` (không tranh chấp port DAPI hay profile dùng chung) để chạy nhiều project đồng thời hoặc theo lô (`--concurrency` giới hạn theo CPU/GPU/RAM). Trả progress/kết quả JSON/NDJSON và exit code chuẩn cho agent/CI; scene không hỗ trợ (Three.js, HTML-in-canvas) báo rõ capability hoặc chuyển có kiểm soát sang browser-grade headless fallback.
- [ ] M5.08: Benchmark render 1080p/4K, visual quality tại codec/bitrate tương đương, A/V drift, RAM/VRAM và throughput 1/2 workers. Chọn concurrency theo CPU/GPU/RAM, không chạy vô hạn.

**Gate:** 100% parity bắt buộc về workarea, frame count, timestamp, codec theo extension, hành vi hủy và hợp đồng UI/DAPI/CLI/MCP. SSIM ≥0,99 khi áp dụng, kiểm thủ công chữ/alpha và A/V lệch ≤1 frame đến frame cuối. M5.04a đề xuất giảm ≥20% wall export, p95 và peak RSS toàn cây không tăng, bộ nhớ không tăng tuyến tính theo thời lượng. Giữ Canvas khi thiếu số đo hoặc không đạt. Xét preview sau export.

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

### M8 — Full cutover Tauri 2 + WKWebView + Rust Core & Lazy JS Sidecar (Agent / MCP / CLI / BYOK / OAuth)

- **Hiện trạng đã đạt (M8.00 — macOS arm64 MVP):**
  - Đã dựng `apps/desktop-tauri2`, `orbital-compile` và `orbital-edit` (`swc_core` chạy trong child process cách ly), `scoped_fs`, Guest Mode, ad-hoc signing và bộ test đơn vị/smoke `.app`.
  - Electron (`apps/desktop`) được giữ làm fallback (`npm run dev:desktop:electron`, `build:desktop:electron`, `make:electron`).
- **Kiến trúc 3 lớp (WKWebView Renderer ↔ Tauri 2 Rust Host ↔ Lazy JS Sidecar):**
  - **WKWebView Renderer (`apps/web`):** Giữ nguyên 100% UI SolidJS, Koota, Canvas/WebCodecs, kết nối qua `tauri-desktop.ts`.
  - **Tauri 2 Rust Host (`apps/desktop-tauri2`):** Sở hữu cửa sổ WKWebView và vòng đời app, `scoped_fs`, child compiler/editor (`orbital-compile`/`orbital-edit`), OS Keychain (`SecureStorage`), vòng đời lazy sidecar (chỉ spawn khi dùng Agent/BYOK/MCP; 0 MB RAM nền khi không dùng) và `DAPI_WIRE` broker.
  - **Lazy JS Sidecar (Bun `bun build --compile` ưu tiên sau spike; Node-compatible ESM fallback dùng chung giao thức RPC):** Tái sử dụng trực tiếp `packages/agent-chat/src/host/` (Claude Agent SDK, Codex, Pi, Antigravity), `apps/desktop/src/ai-providers/gateway.ts` và `apps/desktop/src/dapi/server.ts` (`ByokSocketServer` + MCP). Giao tiếp với Rust Host qua stdio JSON-RPC hoặc Unix socket riêng kèm session token (fail-closed); không truyền raw credential ra renderer hay agent ngoài.

> **Lưu ý trạng thái:** M8.00 là trạng thái implementation/MVP, không phải Gate M8. Theo `STATUS.md` ngày 2026-12-18, Track C0–C3 và M8.02 vẫn `HOLD`. Không bật OAuth, paid BYOK, signing/notarization hoặc đổi default launch chỉ vì bundle local build được. Worker M8 phải bắt đầu bằng việc đối chiếu ancestry, clean checkout, stock bundle và evidence hiện có.

- **Backlog triển khai M8:**
  - [x] M8.01: Hoàn tất 2 bản vá ổn định nền (chuyển project không cần restart + compile local `.json` import). [Kiểm chứng bundle arm64 cục bộ](evidence/m801/README.md).
  - [ ] M8.02: Benchmark đối chứng **Tauri 2 + WKWebView vs Electron** (cold start, idle RAM, peak RSS khi edit/reload, kích thước bundle) trên macOS arm64.
  - [x] M8.03: Spike runtime sidecar (Bun single binary vs Node ESM với `@anthropic-ai/claude-agent-sdk`, `ws`, Unix socket, spawn CLI con) và chốt protocol RPC (handshake, token, lazy spawn, timeout, crash/restart, clean shutdown). [Kiểm chứng hai runtime](evidence/m803/README.md).
  - [ ] M8.04: **Lát cắt 1 — Agent Chat Sidecar:** Nối `agent-chat:endpoint` trong `apps/desktop-tauri2/src/bridge.rs` sang sidecar chạy `packages/agent-chat/src/host/` (Claude Code, Codex, Pi, Antigravity), thay stub trong `services.rs`; kiểm chứng streaming, cancel và 0 MB sidecar RAM khi chưa mở chat.
  - [ ] M8.05: **Lát cắt 2 — MCP / DAPI & CLI Bridge:** Xây cầu RPC 2 chiều `dapi:call`/`dapi:reply` qua Rust Host xuống WKWebView renderer; nối `mcp:status`, `mcp:apply`, `cli:status/install/uninstall` và kiểm chứng CLI `orbital`.
  - [ ] M8.06: **Lát cắt 3 — BYOK & Credential Vault:** Implement `SecureStorage` bằng Rust OS Keychain (macOS Security framework) cấp riêng cho sidecar qua RPC nội bộ; nối `credentials:*`, `byok:*` và `ByokSocketServer`; giữ nguyên mọi ràng buộc mục 10 (fail-closed, không tự retry paid call, không fallback Cloud).
  - [ ] M8.07: **OAuth, Signing & Cutover:** Mở `ENABLED = true` trong `apps/desktop-tauri2/src/auth.rs` sau khi deploy hosted callback + PKCE; hoàn tất Apple Developer signing/notarization; đánh giá Linux/Windows; giữ Electron fallback cho đến khi mọi gate M8 đạt.

**Gate M8:** Full parity cho Guest + Agent + MCP/CLI + BYOK + OAuth, pass security/BYOK checklist mục 10, zero idle sidecar overhead, benchmark Tauri 2 + WKWebView vs Electron có số liệu thật, và đường rollback `npm run dev:desktop:electron` hoạt động nguyên vẹn.

### M9 — Post-Migration: Enhance Prompt & Motion / Agent-First Capabilities

> **Điều kiện tiên quyết (Precondition):** Chỉ bắt đầu sau khi migration từ Electron TS gốc sang Rust + Tauri 2 hoàn tất và đạt đầy đủ **Gate M8**. Không block quá trình cutover; triển khai ưu tiên trực tiếp trên kiến trúc **Rust + Tauri 2** (không cần nhân đôi công sức trên Electron TS gốc).

Mở rộng năng lực sáng tạo và độ tin cậy cho cả người dùng lẫn coding agent theo các chuẩn thịnh hành từ **HyperFrames** và **Motion**:

- [ ] M9.01: **Enhance Prompt (GenAI Prompt Box & Agent Composer — triển khai trên kiến trúc Rust + Tauri 2):**
  - **Phase 1 (MVP — GenAI Prompt Box, Text-only):**
    - Context-aware theo `GenerationConfig` trong `apps/web/src/components/genai/prompt-input.tsx`: `IMAGE` (phân biệt tạo mới vs `image-edit` khi có `imageRefIds`), `VIDEO` (khớp `duration`, `generateAudio`, chuyển tiếp `startFrameImageId` ↔ `endFrameImageId`), `AUDIO` (music vs SFX kèm `duration`/`loop`), và **không tự viết lại lời thoại ở mode `VOICE`** (ẩn/tắt Enhance hoặc chỉ chuẩn hóa dấu câu/gợi ý `style`).
    - Tôn trọng giới hạn `maxLength` của từng model trong `packages/ai-providers/src/catalog.ts` (ví dụ Runway Veo 3.1 / ElevenLabs SFX `1_000` ký tự; FLUX/fal/Music `4_000` ký tự), và hỗ trợ tùy chọn chuẩn hóa/dịch prompt sang tiếng Anh.
    - **Ranh giới Cloud vs BYOK (không trộn lẫn, không silent fallback):** Cloud mode gọi endpoint text-LLM nhẹ phía Cloud; BYOK mode thêm adapter `enhancePrompt` dùng chung trong `packages/ai-providers` tận dụng key `google` (Gemini Flash) và `openai` (GPT mini) đã lưu trong Rust OS Keychain (`apps/desktop-tauri2/src/vault.rs`). Nếu user chỉ bật `fal`/`runway`/`elevenlabs` thì disable nút kèm tooltip hướng dẫn bật provider LLM hoặc handoff qua `Ask Agent`.
    - Nối IPC channel mới (`BYOK_ENHANCE_PROMPT` hoặc tương đương) trên `apps/desktop/src/main-channels.ts` và Tauri 2 Rust Host + Bun sidecar (`apps/desktop-tauri2/src/bridge.rs`, `apps/desktop-tauri2/sidecar/byok.ts`).
    - **UX non-destructive:** nút Enhance (+ phím tắt) trên thanh action của `PromptInput`, chỉ điền kết quả vào textarea (không tự bấm Generate), có **Revert / Original** 1 click, **Cancel** (`AbortController`), khóa Generate khi đang chạy, hiển thị lỗi qua `byokNote`; Phase 1 chỉ gửi text + metadata, không gửi byte ảnh.
  - **Phase 2 (Mở rộng trên Tauri 2 + Rust / macOS):**
    - Tích hợp **Apple FoundationModels** on-device qua `apps/desktop/native/apple-ai/main.swift` và `apps/desktop-tauri2/src/apple_ai.rs` (macOS 26+, miễn phí, offline, 0 MB sidecar RAM khi chỉ dùng Apple AI).
    - Tùy chọn Vision-aware enhance (đọc ảnh tham chiếu / start-end frame) có cảnh báo privacy và giới hạn kích thước payload rõ ràng.
    - Mở rộng chế độ "Refine brief" (cho xem/chỉnh trước khi gửi) cho Agent Chat Composer (`apps/web/src/agent-chat/composer.tsx`) và Dashboard Home (`apps/web/src/components/dashboard/home-view.tsx`).
- [ ] M9.02: **Editable SolidJS TSX Component & Block Registry (`catalog` + `add`):**
  - Xây dựng kho block/component SolidJS TSX có thể cài trực tiếp thành source chỉnh sửa được vào project (lower thirds, transitions, kinetic titles, caption styles, browser/device mockups, animated code diff, charts, overlays).
  - Cung cấp lệnh CLI/MCP `diffusion catalog --query ... --json` (tìm kiếm local/offline từ manifest đã cache) và `diffusion add <name> [--vars ...]` (ghi file vào project kèm snippet gắn vào `<scene>` và hỗ trợ `@inspect` variables cho màu/font/text).
  - Quy ước prefix `id` rõ ràng để không xung đột khi gắn nhiều block và tương thích 100% với write-back 2 chiều GUI ↔ TSX.
- [ ] M9.03: **Spring Physics & Renderable 2D `<camera>` Rig:**
  - **Spring Physics:** Bổ sung hàm/primitive nội suy lò xo tất định (`spring({ stiffness, damping, mass, velocity })`) dùng chung cho keyframes/motion trong `packages/runtime`, đồng bộ hoàn toàn theo frame clock (deterministic cho cả preview lẫn headless export M5).
  - **Renderable `<camera>`:** Tách khái niệm viewport camera của editor (`<stage camera>`) với node `<camera>` có thể animate bên trong `<scene>` (hỗ trợ `zoomTo(nodeId)`, `follow(nodeId)`, `pan`, `dolly`, `shake` theo seed tất định) phục vụ product demo, punch-in và screen recording.
  - Đảm bảo hỗ trợ write-back trên timeline/inspector và tương thích với cả Canvas renderer lẫn `SceneIR` cho M5 Native Export.
- [ ] M9.04: **Beat Detection (Rust Native) & Composition Layout Lint / Safe-Area Guides:**
  - **Beat Detection (Rust native):** Triển khai bộ phân tích BPM / beat timestamps / onset peaks trong `orbital-worker` (offline, miễn phí, không gọi Cloud), expose qua CLI/MCP (`beats --json`) và hiển thị beat markers trên timeline để agent và người dùng căn cắt cảnh / motion theo nhịp nhạc.
  - **Composition Lint & Visual Review:** Thêm lệnh `check --json` phát hiện lỗi bố cục/kỹ thuật phổ biến (text tràn khung, overlap ngoài ý muốn, clip rỗng, thiếu font/asset, code không tất định như `Date.now()`/`Math.random()`) kèm gợi ý `Fix:` cho agent; bổ sung contact-sheet multi-frame review trước khi render.
  - **Safe-Area Guides:** Hiển thị lớp hướng dẫn 90% action-safe và 80% title-safe trên canvas (chỉ hiển thị trong editor, không xuất ra video render), đặc biệt cho định dạng dọc 9:16 (TikTok/Reels/Shorts).

**Gate M9:** Mocked provider tests & kiểm tra ranh giới BYOK/Cloud cho `M9.01`, deterministic parity giữa preview và export cho Spring/`<camera>`, unit + golden tests cho Rust Beat Detection và `check --json`, zero regression trên write-back 2 chiều và BYOK/Cloud boundary.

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
4. Đo microbench kernel, full adapter gồm copy/IPC, và end-to-end app. Lấy tổng RSS của cây tiến trình tại từng mẫu rồi lấy đỉnh. Ghi RSS từng tiến trình ở cùng mẫu, GPU memory nếu có, CPU-seconds và wall time. Chỉ dùng RSS riêng của child để chẩn đoán child.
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
npm run build:web_v1
npm run build
```

`npm run build` tạo binary Tauri 2. Dùng `npm run build:web_v1` cho bản web và `npm run build:desktop:electron` cho Electron. Đọc scripts hiện hành, dùng `npm run make` hoặc workflow đóng gói đúng nền tảng khi kiểm tra release; ghi rõ lệnh và lỗi baseline. Nếu checkout chưa sạch, không tự reset/stash/xóa file người dùng.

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
- [ ] **Enhance Prompt (`M9.01`, post-migration):** Không truyền raw API key ra renderer, không silent fallback từ BYOK sang Cloud khi thiếu key LLM, và Phase 1 không gửi byte ảnh tham chiếu ra ngoài khi chưa có opt-in rõ ràng.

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
Không đổi desktop host trong M0–M1, không rewrite renderer, không thay codec/provider.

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
- Ứng viên cần spike/version/license review trước khi chọn: [wasm-bindgen](https://wasm-bindgen.github.io/wasm-bindgen/), [wgpu](https://github.com/gfx-rs/wgpu), [Vello](https://github.com/linebender/vello), [rust-skia](https://github.com/rust-skia/rust-skia), [FFmpeg](https://ffmpeg.org/legal.html), [GStreamer Rust](https://gitlab.freedesktop.org/gstreamer/gstreamer-rs), [napi-rs](https://napi.rs/), [Oxc](https://oxc.rs/), [MCP Rust SDK](https://github.com/modelcontextprotocol/rust-sdk), [Tauri v2](https://v2.tauri.app/).
- Tham chiếu kiến trúc ngoài repo: [dmtrKovalenko/fframes](https://github.com/dmtrKovalenko/fframes) (mô hình native export Skia + static subtree cache + FFmpeg), [rokartur/rscode](https://github.com/rokartur/rscode) (mô hình tách Rust core/GPUI + Bun sidecar qua RPC cho hệ sinh thái JS/TS).

**Giới hạn của kế hoạch:** Các nguồn Microsoft và cấu trúc/một số file baseline Orbital Studio đã được kiểm tra, không phải audit đầy đủ repository. Chưa có checkout build, CPU/GPU profile, benchmark, corpus WhyGrain thực tế hay platform/codec support matrix được chạy trong phiên lập plan. Tên Orbital Oxide, kiến trúc bridge, milestone, flag, fixture, ADR và performance thresholds là quyết định đề xuất để maintainer xác nhận hoặc điều chỉnh dựa trên M0. Không có thay đổi, commit hay push vào repo trong quá trình xuất file này.

Xem [STATUS.md](STATUS.md) trước khi đo waveform desktop và baseline M5.00. Mục 14 lưu prompt gốc để tái lập M0–M1.
