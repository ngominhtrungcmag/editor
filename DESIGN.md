# Thiết kế giao diện

Skill evon:ui-ux đọc file này trước khi dựng. Sửa tay được; file trái với code thì code thắng.

## Sản phẩm
- App dựng video có agent viết và sửa source, kết quả sửa tiếp được trên canvas.
- Dùng trên máy tính. Cột chat hẹp nhất 340px.

## Phong cách
- Màu, font, bo góc theo token trong `apps/web/src/index.css`. Component có sẵn ở `apps/web/src/components/ui`.
- Mục đang chọn: `bg-tertiary text-tertiary-foreground`. Rê chuột: `bg-secondary-hover`.

## Người dùng dặn
- Thiết lập video là lựa chọn thêm, nằm trên ô nhập, tắt được để gửi prompt thuần.

## Màn đã dựng
- Settings → General, Local speech (C): công tắc và ô Model. Mở ô để chọn hoặc gỡ model trong `Installed`, cài thêm từ `Available to download` (6 Whisper, 2 TinyASR Việt/Anh). Khi đóng ô vẫn thấy tiến độ tải, Cancel và lỗi. Chỉ bật khi có engine và model đã cài hoặc model qua `ORBITAL_ASR_MODEL`; tắt được trừ lúc đang lưu.
- Settings → General, Film harness: một công tắc mặc định bật; tắt thì ẩn tab Film và hai công cụ, giữ phim đã làm.
- Chat và Trang chủ, Video setup: một chip trên ô nhập, bấm mở bảng thiết lập. Mặc định tắt; mở bảng chưa bật, chọn một mục mới bật.
- Chat và Trang chủ, Enhance prompt: nút icon cạnh nút thêm file. Kết quả thay bản nháp, có Undo, không tự gửi.
- Tab Blender (cạnh Assets và Chat): danh sách cảnh 3D, bấm vào ra chi tiết. Mỗi lúc chỉ một nút chính ở chân cột: Render quick preview, Render final, Add to timeline.
  - Luồng: Set up → mô tả cảnh → agent viết ngay trong tab → xem nháp → render bản cuối → đưa vào timeline.
  - Ô soạn là `Composer` của tab Chat (chọn model, mức suy nghĩ, Enhance, Stop). Mỗi cảnh một cuộc chat riêng, đổi qua lại bằng "Shot" và "Agent" ở đầu cảnh.
  - Màn đơn giản không hiện đường dẫn, log hay lệnh; log nằm sau nút Show log.
  - Đưa lại vào timeline thì thêm bản mới (`-v2`), không ghi đè.
- Settings → MCP & CLI, Chat agents (ACP): Phương án A — khối `Installed` (Built-in / ACP / Custom, trạng thái, Switch, menu `⋮`), khối `Available from ACP Registry` (tìm kiếm + lưới 2 cột + nút Install + link `Powered by ACP` và `Edit acp.json`), và modal `Add custom ACP agent` (`Form` / `acp.json` + `Test connection`).
