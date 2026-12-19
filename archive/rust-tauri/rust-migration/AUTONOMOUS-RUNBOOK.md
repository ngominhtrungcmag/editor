# Orbital Studio — Runbook Tự Chủ Cho Worker Chuyển Đổi

> **Mục đích:** Quy trình vận hành chuẩn để AI worker tự thực thi liên tục kế hoạch [PLAN.md](PLAN.md) với mức tự chủ cao: tự chọn việc, tự đo đạc, tự kiểm chứng, tự chốt `PASS` / `HOLD` / `NO-GO`, tự chuyển tiếp khi gặp ngõ cụt có kiểm soát, và chỉ dừng hỏi người dùng khi chạm điều kiện dừng cứng.

---

## 1. Nguyên tắc tự chủ & Vòng lặp làm việc (Resumable Loop)

Mỗi lần bắt đầu hoặc tiếp tục một phiên làm việc, worker thực hiện đúng vòng lặp sau:

1. **Khởi động & Đồng bộ ngữ cảnh:**
   - Kiểm tra `git status -sb`, `git branch`, `HEAD`. Bảo toàn mọi thay đổi chưa commit của người dùng.
   - Đọc [PLAN.md](PLAN.md), [STATUS.md](STATUS.md), [ADR.md](ADR.md) và [BENCHMARKS.md](BENCHMARKS.md) để xác định trạng thái mới nhất.
2. **Chọn đúng 1 task kế tiếp:**
   - Lấy task đầu tiên trong **Hàng đợi thực thi (Mục 2)** có trạng thái khác `PASS` và khác `NO-GO`.
   - Làm trọn **1 vertical slice** (viết test/oracle → triển khai tối thiểu → kiểm chứng parity/hiệu năng → cập nhật tài liệu) trước khi sang task tiếp theo.
3. **Ghi checkpoint & Commit cục bộ:**
   - Cập nhật kết quả thật (kèm SHA/lệnh tái hiện/raw evidence) vào [STATUS.md](STATUS.md), [BENCHMARKS.md](BENCHMARKS.md) và [ADR.md](ADR.md) (nếu có quyết định kiến trúc).
   - Commit cục bộ nguyên tử cho task đã đạt gate (không push, không merge `main`).
4. **Tự động chuyển tiếp:**
   - Nếu không chạm **Điều kiện dừng cứng (Mục 6)**, tự động chuyển sang task kế tiếp trong hàng đợi cho đến khi hết giai đoạn hoặc hết hàng đợi.

---

## 2. Hàng đợi thực thi theo thứ tự (Task Queue & Gate)

| Thứ tự | Giai đoạn | Task ID | Mục tiêu cụ thể | Gate nghiệm thu bắt buộc |
|---:|---|---|---|---|
| 1 | Giai đoạn 1 | `M2.05` | Dứt điểm memory retention (retainers sau patch Koota `SparseSet`) và mở khóa merge tối ưu timeline TS (`712 → 230 ms`). | Exact parity trên tất cả fixture; early retained heap ≤ 512 KiB; p95 không regression > 5%. |
| 2 | Giai đoạn 1 | `M2.06` | Bổ sung trần bộ nhớ (**LRU cache budget**) cho frame/texture cache trong renderer; giải phóng khi đổi scene/đóng tab. | Không tăng RAM không giới hạn khi chuyển/reload scene nhiều lần; visual parity 100%. |
| 3 | Giai đoạn 1 | `M3.04-prod` | Đưa audio streaming (`orbital-worker`, block 64 KiB) vào chạy có điều kiện cho file dài; file ngắn giữ TS. | Parity 100% với TS oracle; chốt ngưỡng độ dài; đo và đạt ngân sách peak host + worker RSS; flag mặc định kiểm soát an toàn. |
| 4 | Giai đoạn 2 | `M5.00` | Đo baseline export end-to-end (compile/mount, decode, rasterize, copy/chuyển màu, encode/mux, peak RSS) trên vector 1080p, footage 4K, overlay + AAC, subtitle tiếng Việt, WhyGrain, ca HTML fallback. | Lưu đầy đủ raw metrics vào `docs/rust-migration/evidence/` và [BENCHMARKS.md](BENCHMARKS.md). |
| 5 | Giai đoạn 2 | `M5.04a` | Spike & triển khai Native Headless Export trong `orbital-worker` kiểu `fframes` (`SceneIR` → cache static subtree → rasterize song song `tiny-skia`/Skia → stream FFmpeg LGPL / VideoToolbox); fallback toàn cảnh về Mediabunny cho Three.js/HTML-in-canvas. | Visual `SSIM ≥ 0.99` + kiểm tra text tiếng Việt/alpha; A/V drift ≤ 1 frame; wall export giảm ≥ 20%; peak process-tree RSS không tăng và phẳng theo thời lượng. |
| 6 | Giai đoạn 2 | `M5.07a` | **Chế độ Headless CLI đa project (không mở UI):** Gọi qua `diffusion`/`dapi` chỉ dùng compiler (Node/Bun) + `orbital-worker` cho tập con `SceneIR` hỗ trợ; cô lập temp/cache/lock/output theo `projectId`/`jobId`; `--concurrency` giới hạn theo CPU/GPU/RAM; output JSON/NDJSON + exit code chuẩn. | Chạy đồng thời ≥ 2 project độc lập không xung đột port DAPI/profile/temp; cancel dọn sạch temp & handle; scene không hỗ trợ fallback/báo capability rõ ràng. |
| 7 | Giai đoạn 3 | `M6.01–03` | Trace và tối ưu `source.compile` / `source.write` (cache compile theo revision/dependency, gom file-watcher event; chỉ spike Oxc/SWC nếu profiling chứng minh còn hotspot). | Vòng lặp edit–reload–capture giảm ≥ 20% local latency; round-trip JSX/TSX giữ nguyên comments, expressions, loops, stable IDs. |
| 8 | Giai đoạn 3 | `M8.01` | POC time-boxed (1–2 ngày) đánh giá thay vỏ Electron → **Tauri v2 + Bun sidecar** trên macOS arm64 (chỉ chạy sau khi `M3` & `M5` đã ổn định trên Rust native). | Báo cáo tương thích `WKWebView` (`SharedArrayBuffer`/COOP-COEP, `AudioWorklet`, `OffscreenCanvas`, kéo timeline) + đo trực tiếp RAM nền, peak RAM & startup đối chứng Electron. |

---

## 3. Phạm vi đóng băng (KHÔNG tự ý chạm vào)

- **KHÔNG** đầu tư thêm code tính năng vào **M1/M2 WASM** (`orbital-math`, `orbital-wasm` cho timeline/transform/motion/audio nhỏ lẻ).
- **KHÔNG** phát triển tiếp **M4 WebGPU 2D renderer** (`orbital-render`) — giữ nguyên trạng thái `FROZEN / HOLD`.
- **KHÔNG** rewrite UI SolidJS (`apps/web`), Koota ECS, format `.tsx` hay `ts-morph` write-back sang Rust GUI (GPUI/Iced/egui).
- **KHÔNG** sửa cơ chế bảo mật BYOK, credential vault, provider routing, không truyền secret vào worker/log, không tự gọi API tính phí, và không đổi schema tool MCP cũ khi chưa có versioning được duyệt.

---

## 4. Quyền tự quyết & Luật tự thoát vòng lặp (Anti-Loop / Pivot)

### Quyền tự quyết trong phạm vi plan
Worker được tự quyết định chi tiết kỹ thuật bên trong kiến trúc đã chốt mà không cần hỏi lại:
- Ngưỡng LRU cache, kích thước buffer/chunk, cấu trúc message/IPC nội bộ trong `orbital-worker`.
- Lựa chọn crate Rust tương thích license (MIT / Apache-2.0 / MPL-2.0) cho từng spike.
- Thiết kế test fixture, script benchmark đối chứng và cấu trúc module adapter TypeScript.

### Luật 2 vòng thử (Chống kẹt vòng lặp vô hạn)
- Với mỗi task hoặc lỗi kỹ thuật:
  - **Lần thất bại 1:** Phân tích root-cause bằng profiler/log/test đối chứng và sửa tối thiểu.
  - **Lần thất bại 2:** Nếu vẫn fail gate hiệu năng/RAM hoặc test sau 2 vòng sửa có đối chứng, **DỪNG sửa lặp**.
- Khi kích hoạt luật 2 vòng thử:
  1. Ghi trạng thái `HOLD` hoặc `NO-GO` kèm nguyên nhân và raw evidence vào [STATUS.md](STATUS.md) và [ADR.md](ADR.md).
  2. Hoàn tác sạch các thay đổi thử nghiệm chưa đạt (giữ lại test/repro nếu có ích và không làm vỡ build).
  3. **Tự động chuyển sang task độc lập kế tiếp** trong Hàng đợi (Mục 2) nếu không bị phụ thuộc cứng.

---

## 5. Checklist tự kiểm chứng bắt buộc trước khi đánh dấu `PASS`

Trước khi chuyển bất kỳ task nào sang `PASS` và commit cục bộ, worker bắt buộc chạy và xác nhận pass:

1. **Kiểm tra TypeScript / Workspace:**
   ```bash
   npm run check
   npm run lint
   npm test
   ```
2. **Kiểm tra Rust (nếu có chỉnh sửa trong `rust/`):**
   ```bash
   cargo fmt --manifest-path rust/Cargo.toml --all -- --check
   cargo clippy --manifest-path rust/Cargo.toml --workspace --all-targets -- -D warnings
   cargo test --manifest-path rust/Cargo.toml --workspace --locked
   ```
3. **Bằng chứng hiệu năng & Rollback:**
   - Lưu raw benchmark (`wall time`, `p95`, `peak process-tree RSS`) vào `docs/rust-migration/evidence/` và cập nhật [BENCHMARKS.md](BENCHMARKS.md).
   - Kiểm tra đường tắt / fallback (`flag off`) không gây regression.
4. **Vệ sinh workspace:**
   - Dừng mọi tiến trình nền (Electron, worker, server test) do phiên này khởi chạy.
   - Dọn file tạm/build sinh ra ngoài phạm vi tracked; không dùng `git clean -fdx`.
   - Commit cục bộ gọn gàng theo từng task; **KHÔNG tự push**, **KHÔNG tự merge vào `main`**, **KHÔNG bật mặc định feature flag** khi chưa đạt đủ gate.

---

## 6. Điều kiện dừng cứng (Hard Stops)

Worker **chỉ dừng và báo cáo xin quyết định người dùng** khi gặp một trong các tình huống sau:

1. **Ranh giới bảo mật / Chi phí:** Task đụng tới BYOK credential vault, secret, quyền truy cập mạng/file ngoài sandbox, hoặc yêu cầu gọi API trả phí.
2. **Vướng License phân phối:** Cần bật codec/thư viện GPL hoặc non-free (ví dụ FFmpeg `libx264`/`libx265`) vào bản đóng gói mặc định.
3. **Thay đổi không đảo ngược / Phá vỡ contract:** Cần push remote, đổi format project `.tsx`, thay schema MCP public, hoặc xóa dữ liệu chưa commit.
4. **Lỗi môi trường hệ thống:** Thiếu toolchain/SDK/quyền OS không thể tự khắc phục sau 2 lần kiểm tra.
5. **Hoàn tất hàng đợi hoặc hết nhánh khả thi:** Đã hoàn thành toàn bộ các giai đoạn trong phạm vi cho phép — xuất báo cáo tổng kết (đã làm gì, đã đo được gì, `PASS`/`HOLD`/`NO-GO` của từng mục, các commit cục bộ đã tạo).
