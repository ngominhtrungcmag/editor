# Orbital AI Agent Architecture

Tài liệu này định nghĩa cách một agent biến brief hoặc code thành film trong
Orbital. Mục tiêu là để UI, CLI, MCP và agent chat dùng cùng một nguồn sự thật,
thay vì mỗi integration tự phát minh một workflow.

## 1. Các lớp hệ thống

```text
Brief / footage / screenplay
          │
          ▼
Agent Runtime Contract (@orbital/agent-runtime)
  manifest · phase · policy · handoff · artifacts
          │
          ├── Story layer       screenplay scenes, intent, acceptance
          ├── Source layer      JSX/TSX, editable blocks, input props
          ├── Media layer       assets, fonts, transcript, generated media
          ├── Render layer      composition contract, frame clock, encoder
          └── Evidence layer    check, capture, visual review, render manifest
          │
          ▼
UI / CLI / MCP adapters
```

`@orbital/agent-runtime` chỉ chứa contract và pure functions. Nó không gọi model,
không đọc credential và không phụ thuộc Electron. Vì vậy mọi adapter có thể
kiểm tra cùng một manifest trước khi thực hiện side effect.

## 2. Vòng đời một task

```text
intake → story → scene-plan → source-edit → preflight → capture → review → render
```

Mỗi phase có một đầu ra bắt buộc.

| Phase | Đầu ra | Không được chuyển tiếp khi |
| --- | --- | --- |
| `intake` | goal, constraints, project context | thiếu entry source hoặc project path |
| `story` | scenes, intent, acceptance | scene chưa có mục đích xem được |
| `scene-plan` | composition IDs, frame ranges, asset refs | scene không map được vào composition |
| `source-edit` | changed files, source diff | chưa biết file nào sẽ sửa |
| `preflight` | check diagnostics | còn error severity |
| `capture` | representative PNGs và hashes | asset/font chưa sẵn sàng |
| `review` | visual findings và quyết định sửa | chưa inspect capture |
| `render` | output video và render manifest | chưa được yêu cầu final render |

Phase `preflight`, `capture`, `review` là bắt buộc để kết luận một thay đổi hình
ảnh đã hoàn tất. `render` chỉ chạy khi constraint `requireFinalRender` bật hoặc
người dùng yêu cầu xuất film.

## 3. Manifest tối thiểu

Manifest được lưu tùy chọn tại `.orbital/agent-manifest.json`. Source JSX/TSX
vẫn là dữ liệu gốc, manifest chỉ mô tả ý định và bằng chứng của agent.

```json
{
  "schemaVersion": 1,
  "projectId": "episode-01",
  "entryFile": "index.tsx",
  "goal": "Turn the brief into a 30 second film",
  "currentPhase": "scene-plan",
  "scenes": [{
    "id": "s01",
    "title": "Opening",
    "compositionId": "Opening",
    "intent": "Establish the world before the reveal",
    "acceptance": ["Subject is readable", "No black frame"]
  }],
  "assets": [{
    "id": "hero",
    "path": "assets/hero.mp4",
    "kind": "video",
    "source": "project",
    "required": true
  }],
  "constraints": {
    "localOnly": true,
    "allowPaidGeneration": false,
    "requireVisualReview": true,
    "requireFinalRender": false
  }
}
```

Validator phải chạy trước khi agent sửa source. Policy `localOnly` chặn asset
BYOK/Cloud. `allowPaidGeneration` không tự cấp quyền, nó chỉ biểu đạt rằng task
đã được người dùng cho phép. Adapter vẫn phải hỏi xác nhận trước tool tạo có
chi phí.

## 4. Handoff và evidence

Mỗi lần agent dừng hoặc chuyển phase, nó ghi một handoff JSON gồm `phase`,
`nextPhase`, `changedFiles`, `artifacts`, `blockers` và `decisions`. Artifact có
`kind`, đường dẫn, scene ID tùy chọn và SHA-256 khi là capture/render. Handoff
không chứa API key, token, prompt bí mật hoặc bytes media.

CLI/MCP nên trả handoff cùng `CliEnvelope` hiện có. UI có thể hiển thị cùng dữ
liệu đó mà không cần giải mã log của agent.

## 5. Adapter contract

- **Context adapter** dùng `collectProjectContext`.
- **Source adapter** chỉ sửa file trong project và trả changed files.
- **Preflight adapter** gọi `orbital check` và giữ nguyên diagnostics.
- **Capture adapter** gọi capture ở 360/540 trước, sau đó 720 khi cần review chi tiết.
- **Review adapter** nhận PNG/hash và trả finding có scene, frame, severity và remediation.
- **Render adapter** chỉ được gọi sau review pass hoặc explicit user request.

Các adapter phải idempotent trong cùng revision, hỗ trợ timeout/cancel, và không
dùng wall-clock hoặc `Math.random()` để quyết định output film.

## 6. Quy tắc vận hành cho agent

1. Đọc context và manifest trước khi edit.
2. Viết hoặc cập nhật scene plan trước khi tạo nhiều JSX.
3. Sửa một lát cắt nhỏ, chạy `check`, rồi `capture` các frame đại diện.
4. Đọc capture như người xem. Nếu có lỗi framing, continuity, timing hoặc asset,
   quay lại `source-edit` thay vì đánh dấu xong.
5. Không gọi final render để xác nhận layout. Capture là bằng chứng nhanh hơn.
6. Báo rõ `PASS`, `HOLD` hoặc `BLOCKED`, cùng artifacts và phần chưa được kiểm chứng.

## 7. Phạm vi triển khai hiện tại

Package `@orbital/agent-runtime` cung cấp version 1 của types, manifest
validation, phase transition và handoff builder. Production loop hiện có trong
`@orbital/cli` tiếp tục là executor của các thao tác `context → check → capture →
inspect → render`. Bước tiếp theo để nối hoàn chỉnh là cho CLI đọc/ghi
`.orbital/agent-manifest.json` và expose scene-level review findings qua MCP.
