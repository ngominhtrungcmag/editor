# Đề xuất kiến trúc M5.04a: Tích hợp pipeline Skia + FFmpeg (kiểu `fframes`) cho Native Headless Export

> **Mục đích tài liệu:** Báo cáo đề xuất độc lập để AI Agent / maintainer khác review tính khả thi trước khi cập nhật [PLAN.md](./PLAN.md) và [ADR.md](./ADR.md). Tài liệu này **không thay đổi** cấu hình production hiện tại.

| Thông tin | Giá trị |
| :--- | :--- |
| Ngày lập | 2026-12-13 |
| Repository | `ngominhtrungcmag/editor` (Orbital Studio — fork của Diffusion Studio) |
| Branch / Commit tham chiếu | `feat/rust-foundation` @ `c04e380` |
| Tham chiếu bên ngoài | [`dmtrKovalenko/fframes`](https://github.com/dmtrKovalenko/fframes) (MIT, Rust + SVG + `tiny-skia`/`skia-safe` + FFmpeg) |
| Tài liệu liên quan | [PLAN.md](./PLAN.md) · [STATUS.md](./STATUS.md) · [ADR.md](./ADR.md) · [m3-pilot.md](./m3-pilot.md) · [m4-pilot.md](./m4-pilot.md) |
| Trạng thái đề xuất | **HOLD** · Chờ đo đối chứng M5.00 |

---

## 1. Tóm tắt đề xuất (Executive Summary)

1. **NO-GO cho việc rewrite toàn bộ Orbital Studio sang Rust/`fframes`:**
   - `fframes` là framework dựng video bằng code Rust thuần (1 chiều: Rust `Video` trait + macro `svgr!` → video).
   - Orbital Studio là code-first editor tương tác 2 chiều (**JSX/TSX ↔ GUI Canvas/Timeline**) với SolidJS, Koota ECS, `ts-morph` source write-back, hỗ trợ Three.js, HTML-in-canvas, custom shader, CLI/MCP/DAPI và BYOK. Rewrite toàn bộ sẽ phá vỡ format project, mất cơ chế write-back, mất khả năng sync upstream từ Diffusion Studio và tốn chi phí lớn cho các phần không phải bottleneck.
2. **Spike M5.04a có điều kiện sau M5.00:**
   - Giữ nguyên Electron + SolidJS + JSX/TSX + Koota làm host và source owner.
   - Tạm giữ nhánh WASM/WebGPU preview (**M4**) ở trạng thái `HOLD` (không tiếp tục tự xây lại toàn bộ 2D/text/compositing bằng WGSL/WebGPU trong WASM khi độ phủ hiện tại mới đạt 4/22 workload).
   - Dùng FFrames làm tham khảo. Chọn đúng một công đoạn theo số đo M5.00. Decoder native, tiny-skia/Skia GPU và VideoToolbox/FFmpeg là các ứng viên cần kiểm chứng.
   - Mọi scene không nằm trong tập con hỗ trợ (Three.js, HTML-in-canvas, custom WGSL/JS shader, animation JS tùy ý) thực hiện **fallback nguyên scene** về đường Canvas/Mediabunny hiện tại.

---

## 2. So sánh kiến trúc: `fframes` vs Orbital Studio

| Khía cạnh | `dmtrKovalenko/fframes` | Orbital Studio (hiện tại) | Giả thuyết có thể thử |
| :--- | :--- | :--- | :--- |
| **Bản chất sản phẩm** | Programmatic video renderer (code → video) | Interactive code-first video editor (code ↔ GUI) | Giữ editor ở TS/SolidJS; tách riêng headless export sang native |
| **Định nghĩa Scene** | Rust struct (`Video` trait) + macro `svgr!` (SVG tree mỗi frame) | JSX/TSX + SolidJS universal reconciler + Koota ECS | Reconciler xuất snapshot `SceneIR` có version cho từng frame/batch |
| **Vòng lặp chỉnh sửa** | Sửa code Rust → `cargo` compile → render | Hot-reload trong Electron; kéo thả Canvas/Timeline ghi ngược TSX (`ts-morph`) | Không thay đổi trải nghiệm edit JSX/TSX và write-back |
| **Rendering** | `tiny-skia` (CPU đa luồng) hoặc `fframes-skia-safe` (Skia GPU); có cache static subtree | Canvas 2D / OffscreenCanvas (production) + pilot `orbital-render` (WebGPU) | Thử `tiny-skia` trước nếu compositing chi phối |
| **Audio & Encoding** | FFmpeg (`ffmpeg-sys-fframes`), multi-track mix, ducking, VideoToolbox/VAAPI/NVENC | Mediabunny, OfflineAudioContext, AudioWorklet, WebCodecs | Đo VideoToolbox kể cả copy và chuyển màu nếu encode chi phối |
| **License** | Core MIT; bật H.264/H.265/non-free yêu cầu cờ `libav-agree-gpl` / `libav-agree-nonfree` | MPL-2.0 | Cần kiểm soát chặt cấu hình LGPL + OS hardware encoder (không mặc định GPL) |

---

## 3. Cơ sở từ kết quả M0–M4 hiện tại trong repo

Các kết quả đo đạc trong [STATUS.md](./STATUS.md), [ADR.md](./ADR.md) và [m4-pilot.md](./m4-pilot.md) cho thấy những điểm nghẽn và giới hạn thực tế sau:

- **M0 & M1 (Pure Math):** Hotspot nặng nhất của vòng lặp edit–reload–capture nằm ở `reconcile` (mount JSX/TSX), compile và write — **không phải pure math**. Pilot `orbital-math` qua WASM chậm hơn JS ở các batch thông thường do chi phí copy/FFI nên giữ ở trạng thái opt-in infrastructure (`experimental.rust.math` tắt mặc định).
- **M1.5 (Tối ưu TypeScript Reconciler):** Chỉ bằng cách sửa nguyên nhân gốc trong TypeScript (tránh ghi index thừa kích hoạt rebuild cache đồng bộ), median mount 1.000 rect giảm từ `10,037.80 ms` xuống `65.40 ms` (full cycle giảm từ `10,351.20 ms` xuống `351.38 ms`). Điều này xác nhận việc giữ SolidJS/Koota ở tầng authoring là đúng đắn.
- **M2 (Timeline/Transform/Audio WASM):** HOLD. Cả 58/58 mẫu retained heap vượt ngưỡng 512 KiB. Giữ TypeScript.
- **M3 (`orbital-worker`):** Đã có sẵn nền tảng framed stdio IPC, handshake, cancellation, deadline và xử lý stale revision/project ID trong `orbital-worker`. HOLD. FFprobe khớp parity và chậm hơn Mediabunny trên 13/13 ca đo. Giữ probe Mediabunny. PCM16LE 15 phút nhanh hơn trong harness, trong khi fixture ngắn chậm hơn. Cần đo waveform ngầm trong desktop và giữ kết quả TS.
- **M4 (`orbital-render` + `SceneIR v1`):** Đã chứng minh mô hình snapshot `SceneIR` có version và cơ chế **fallback toàn scene về Canvas** hoạt động an toàn (kể cả khi device loss). Tuy nhiên trên 3 fixture nhỏ, WebGPU offscreen readback chậm hơn Canvas (`0.80–0.95 ms` vs `0.10–0.20 ms` median), và khi mở rộng test chỉ có **4/22 workload** chạy được trên WebGPU (18/22 phải fallback Canvas do thiếu text/font, gradients, media, masks, custom surfaces).

Giữ Canvas cho preview, capture và đối chứng export. M1.5 chỉ có bằng chứng trên replay chỉnh sửa. SceneIR v1 chỉ mô tả frame đã resolve và còn thiếu asset, clip và text. Việc giảm copy, thời gian export hoặc RSS bằng pipeline native vẫn là giả thuyết. [Bàn giao gate](../../.squad/plans/oxide-release-20261213/REVIEW-HANDOFF.md)

---

## 4. Đề xuất tích hợp vào Plan hiện tại (`M5.04a`)

Sơ đồ minh họa giả thuyết khi đo được hotspot compositing và encode. Spike đầu tiên chỉ thử công đoạn có số đo chi phối. [Trình tự M5](PLAN.md#m5--native-headless-rendering-và-encoding)

```mermaid
flowchart LR
    SRC["JSX/TSX + SolidJS + Koota (Owner)"] --> CAP{"Capability Check<br/>(SceneIR subset?)"}
    CAP -- "Không hỗ trợ<br/>(Three.js / HTML / Custom JS)" --> FALLBACK["Browser / Canvas 2D + Mediabunny<br/>(Whole-scene fallback)"]
    CAP -- "Hỗ trợ" --> IR["Snapshot SceneIR (Versioned Batch)"]
    IR -- "Framed stdio IPC<br/>(No BYOK / No secrets)" --> WORKER["orbital-worker (Rust Native)"]
    WORKER --> CACHE["Static Subtree Cache<br/>(Học từ fframes)"]
    CACHE --> RASTER["Parallel Frame Rasterizer<br/>(tiny-skia CPU hoặc skia-safe GPU)"]
    RASTER --> ENC["FFmpeg Streaming Encoder<br/>(VideoToolbox / LGPL)"]
    ENC --> OUT["Temp file -> Atomic finalize"]
```

### Phạm vi & Ràng buộc an toàn
- **Không đổi contract người dùng:** UI, project JSX/TSX, source write-back, DAPI/CLI/MCP và BYOK/credential vault không thay đổi.
- **Cô lập process & bảo mật (theo M3 / PLAN mục 5.2 & 10):** `orbital-worker` chạy qua executable path xác định lúc đóng gói, giao tiếp stdio private, tuyệt đối không nhận provider key, cookie hay quyền gọi API BYOK.
- **Tối ưu học hỏi từ `fframes`:**
  1. **Tách frame rendering thành hàm thuần trên `SceneIR`** để render song song nhiều frame trên worker thread pool với bounded buffer (tránh giữ toàn bộ frame video 4K trong RAM).
  2. **Hash & cache static subtree** (nền tĩnh, watermark, layer không thay đổi transform/paint qua các frame liên tiếp) trước khi rasterize.
- Đo đối chứng từ mở project đến đóng file. Ghi mount, decode, update, render, copy/chuyển màu, encode/mux và các khoảng chồng lấp. Smoke 1080p/4K vector chỉ kiểm đường encoder. Footage 4K, overlay, AAC, subtitle Việt, nhiều layer và ca HTML fallback thuộc corpus M5.00.
- Chọn một MP4 H.264/AAC và một overlay. TS resolve tuần tự sang snapshot bất biến gồm revision, asset hash, range, FPS hữu tỉ, timestamp nguồn, crop, transform, thứ tự, opacity, màu/alpha, audio và seed. Kiểm capability toàn job trước khi ghi. Chỉ chạy song song các frame độc lập.
- Nếu decode chi phối, thử decoder native. Nếu render chi phối, thử tiny-skia CPU trước Skia GPU. Nếu encode chi phối, đo VideoToolbox kể cả copy và chuyển màu. Dừng nếu bỏ toàn bộ chi phí của công đoạn vẫn hụt mục tiêu.
- Dùng queue có giới hạn, kiểm A/V, hủy, dọn temp và hoàn tất file nguyên tử ngay từ job đầu. Retry Canvas từ đầu với snapshot còn hợp lệ. Loại kết quả khi hủy hoặc revision đã đổi. Kiểm UI/DAPI rồi CLI/MCP.

---

## 5. Rủi ro kỹ thuật & điểm cần đánh đổi

| Rủi ro | Phân tích | Hướng kiểm soát |
| :--- | :--- | :--- |
| **`tiny-skia` vs `skia-safe`** | `tiny-skia` thuần Rust, build nhanh, binary nhỏ, nhưng chỉ chạy CPU và thiếu text shaping/filter phức tạp. `skia-safe` hỗ trợ GPU + full 2D/text, nhưng phụ thuộc C++ build nặng, tăng kích thước binary và rủi ro cross-compile. | Chỉ thử renderer nếu compositing chi phối. Đo CPU trước và dùng cùng fixture đối chứng. |
| **License FFmpeg (LGPL vs GPL)** | Như ghi nhận ở M3.02 và chính `fframes`, bật `libx264`/`libx265` kéo theo nghĩa vụ GPL. | Ưu tiên cấu hình FFmpeg LGPL kết hợp hardware encoder của hệ điều hành (macOS VideoToolbox, Windows Media Foundation/NVENC...). Không đóng gói GPL codec vào bản phân phối mặc định khi chưa có legal review. |
| **Parity chữ tiếng Việt & Font** | Dấu tiếng Việt, font fallback, kerning và emoji trên Skia/HarfBuzz có thể lệch pixel so với Chromium Canvas 2D. | Dùng golden PNG fixtures có text tiếng Việt (tương tự F02/F03 trong PLAN.md) để kiểm tra; scene nào lệch font nghiêm trọng chưa đạt parity thì fallback Canvas. |
| **Chi phí truyền `SceneIR` & Asset qua IPC** | Nếu `SceneIR` quá lớn hoặc truyền ảnh/video frame dạng base64 qua stdio sẽ nghẽn IPC. | Chỉ truyền `SceneIR` metadata/transforms qua stdio; asset media truyền qua file path đã được main process canonicalize/validate và decode trực tiếp trong worker. |
| **Không giải quyết bài toán Preview** | M5.04a thử giả thuyết giảm thời gian export. Preview dùng Canvas 2D. | Xét lại preview sau khi export đạt gate. |

---

## 6. Tiêu chí nghiệm thu (Acceptance Gates) & Checklist cho AI Agent Review

### Gate đề xuất cho Spike M5.04a (trước khi cân nhắc promote)
- **Visual & Audio Parity:** Parity bắt buộc 100%. Golden frames đạt `SSIM ≥ 0.99` (kèm kiểm tra thủ công vùng text tiếng Việt, biên alpha, không mất element) so với Canvas/Mediabunny oracle; A/V sync drift `≤ 1 frame` trên fixture có audio/rational FPS.
- **Hiệu năng End-to-End:** Tổng thời gian export (tính cả tạo `SceneIR` từ JS + IPC + rasterize + encode) giảm `≥ 20%` so với Mediabunny trên workload mục tiêu (1080p/4K), `p95` không regression, và peak RSS toàn cây tiến trình tại cùng mẫu không tăng. Bộ nhớ không tăng tuyến tính theo độ dài video. Báo riêng CPU-seconds, wall time và GPU memory nếu đo được.
- **An toàn & Fallback:** Cancel giữa job giải phóng sạch bộ nhớ/handle; worker crash không làm mất project hoặc crash Electron renderer; scene không hỗ trợ fallback nguyên vẹn về Mediabunny; flag mặc định `OFF`.

### Checklist câu hỏi để AI Agent khác review lại báo cáo này
1. **Tính nhất quán với kiến trúc:** Đề xuất M5.04a có vi phạm bất kỳ Non-goal (mục 1.2) hay quyết định bảo mật BYOK (mục 10) nào trong [PLAN.md](./PLAN.md) không?
2. **Độ sẵn sàng của `SceneIR`:** Với cấu trúc `SceneIR v1` hiện có ở [m4-pilot.md](./m4-pilot.md) và `rust/crates/orbital-render/`, cần mở rộng những trường nào tối thiểu để export được một scene WhyGrain thực tế (text, image/video layer, gradient, opacity, clip)?
3. **Lựa chọn `tiny-skia` vs `skia-safe`:** Với target ưu tiên hiện tại là `macOS arm64` (và cross-platform sau này), chi phí build/CI/binary size của `skia-safe` có đáng đổi lấy GPU rasterization + text shaping so với `tiny-skia` + `cosmic-text`/`parley` không?
4. **Chiến lược FFmpeg:** Nên dùng `ffmpeg-sys` / binding trực tiếp trong `orbital-worker` (như `fframes`) hay pipe raw frame sang FFmpeg sidecar/LGPL + VideoToolbox để tách biệt boundary license và crash isolation?
5. **Điểm dừng (No-go condition):** Nếu `packages/encoder/` (Mediabunny + WebCodecs/VideoToolbox trong Electron) trên `macOS arm64` vốn đã gần giới hạn phần cứng khi encode H.264/HEVC, liệu bottleneck thực sự có nằm ở bước rasterize không? Cần đo tách biệt *rasterize time* vs *encode time* trong `packages/encoder/` trước khi code spike M5.04a.
