# Kế hoạch tổ chức code desktop Tauri 2 và Rust

Áp dụng cho Orbital Studio trên nhánh `feat/rust-foundation`. Kế hoạch giữ cách chia trách nhiệm của Electron làm mốc đối chiếu và dùng các module sẵn có của Tauri để triển khai. Các thay đổi chia theo luồng nghiệp vụ để mỗi bước có thể kiểm thử độc lập.

## Quyết định và điều kiện bắt buộc

- Chưa chuyển toàn bộ điều phối Tauri vào `projects.rs`. File này tiếp tục là domain/filesystem layer thuần. Điều phối phiên, queue, document handoff, watcher và dialog sẽ được tách dần khỏi `bridge.rs` thành các module riêng.
- Trước khi refactor phải chốt commit nền, reconcile ancestry theo `STATUS.md` và ghi nhận trạng thái hiện tại của `cargo test --locked`, `npm run check`, `npm test` và `npm run lint`.
- Bước đầu là structural split không đổi hành vi. Mọi thay đổi về concurrency, protocol hoặc lifecycle phải là lát cắt riêng có test và rollback rõ ràng.
- Các gate M8/C0–C3 trong `STATUS.md` vẫn là điều kiện phát hành. Smoke arm64 cục bộ không tự đóng fallback Electron.

## Bất biến phải giữ nguyên

- `Session` là single-writer trên worker `orbital-project`. Không thay đổi queue, thứ tự xử lý hoặc quyền sở hữu state khi tách module.
- Giữ nguyên `DocumentAdmission`, document token, `dapi_generation`, thứ tự invalidate/cancel khi đổi dự án và rollback khi navigation thất bại.
- Event `projects:changed` phải được lọc theo document hiện hành hoặc `dir + projectRevision`, để event cũ không tác động lên dự án mới.
- Giữ nguyên kiểm tra origin và label cửa sổ, scoped filesystem, one-time save grant, native confirmation, compiler isolation, fail-closed BYOK và `auth::ENABLED = false`.
- Không ghi raw credential, token sidecar hoặc URL WebSocket có token vào log.

### Quyết định tương thích tạm thời cần xem xét lại

- Bản thử nghiệm Tauri hiện cho phép đọc media qua symlink và đường dẫn tuyệt đối, giống Electron, để các project đang dùng thư mục dùng chung như `.studio-kit` hiển thị đúng. Quyền ghi/xóa vẫn đi qua các API project đã giới hạn.
- Luồng `projects:write` không mở hộp thoại xác nhận cho từng thay đổi JSX, giống Electron. Các thao tác như import, xóa, đổi tên, Save As và thay đổi manifest/config vẫn giữ xác nhận riêng.
- Đây là compatibility override cho giai đoạn đánh giá, chưa phải quyết định bảo mật cuối cùng. Trước khi phát hành cần quyết định bật lại giới hạn symlink/đường dẫn tuyệt đối, giữ mô hình hiện tại, hoặc thay bằng allowlist thư mục đã cấp quyền. Ghi kết quả vào `STATUS.md` và ADR liên quan.

## Kiến trúc đích

```mermaid
flowchart LR
    Web["apps/web<br/>SolidJS · UI và timeline"]
    Main["main.rs<br/>Khởi động và đăng ký Tauri"]
    Bridge["bridge.rs<br/>Kiểm tra request và điều phối"]
    Project["projects.rs + bridge/session modules<br/>Domain, filesystem và điều phối phiên"]
    Native["native-compile / native-edit<br/>Rust libraries; compiler self-exec"]
    Platform["scoped_fs · export_save · vault<br/>Tệp, bản xuất và Keychain"]
    Supervisor["sidecar.rs<br/>Tiến trình và RPC"]
    Bun["sidecar/ · Bun<br/>Agent Chat · MCP/DAPI · BYOK"]
    Contract["packages/desktop-host<br/>Hợp đồng TypeScript dùng chung"]
    Render["packages/runtime + encoder<br/>Canvas và Mediabunny"]

    Main --> Bridge
    Web <-->|"Tauri invoke / events"| Bridge
    Web --> Render
    Web -.-> Contract
    Bun -.-> Contract
    Bridge --> Project
    Bridge --> Platform
    Bridge --> Supervisor
    Project --> Native
    Supervisor <-->|"RPC riêng"| Bun
    Services["services.rs<br/>HTTP MCP/Chat-MCP"] --> Supervisor
    Vault["vault.rs<br/>Keychain · BYOK · PrivateAgent"] --> Supervisor
    Web <-->|"WebSocket endpoint"| Bun
```

| Vai trò trong Electron | Vị trí trong Tauri |
| --- | --- |
| Chromium renderer | `apps/web` chạy trong WKWebView |
| Preload và IPC | Tauri invoke, sự kiện và `apps/desktop-tauri2/src/bridge.rs` |
| Quản lý dự án và xử lý JSX/TSX trong Electron main | `projects.rs`, các module session và `compiler.rs`; native-compile/native-edit là library crate, compiler chạy self-exec |
| Cửa sổ, tệp và lưu trữ thông tin xác thực | Các module nền tảng trong `apps/desktop-tauri2/src` |
| Agent Chat, MCP/DAPI và BYOK | Bun sidecar, với Rust quản lý vòng đời và quyền truy cập Keychain |
| Preview và mã hóa | Canvas và Mediabunny trong các package hiện có |

## Trình tự triển khai

### 0. Khóa baseline và ancestry

- Chốt commit nền và reconcile các commit bắt buộc theo `STATUS.md` trước khi tách file.
- Chạy `cargo test --locked`, `npm run check`, `npm test` và ghi nhận rõ trạng thái `npm run lint`. Không coi baseline đang đỏ là kết quả của refactor.
- Xác định ma trận build cho `custom-protocol`, `packaged-smoke`, `electron-cutover` và `updater-fixture`.

**Nghiệm thu.** Có commit nền, kết quả lệnh được lưu và mọi blocker ancestry hoặc lint được ghi rõ.

### 1. Ghi nhận hợp đồng hiện tại

- Lập ma trận ba nguồn giữa [khai báo channel TypeScript](../../packages/desktop-host/src/main-channels.ts), `apps/web/src/lib/tauri-desktop.ts` và [dispatch Rust](../../apps/desktop-tauri2/src/bridge.rs) cùng các handler tại `vault.rs`, `apple_ai.rs` và `services.rs`.
- Tách rõ shared contract, Tauri-only contract và intentional divergence vì security. Sửa type drift của `projects:switch` và thêm contract/schema test cho payload, response, điều kiện từ chối và quyền truy cập tệp.
- Dùng một dự án mẫu để chạy qua giao diện bình thường từ mở, sửa JSX, lưu tới mở lại. Ghi lại hành vi khi biên dịch lỗi và khi đổi dự án A → B → A.

**Nghiệm thu.** Ma trận contract, test đồng bộ channel/payload và hành vi thành công/lỗi được lưu trước khi di chuyển handler.

### 2. Tách luồng dự án khỏi bridge

- Giữ kiểm tra request, quyền gọi và việc định tuyến tại biên Tauri. Giữ domain/filesystem trong [projects.rs](../../apps/desktop-tauri2/src/projects.rs), không đưa `WebviewWindow`, `Document`, `WorkQueue`, `Navigation` hoặc DAPI vào file này.
- Tách `bridge.rs` theo trách nhiệm nội tại, tối thiểu gồm ingress/admission, worker/host, project session, media session, DAPI và close control. Mỗi lát cắt chỉ di chuyển code, không đổi hành vi.
- Giữ [compiler.rs](../../apps/desktop-tauri2/src/compiler.rs) phụ trách self-exec compiler và xử lý kết quả. Ghi rõ deadline, head-of-line blocking và quyết định riêng nếu sau này đưa compile hoặc dialog ra khỏi worker.
- Bắt đầu bằng một luồng mở → sửa → lưu → mở lại. Kiểm tra dự án đang hoạt động khi áp dụng kết quả compile hoặc edit, nhất là khi người dùng vừa đổi dự án.

**Nghiệm thu.** Chạy toàn bộ `cargo test --locked`, nhóm test bridge về switch/reopen/DAPI/media và Vitest cho `host`, `edits`, `tauri-desktop`. Thêm test A → B → A với watcher, compile lỗi, DAPI/BYOK đang chạy và xác nhận preview hợp lệ cuối vẫn giữ. Request của dự án cũ không ghi vào dự án mới.

### 3. Làm rõ ranh giới sidecar

- Đặt quản lý tiến trình, handshake, vận chuyển RPC và shutdown ở [sidecar.rs](../../apps/desktop-tauri2/src/sidecar.rs). Giữ nghiệp vụ Agent Chat, MCP/DAPI và BYOK ở [sidecar Bun](../../apps/desktop-tauri2/sidecar).
- Giữ quyền truy cập Keychain ở Rust. Dùng hợp đồng RPC hiện có khi chuyển handler và giữ hành vi khi sidecar lỗi hoặc mất kết nối.
- Chốt chính sách contention của `Supervisor`, cancellation ở từng lớp và giới hạn retained/transient session. Sửa đường thoát khi `paid_recovery_lost` để Quit không bị khóa vĩnh viễn. Thu stderr theo ring buffer giới hạn và không làm lộ secret.

**Nghiệm thu.** Chạy test sidecar/services/vault hiện có, thêm test `Busy`, cancellation, recovery/Quit sau `paid_recovery_lost`, rồi kiểm tra khởi động khi cần, dừng ứng dụng và luồng CLI/MCP qua WKWebView. Phải phân biệt cancel job ở Bun/BYOK với cancel transport RPC.

### 4. Kiểm tra bản đóng gói

- Build theo ma trận feature và chạy `verify-bundle.mjs` cùng smoke trên tài khoản và `TMPDIR` sạch. Kiểm tra mở dự án, Save As, mở lại và xuất MP4 qua đường native save.
- Xác minh MP4 bằng probe độc lập về duration, H.264, AAC, pixel và audio non-silent. Tách rõ local arm64 smoke với release gate, signing/notarization, Intel/macOS runtime, SBOM và điều kiện gỡ fallback Electron.
- Dùng [trạng thái migration](STATUS.md) và [ADR](ADR.md) để quyết định thời điểm kết thúc fallback Electron.

**Nghiệm thu.** Chỉ đóng gate khi các tiêu chí trong `STATUS.md` và `ADR.md` đã PASS. Một smoke arm64 hoặc một MP4 fixture thành công không đủ để kết thúc fallback Electron.

## Phạm vi bàn giao đầu tiên

Hoàn thành bước 0, bước 1 và structural split đầu tiên của bước 2. Lát cắt này đi qua UI, invoke, worker/session, quản lý dự án, compiler self-exec và filesystem nhưng không đổi hành vi. Bridge tessellation Rust/WASM, chuyển compile/dialog ra khỏi worker và chuyển đổi pipeline export nằm ngoài phạm vi đợt refactor này.
