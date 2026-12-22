# Orbital Studio DAPI integration

Tài liệu này mô tả cách điều khiển Orbital Studio bằng DAPI. DAPI là catalog tool và lớp client của Orbital Studio. MCP là giao thức truyền tải để gọi các tool đó.

## 1. Các cách tích hợp

### MCP qua HTTP

Khi Orbital Studio đang chạy, MCP server lắng nghe trên loopback:

- Stable: `http://127.0.0.1:3274/mcp`
- Beta: `http://127.0.0.1:3275/mcp`

Endpoint chỉ mở trên máy cục bộ. Nó không phải public API và không nên expose trực tiếp ra Internet.

MCP client có thể lấy danh sách tool bằng `tools/list`, sau đó gọi tool bằng `tools/call`. Tool dùng structured JSON input/output.

### MCP qua stdio

Với client không kết nối được HTTP, chạy:

```bash
orbital mcp
```

`diffusion mcp` và `dapi mcp` là alias tương đương. CLI proxy này chuyển request sang MCP server của ứng dụng.

### CLI

CLI dùng cùng catalog, schema và handler với MCP:

```bash
orbital context
orbital capture intro --times 0 2 4
orbital export intro ./outputs/intro.mp4
orbital transcribe ./assets/interview.wav
```

Các alias `diffusion` và `dapi` cũng được cung cấp. CLI trả một JSON object trên stdout và mã thoát khác 0 khi có lỗi.

## 2. Tool chính

| Tool | Mục đích |
| --- | --- |
| `open` | Mở project |
| `context` | Đọc trạng thái app và project |
| `capture` | Render frame kiểm tra composition |
| `check` | Kiểm tra cấu trúc scene |
| `export` | Encode scene thành video |
| `probe`, `grab`, `filmstrip`, `waveform` | Kiểm tra media |
| `transcribe`, `listen` | Phân tích speech/audio |
| `generate`, `job` | Tạo media và theo dõi job |
| `logs`, `screenshot`, `window` | Chẩn đoán app |

## 3. Render nhiều video

Composition nên nhận dữ liệu thay đổi qua input props. Mỗi job dùng cùng scene id nhưng có output và props riêng.

Tạo `batch.json`:

```json
{
  "project": "./template-project",
  "jobs": [
    {
      "id": "main",
      "output": "./outputs/video-01.mp4",
      "propsFile": "./inputs/video-01.json",
      "preset": "final"
    },
    {
      "id": "main",
      "output": "./outputs/video-02.mp4",
      "propsFile": "./inputs/video-02.json",
      "preset": "final"
    }
  ]
}
```

Chạy batch:

```bash
orbital batch batch.json --concurrency 2 --continue-on-error --resume --json
```

Các option quan trọng:

- `--concurrency <n>` giới hạn số job đồng thời, từ 1 đến 16. Mặc định là 1.
- `--resume` bỏ qua output đã tồn tại và có kích thước lớn hơn 0.
- `--continue-on-error` tiếp tục các job sau khi một job thất bại.
- `--json` xuất envelope JSON ổn định cho pipeline.
- `--timeout <ms>` giới hạn thời gian cho từng lần mở project hoặc render.

Nên bắt đầu với concurrency 2 hoặc 3 vì renderer có thể dùng chung tài nguyên GPU. Lệnh `export` trực tiếp của app chỉ chạy một export tại một thời điểm. Batch là đường dẫn dành cho các job độc lập có giới hạn concurrency.

## 4. Ví dụ MCP tool call

Gọi export qua MCP với input tương đương CLI:

```json
{
  "name": "export",
  "arguments": {
    "id": "main",
    "path": "/absolute/path/outputs/video.mp4"
  }
}
```

Gọi kiểm tra trước khi render:

```json
{
  "name": "check",
  "arguments": {
    "id": "main"
  }
}
```

## 5. Quy trình production khuyến nghị

1. Mở project bằng `open`.
2. Kiểm tra scene bằng `check`.
3. Dùng `capture` để kiểm tra một vài frame.
4. Chạy `batch` với concurrency nhỏ.
5. Lưu JSON kết quả, kích thước file và hash do batch trả về.
6. Chỉ gọi lại các job lỗi hoặc job chưa có output.

## 6. Giới hạn hiện tại

- MCP HTTP là local loopback, không có public REST endpoint.
- App phải đang chạy để MCP HTTP hoạt động.
- Output export cần đường dẫn tuyệt đối khi gọi qua MCP.
- Stable và Beta dùng endpoint, bundle id và profile riêng. Không dùng lẫn hai channel.
- Tool `generate` cho model API cần tài khoản Diffusion Studio và credits. Local model dùng GPU máy hiện tại.

## 7. Tài liệu chi tiết trong repo

- `docs/reference/tools/README.md`
- `docs/reference/tools/export.md`
- `docs/reference/tools/generate.md`
- `apps/cli/src/index.ts`
- `apps/cli/src/batch.ts`
- `packages/dapi/src/catalog.ts`
- `packages/dapi/src/schemas.ts`
