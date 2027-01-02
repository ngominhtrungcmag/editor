# Sculta — agent có thể thay Blender ở khâu nào? (01/01/2027)

## Dựng hình và phát hành

### Takeaway
Sculta phù hợp để agent tự dựng và kiểm tra chi tiết tĩnh theo kích thước, nhất là đồ vật cơ khí. [Phạm vi do dự án công bố](https://github.com/wrong-nebula/sculta/blob/36d0cfe89252ebdfd3bd8918f3783af2e897d275/docs/reference/language-and-formats.md#blender-interoperability-and-companion-boundaries).

### Cited Findings
- Có CLI, MCP và JS/WASM. Sculta-Pipe hỗ trợ khối cơ bản, hợp/cắt/giao, vát cạnh, tạo vỏ, mảng, vật liệu, UV; kiểm tra độ kín và khoảng hở, tự hoàn tác khi vi phạm điều kiện. [README](https://github.com/wrong-nebula/sculta#connect-your-ai-agent) · [Đặc tả](https://github.com/wrong-nebula/sculta/blob/main/docs/reference/language-and-formats.md)
- Bản mới nhất khi tra cứu: [v0.6.0, 28/12/2026](https://github.com/wrong-nebula/sculta/releases/tag/v0.6.0), chuyển từ GPL sang MIT từ bản này; sửa lỗi hở cạnh GLB và tính lặp lại của `hull`/`imprint`. UV tự động thay đổi, có thể phải bake lại. Chế độ strict vẫn từ chối một số phép nối tấm mỏng nghiêng và cắt trụ–cầu cùng bán kính.

### Inferences
- Nên lưu script làm nguồn, ghim phiên bản và kiểm tra lại UV khi nâng cấp. [Ghi chú nâng cấp](https://github.com/wrong-nebula/sculta/releases/tag/v0.6.0)

### Gaps
- Chỉ đối chiếu tài liệu và mã nguồn GitHub; không cài hay chạy thử.

## Animation, render và trao đổi tệp

### Takeaway
Có thể bỏ Blender ở bước tạo mesh và ảnh kiểm tra. Vẫn cần công cụ khác cho rig, keyframe, điêu khắc hữu cơ, bake texture và render cuối bằng path tracing. [Ranh giới tính năng](https://github.com/wrong-nebula/sculta/blob/main/docs/reference/language-and-formats.md#blender-interoperability-and-companion-boundaries)

### Cited Findings
- Renderer Rust chạy CPU, dùng Z-buffer, PBR GGX, phản xạ studio và bóng tiếp xúc; mặc định xuất PNG bốn góc cho agent kiểm tra. [Mã renderer](https://github.com/wrong-nebula/sculta/blob/36d0cfe89252ebdfd3bd8918f3783af2e897d275/crates/sculta-core/src/render.rs#L1-L7)
- GLB/glTF hỗ trợ nhiều node, pivot, UV và thông số PBR. Khi nhập rồi xuất GLB, mất xương, trọng số skin, morph, animation, camera, đèn và các map normal, metallic-roughness, occlusion. Mặc định chỉ xuất phần vừa sửa; dùng `--scene` cho cả cụm. [Bảng định dạng và thuộc tính](https://github.com/wrong-nebula/sculta/blob/main/docs/reference/language-and-formats.md#export-and-import-formats)
- Có OBJ, STL, 3MF, USDA/USDZ, STEP AP214. STEP có thể dùng mặt phẳng ghép thay cho bề mặt giải tích với mesh nhập hoặc biến dạng; đọc STEP cần `sculta-cad`. Đọc FBX trực tiếp; ghi FBX và đọc/ghi `.blend` cần Blender cục bộ. [Bảng I/O](https://github.com/wrong-nebula/sculta/blob/main/docs/reference/language-and-formats.md#export-and-import-formats) · [README](https://github.com/wrong-nebula/sculta#file-formats)

### Inferences
- Nên chuyển GLB sang Blender trước khi rig và hoàn thiện vật liệu; tránh đưa cảnh đã làm animation qua Sculta. [Đặc tả GLB](https://github.com/wrong-nebula/sculta/blob/main/docs/reference/language-and-formats.md#export-and-import-formats)

### Gaps
- Chưa kiểm chứng chất lượng các công cụ đồng hành [BoneDry và Jolteon](https://github.com/wrong-nebula/sculta#documentation).

## Benchmark có chứng minh thay được Blender?

### Takeaway
Số liệu tự công bố ủng hộ Sculta cho bài dựng mesh có kích thước chính xác; không đo chất lượng phim, animation hay render cuối. [Báo cáo gốc](https://github.com/wrong-nebula/sculta/blob/36d0cfe89252ebdfd3bd8918f3783af2e897d275/docs/BENCHMARKS.md)

### Cited Findings
- 12 mô hình, 6 bài, 67 cặp vì Mistral chỉ hoàn thành 1 bài. Cộng lại từng dòng: trong tối đa 3 lượt Sculta đạt 64/67 (95,5%), Blender `bpy` 53/67 (79,1%); token đầu ra 84.551 so với 294.661 (tỷ lệ 3,49×). Tổng token API là 171.788 so với 395.846 (2,30×). [Bảng chi tiết](https://github.com/wrong-nebula/sculta/blob/36d0cfe89252ebdfd3bd8918f3783af2e897d275/docs/BENCHMARKS.md#method)
- Đánh giá bằng khoảng cách hình học, IoU thể tích, độ kín và khả năng cắt lớp. Nhóm đã tinh chỉnh ngôn ngữ trên chính các bài thử; số liệu tổng hợp đến v0.5.0, chưa chạy lại trên v0.6.0. [Phương pháp và cảnh báo](https://github.com/wrong-nebula/sculta/blob/main/docs/BENCHMARKS.md) · [Mã chấm](https://github.com/wrong-nebula/sculta/blob/main/bench/verify.py)

### Inferences
- Không ngoại suy mức tăng tốc 77–89× sang render hoặc phiên Blender chạy liên tục: bảng mô tả khởi động nguội, dựng hình và xuất GLB. [Bảng tốc độ](https://github.com/wrong-nebula/sculta/blob/main/docs/BENCHMARKS.md#summary)

### Gaps
- Chưa xác minh độc lập trên bộ đề mới, cùng phần cứng và bản phát hành hiện tại.
