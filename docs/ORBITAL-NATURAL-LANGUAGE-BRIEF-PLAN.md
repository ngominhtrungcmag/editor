# Kế hoạch: nói bằng lời thường, ra đúng hình mong muốn

Trạng thái: đề xuất, chưa triển khai. Viết ngày 2026-12-29. Làm trên Beta trước.

## Vấn đề

Người dùng nói ý ("anh ấy tiếc vì đã dời cuộc gọi với mẹ"). Agent phải tự đoán khung hình, vị trí, nhịp và chữ. Đoán sai thì người dùng chỉ biết sau khi cả phim đã dựng.

Bằng chứng từ một tập phim thật, giao cho gpt 6.3 astra ba lần:

- Đề lời văn: phần lớn phim thành thẻ chữ.
- Đề có tọa độ, giây của từng từ, chữ được phép và mã mẫu: hết thẻ chữ, nhịp đúng hơn. Vẫn sai che lớp, tay và khung sau khi máy chạy.
- Agent báo xong, chỉ nêu lỗi nhẹ. Người xem ảnh độc lập tìm ra tám shot lỗi nặng.
- Ghi chú "giây, thấy gì, sửa thành số nào" sửa đúng một phần ba shot đầu; vòng đó bị dừng giữa chừng.

Đây là một tập, một model. Các lần thử khác nhau cả nội dung, nên mới là hướng đi, chưa phải phép đo.

## Trải nghiệm đích

1. Người dùng gõ ý bằng lời thường.
2. Orbital trả **bảng cảnh** dễ đọc: mỗi shot một câu "người xem thấy gì", kèm giây. Chỉ hỏi lại khi thiếu điều làm đổi hình.
3. Người dùng sửa bằng lời thường, rồi duyệt.
4. Orbital dựng **một shot mẫu** và đưa ảnh. Duyệt mẫu rồi mới làm tiếp.
5. Người dùng nói "tay che mất mặt". Orbital đổi thành sửa cụ thể cho đúng shot đó và cho xem trước/sau.

Người dùng không phải thấy tọa độ hay thứ tự lớp, trừ khi muốn mở ra.

## Phần còn thiếu

| Đã có | Còn thiếu |
|---|---|
| `prompt.enhance` viết lại lời nhắc (`packages/agent-chat/src/host/harness.ts`) | Chỉ ra lời văn, chưa ra shot có thể dựng |
| Video setup và ba hướng kể chuyện (`apps/web/src/agent-chat/video-skills.ts`) | Chưa có bước duyệt từng shot |
| `AgentScene.intent`, `acceptance` (`packages/agent-runtime/src/index.ts`) | Chưa có shot, vị trí, lớp, điểm chạm, chữ được phép |
| `transcribe` có giây từng từ | Chưa gắn từ vào hành động |
| `capture`, `AgentReviewReport` | Chưa bắt buộc người chấm khác người vẽ |

## Thiết kế

Thêm `shots` tùy chọn vào `AgentScene`, lưu trong `.orbital/agent-manifest.json`. JSX/TSX vẫn là nguồn gốc; bảng shot chỉ mô tả ý định, không thành timeline thứ hai.

```ts
interface AgentShot {
  id: string
  start: number; end: number            // giây
  viewerSees: string                    // câu người dùng duyệt
  framing: 'close' | 'medium' | 'wide'  // một tỉ lệ mỗi khung
  subjects: { name: string; box: [x: number, y: number, w: number, h: number] }[] // 0..1
  layers: string[]                      // sau → trước
  contacts: string[]                    // "tay phải chạm điện thoại"
  beats: { at: number; word?: string; action: string }[]
  allowedText: string[]                 // rỗng = không chữ
  avoid: string[]
}
```

Luồng, dùng lại các phase đang có:

```text
intake → story → scene-plan (sinh shots, người dùng duyệt)
→ mỗi shot: source-edit → preflight → capture → review (tối đa 3 vòng) → shot sau
```

**Người chấm** là phiên mới, không thấy lời báo của người vẽ. Nó tả ảnh trước, rồi mới so với shot. Lỗi trả về theo `AgentReviewFinding`: giây, thấy gì, sửa thế nào. Sau 3 vòng thì dừng và đưa người dùng quyết định.

Model không nhận ảnh thì không được chấm. Phải báo rõ, không âm thầm bỏ qua.

## Các bước

### 1. Thử bằng tài liệu, chưa đổi mã

Thêm mẫu shot và sáu câu hỏi duyệt vào `docs/skills/orbital-compose.md` và `docs/skills/orbital-capture.md`. Chạy bộ đo bên dưới, so với cách hiện tại.

**Cổng:** chỉ sang bước 2 nếu bộ đo tốt hơn rõ.

### 2. Bảng shot trong manifest

Thêm type, kiểm hợp lệ và test trong `agent-runtime`. Kiểm: giây tăng dần, nằm trong cảnh; khung chủ thể nằm trong 0..1; tên trong `layers` có thật. Manifest cũ không có `shots` vẫn đọc được.

### 3. Duyệt trong chat

Hiện bảng shot cho phim mới. Người dùng sửa, duyệt, xem shot mẫu. Yêu cầu sửa nhỏ đi thẳng, không qua bảng. Mặc định `none` của Video setup vẫn gửi lời nhắc nguyên văn.

### 4. Vòng chấm độc lập

Nối `capture` với phiên chấm và hiện lỗi theo shot trong chat. CLI và MCP dùng cùng báo cáo.

## Bộ đo

Mười ý bằng lời thường, cố định trước khi thử: 4 cảnh có người và tay chạm vật, 2 chuyển cảnh, 2 cảnh theo lời đọc, 2 đồ họa chữ. Chạy mỗi ý bằng cách cũ và cách mới, cùng model, cùng mức suy luận. Người dùng chấm mà không biết bản nào là bản nào.

| Đo | Mục tiêu đề xuất |
|---|---|
| Đúng ý ngay lần xem đầu | ít nhất 7/10 và hơn cách cũ |
| Lỗi nặng lọt qua người chấm | tối đa 1/10 |
| Số lần người dùng phải nói lại | ít hơn cách cũ |
| Chữ thừa trên hình | 0 |
| Token và thời gian mỗi shot | ghi lại; chưa đặt ngưỡng |

## Rủi ro

- **Tọa độ không đủ.** Lỗi tay và che lớp vẫn còn khi đã có tọa độ. Cần thêm mẫu dựng sẵn cho tay, dáng người và vật cầm; đo ở bước 1 trước khi làm thư viện.
- **Bảng shot làm chậm việc nhỏ.** Chỉ bật cho phim mới hoặc cảnh mới.
- **Người chấm cũng sai.** Người dùng luôn là người quyết định cuối.
- **Riêng tư và chi phí.** `transcribe` tải âm thanh lên. Dùng giây có sẵn trong dự án trước; không có thì hỏi người dùng.

## Chưa làm trong kế hoạch này

Trình kéo thả tọa độ, tự chọn model, huấn luyện model, chấm điểm thẩm mỹ tự động.

## Cần người dùng quyết

1. Duyệt mọi shot, hay chỉ duyệt bảng và một shot mẫu? Đề xuất: bảng và một shot mẫu.
2. Người chấm dùng cùng model hay model khác? Đề xuất: thử cả hai ở bước 1.
3. Mục tiêu 7/10 đã hợp lý chưa?

Liên quan: [ORBITAL-AI-AGENT-ARCHITECTURE.md](ORBITAL-AI-AGENT-ARCHITECTURE.md), [ORBITAL-AGENT-HARNESS.md](ORBITAL-AGENT-HARNESS.md).
