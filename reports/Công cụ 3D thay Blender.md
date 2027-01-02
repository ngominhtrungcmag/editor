# Thay Blender ở khâu nào?

**Nên thử [Sculta](https://github.com/wrong-nebula/sculta) để AI dựng đồ vật theo kích thước, rồi dùng [Three.js](https://github.com/mrdoob/three.js) để làm chuyển động và kết xuất cảnh sản phẩm.** Đây là hướng phù hợp cho cảnh xoay sản phẩm, mở nắp hoặc tách cụm linh kiện. Nếu đầu ra chính là bản vẽ hình học 3D dạng STEP để chuyển cho xưởng, ưu tiên [CadQuery](https://github.com/CadQuery/cadquery). Giữ Blender cho điêu khắc hữu cơ, chỉnh hệ xương phức tạp hoặc dự án cần đọc và ghi `.blend` ([phạm vi Sculta](https://github.com/wrong-nebula/sculta/blob/main/docs/reference/language-and-formats.md#blender-interoperability-and-companion-boundaries)). Đánh giá ngày 01/01/2027 dựa trên tài liệu và mã nguồn GitHub; chưa chạy thử độc lập.

## Sculta mạnh nhất khi AI có thể đo lại kết quả

Qua CLI, MCP hoặc JS/WASM, AI có thể viết lệnh tạo khối, khoét lỗ, vát cạnh, kiểm tra độ kín và khoảng hở, rồi xem ảnh từ bốn góc. Nên lưu mã Sculta-Pipe làm bản gốc và cố định **v0.6.0**. Bản này chuyển sang MIT và sửa lỗi hở cạnh khi xuất GLB, nhưng thay đổi cách trải UV tự động và vẫn từ chối một số phép nối tấm mỏng nghiêng ở chế độ kiểm tra nghiêm ngặt ([README](https://github.com/wrong-nebula/sculta#readme), [ghi chú phát hành](https://github.com/wrong-nebula/sculta/releases/tag/v0.6.0)).

Trong tối đa ba lượt, Sculta đạt **64/67** trường hợp dựng hình, so với **53/67** khi AI viết Python cho Blender (`bpy`). Nhóm phát triển đã tinh chỉnh ngôn ngữ trên chính sáu bài thử và chưa chạy lại toàn bộ trên v0.6.0. Kết quả chỉ phản ánh khả năng dựng đúng hình học; chưa có cơ sở kết luận phim đẹp hơn hay kết xuất nhanh hơn ([phương pháp và số liệu](https://github.com/wrong-nebula/sculta/blob/36d0cfe89252ebdfd3bd8918f3783af2e897d275/docs/BENCHMARKS.md)).

## Chọn công cụ theo đầu ra cần bàn giao

| Nhu cầu | Repo nên thử | Điều kiện quyết định |
|---|---|---|
| AI dựng chi tiết tĩnh theo số đo | [Sculta](https://github.com/wrong-nebula/sculta) | Xuất cả cụm bằng `--scene`. STEP từ lưới nhập hoặc đã biến dạng có thể chỉ gồm các mặt phẳng ghép. |
| AI sửa cả cảnh và xem kết quả qua MCP | [Three Live](https://github.com/google/three-live) | Kiểm tra vùng bao, chồng lấn và xuất GLB/USDZ; chưa xác nhận STEP. |
| Dùng Python tạo STEP và GLB | [CadQuery](https://github.com/CadQuery/cadquery), [badCAD](https://github.com/wrongbad/badcad#two-engines) | Dùng CadQuery làm mốc so sánh. Với badCAD, chọn OpenCascade ngay từ đầu nếu cần STEP. |
| Dựng tay nhân vật ít đa giác | [Blockbench](https://github.com/JannisX11/blockbench) | Có công cụ vẽ texture và diễn hoạt. Chưa xác minh khả năng giữ nguyên vật liệu khi nhập lại GLB Sculta. |
| Thêm xương hoặc chuyển động cho nhân vật | [BoneDry](https://github.com/wrong-nebula/bonedry) | Thử chuyển clip giữa hai bộ xương trước; chưa xác minh tự gắn xương cho mô hình Sculta bất kỳ. |
| Dàn cảnh bằng giao diện và xuất phim | [Godot](https://github.com/godotengine/godot) | [Movie Maker](https://github.com/godotengine/godot-docs/blob/master/tutorials/animation/creating_movies.rst) ghi chuỗi PNG và WAV. Cần thử riêng trên máy không có màn hình. |
| Kết xuất ảnh sản phẩm với ánh sáng HDR | [Jolteon](https://github.com/wrong-nebula/jolteon) | Hỗ trợ path tracing, PNG/EXR; chưa xác minh khả năng lấy mẫu chuyển động theo từng khung hình. |

## Với Orbital, chuyển GLB một chiều trước khi diễn hoạt

**Hoàn tất hình học trong Sculta trước khi thêm xương, đèn và chuyển động.** Khi nhập rồi xuất lại GLB, Sculta làm mất xương, trọng số biến dạng, morph, clip, camera, đèn và một số bản đồ vật liệu. Ghi FBX hoặc đọc/ghi `.blend` vẫn cần Blender cục bộ ([bảng định dạng](https://github.com/wrong-nebula/sculta/blob/main/docs/reference/language-and-formats.md#export-and-import-formats)).

Hướng tích hợp đề xuất: nạp GLB bằng [GLTFLoader](https://github.com/mrdoob/three.js/blob/dev/examples/jsm/loaders/GLTFLoader.js), cho timeline Orbital điều khiển camera và từng bộ phận tại `t = chỉ số khung hình / fps`. Dùng chung cảnh Three.js cho xem trước và xuất phim. Cần viết thêm phần đọc điểm ảnh và mã hóa ảnh ([AnimationMixer](https://threejs.org/docs/pages/AnimationMixer.html), [WebGLRenderer](https://threejs.org/docs/pages/WebGLRenderer.html)).

## Ba bài thử trước khi bỏ Blender

**Hình học:** Dựng cùng một hộp có nắp, bản lề và lỗ vít bằng Sculta và CadQuery. Đọc lại STEP để đo đường kính, khe hở và kiểm tra mặt trụ. Dùng [Trimesh](https://github.com/mikedh/trimesh) kiểm tra kích thước, hướng trục và độ kín từng khối trong GLB. Đối chiếu với dung sai bản thiết kế.

**Chuyển động:** Xuất cả cụm, mở nắp 90° và quay camera trong 5 giây ở 30 fps. Kiểm tra đủ 150 khung, đúng tâm quay, không mất chi tiết và vật liệu khớp giữa bản xem trước với phim xuất.

**Chi phí:** Dùng ba mẫu mới, cùng máy và cùng giới hạn số lượt sửa. So với `bpy` về tỷ lệ đạt, thời gian khởi động, thời gian dựng lại, thời gian xuất phim và số phút chỉnh tay.

## Kết luận

Chỉ bỏ Blender cho loại cảnh vượt qua cả ba bài thử. Nếu hình học đạt nhưng nắp quay sai hoặc vật liệu thay đổi, hãy kiểm tra bước chuyển GLB trước khi thay công cụ dựng hình.
