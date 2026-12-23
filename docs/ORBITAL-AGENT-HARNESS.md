# Orbital Agent Harness

Harness là lớp điều phối giữa người dùng, agent và video runtime. Nó nhận một
brief có lựa chọn workflow/style, tạo kế hoạch scene, sửa source, chạy bằng chứng
hình ảnh và chỉ render khi đủ điều kiện.

## Học từ HyperFrames và Remotion

HyperFrames đặt một router skill ở đầu vào rồi nạp workflow theo nhu cầu. Core
loop của họ là plan → viết composition → animation seekable → media → lint →
preview → render. Remotion tách skills theo capability như create, markup,
studio, render, captions, maps, elements và multimedia. Hai cách này cho thấy
harness cần có hai lớp. Router quyết định loại công việc, skill chuyên biệt
quyết định cách thực hiện.

Orbital giữ phần phù hợp với nền tảng hiện tại.

| Lớp | Orbital implementation |
| --- | --- |
| Router | `@orbital/agent-runtime` phase contract và video skill picker |
| Workflow | Code → film, product launch, explainer, talking-head recut, motion graphics, social short |
| Look/style | Cinematic, editorial, collage, 3D brand, minimal, documentary |
| Runtime | JSX/TSX source, CompositionPlayer, frame clock, encoder |
| Evidence | `check`, `capture`, visual review, render manifest |
| Transport | Agent chat, CLI và MCP với JSON envelope |

Nguồn tham khảo chính thức là [HyperFrames README](https://github.com/pixelgeo/hyperframes/blob/main/README.md),
[HyperFrames skills guide](https://github.com/heygen-com/hyperframes/blob/main/docs/guides/skills.mdx)
và [Remotion Agent Skills](https://www.remotion.dev/docs/agents/skills).

## Harness contract

```text
User choices
  workflow + style + format + duration + evidence policy
        ↓
Intent router
  chooses workflow skill and required references
        ↓
Production executor
  intake → story → scene-plan → source-edit → preflight
  → capture → review → render
        ↓
Handoff
  changed files, artifacts, findings, blockers, next phase
```

### User choices

- **Workflow** describes the job. Ví dụ `code-to-film` biến code, PR hoặc product
  flow thành film có thể chỉnh sửa.
- **Style** describes the visual language. Nó đặt quy tắc về camera, typography,
  depth, color, motion và pacing.
- **Format** nên được hỏi tiếp ở bước intake. Bộ giá trị chuẩn là `16:9`, `9:16`,
  `1:1` và `4:5`.
- **Length** và **Source** (project, website, files) nằm cùng bảng Video setup.
- **Evidence policy** mặc định yêu cầu check, capture và visual review. Final
  render chỉ bật khi người dùng yêu cầu.

Trong chat và ở Trang chủ, các lựa chọn này nằm trong bảng Video setup phía trên ô nhập và gửi vào
turn như một `[Orbital video skill]` contract. Contract cũng yêu cầu agent đưa ba hướng
kể chuyện để người dùng chọn trước khi dựng phim mới dài hơn khoảng 15 giây. DAPI/MCP expose cùng lựa chọn qua tool
`video_skill` với `get` và `set`, nên agent bên ngoài có thể đọc hoặc đổi cấu hình
đang hiển thị trong chat. Agent vẫn nhận prompt gốc của người dùng sau contract,
vì vậy lựa chọn UI không làm mất ngữ cảnh tự nhiên. Mặc định workflow là `none`:
prompt được gửi nguyên văn, không kèm contract.

Nút **Enhance prompt** cạnh nút thêm file viết lại bản nháp bằng model đang chọn, dựa trên
Video setup và tên file đính kèm. Kết quả nằm lại trong ô nhập để người dùng duyệt, sửa hoặc
Undo; không tự gửi. Lượt viết lại chạy qua `prompt.enhance` trong phiên tạm, không có tool của editor.

## Các skill cần có

1. `/orbital-video` router
2. `/orbital-create` scaffold composition và scene plan
3. `/orbital-markup` JSX/TSX, layout, typography, timing và animation
4. `/orbital-media` audio, video, image, transcript, captions và fonts
5. `/orbital-style` áp dụng style tokens và camera rules
6. `/orbital-check` preflight diagnostics
7. `/orbital-capture` frame sampling và visual review
8. `/orbital-render` preview/draft/final render
9. `/orbital-remotion-import` chuyển composition Remotion sang source Orbital

Router không tải mọi skill mặc định. Nó chỉ đưa skill cần thiết vào context của
turn để giảm token và giảm xung đột hướng dẫn. Các skill phải đọc cùng manifest,
không được tự tạo format timeline thứ hai.

## Guardrails

- Source JSX/TSX là nguồn gốc, output không trở thành source.
- Mọi thay đổi hình ảnh phải có capture trước khi báo hoàn tất.
- Không dùng wall-clock hoặc random để quyết định frame render.
- Không tự chuyển sang provider trả phí khi local/BYOK thất bại.
- Không ghi credential vào prompt, handoff, log hoặc artifact.
- Render final cần explicit request hoặc `requireFinalRender`.

## Lộ trình nối tiếp

1. Lưu lựa chọn workflow/style/format vào `.orbital/agent-manifest.json`.
2. Thêm `orbital agent skill list` và `orbital agent skill inspect` với JSON envelope.
3. Cho MCP expose router và skill metadata để agent ngoài chat dùng cùng contract.
4. Thêm scene-level review findings vào chat.
5. Tạo golden fixtures cho từng workflow/style để kiểm tra visual regression.
