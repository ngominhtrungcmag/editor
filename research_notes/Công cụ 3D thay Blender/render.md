# Năm công cụ cho motion graphics 3D với tài sản Sculta

## Chọn gì cho Electron?

### Takeaway
Ưu tiên **Three.js** cho cả xem trước và xuất khung hình. Dùng [GLB do Sculta xuất](https://github.com/wrong-nebula/sculta#readme) làm đầu vào; với sản phẩm cơ khí, thử chuyển động camera và từng chi tiết trước khi làm rig.

### Cited Findings
- **Three.js** ([MIT](https://github.com/mrdoob/three.js/blob/dev/LICENSE)): [GLTFLoader](https://github.com/mrdoob/three.js/blob/dev/examples/jsm/loaders/GLTFLoader.js) đọc GLB, skeleton, morph, clip và đèn `KHR_lights_punctual`. [AnimationMixer.setTime](https://threejs.org/docs/pages/AnimationMixer.html) đặt thời điểm theo giây; [readRenderTargetPixelsAsync](https://threejs.org/docs/pages/WebGLRenderer.html) đọc pixel từ bộ đệm render.
- [Electron offscreen](https://www.electronjs.org/docs/latest/tutorial/offscreen-rendering) cho phép lấy bitmap hoặc texture GPU từ cửa sổ ẩn. Đây là cơ chế chạy trong Electron; xuất chuỗi PNG cần thêm mã điều phối và mã hóa ảnh.

### Inferences
- Cho timeline điều khiển `t = số_thứ_tự_frame / fps`, cập nhật clip, camera và đèn, render rồi đọc pixel. Dùng cùng cảnh và renderer để giảm sai khác giữa preview và export. [API thời gian](https://threejs.org/docs/pages/AnimationMixer.html) · [API render](https://threejs.org/docs/pages/WebGLRenderer.html)

### Gaps
- Chưa thử GLB thật để kiểm tra tên node, điểm xoay, vật liệu và khả năng tách chi tiết. Chưa đo tốc độ đọc pixel hoặc xác minh chạy trên máy không có màn hình/GPU.

## Render độc lập hoặc chạy theo lô bằng gì?

### Takeaway
Chọn **Godot** khi cần GUI để dàn cảnh và xuất cả đoạn phim. Thử **Jolteon** khi cần CLI headless dựng ảnh sản phẩm với ánh sáng HDR.

### Cited Findings
- **Godot** ([MIT](https://github.com/godotengine/godot/blob/master/LICENSE.txt)): [nhập GLB, skeleton, animation, vật liệu PBR](https://github.com/godotengine/godot-docs/blob/master/tutorials/assets_pipeline/importing_3d_scenes/available_formats.rst); [bộ đọc đèn và skin](https://github.com/godotengine/godot/blob/master/modules/gltf/gltf_document.cpp). [Movie Maker](https://github.com/godotengine/godot-docs/blob/master/tutorials/animation/creating_movies.rst) hỗ trợ `--write-movie shot.png --fixed-fps 30` để ghi chuỗi PNG và WAV từ dự án. [CLI](https://github.com/godotengine/godot-docs/blob/master/tutorials/editor/command_line_tutorial.rst) mô tả `--headless` riêng, không bảo đảm xuất được hình 3D ở chế độ này.
- **Jolteon** ([MIT](https://github.com/wrong-nebula/jolteon)): [README và lệnh mẫu](https://github.com/wrong-nebula/jolteon#readme) nhận GLB, hỗ trợ HDR IBL, path tracing, PNG/EXR và `eval-worker` tái sử dụng thiết bị Vulkan cho nhiều ảnh độc lập.

### Inferences
- Với [Godot Movie Maker](https://github.com/godotengine/godot-docs/blob/master/tutorials/animation/creating_movies.rst), chuẩn bị cảnh có camera và animation tự chạy, giữ renderer đồ họa hoạt động. Với [Jolteon](https://github.com/wrong-nebula/jolteon#readme), thử gửi từng góc camera qua worker trước khi dùng cho cả shot.

### Gaps
- Chưa xác minh Jolteon chọn được clip, lấy mẫu skin/morph tại thời điểm bất kỳ hay xuất trực tiếp cả chuỗi frame. Chưa thử Movie Maker trên máy chủ không có display.

## Dựng hình bằng GUI và bổ sung rig thế nào?

### Takeaway
Chọn **Blockbench** để dựng tay mô hình low-poly. Nếu muốn tự động hóa rig, thử **BoneDry** với một mẫu nhỏ rồi kiểm tra GLB trong Three.js.

### Cited Findings
- **Blockbench** ([GPL-3.0](https://github.com/JannisX11/blockbench)): [GUI dựng mesh, vẽ texture và tạo animation](https://www.blockbench.net/). Mã xuất có [track xương và lấy mẫu IK](https://github.com/JannisX11/blockbench/blob/master/js/formats/standards/gltf.js#L4-L165), [skinned mesh](https://github.com/JannisX11/blockbench/blob/master/js/formats/standards/gltf.js#L167-L268) và [tùy chọn GLB nhị phân](https://github.com/JannisX11/blockbench/blob/master/js/formats/standards/gltf.js#L516-L627).
- **BoneDry** ([MIT](https://github.com/wrong-nebula/bonedry)): [tài liệu dự án](https://github.com/wrong-nebula/bonedry#readme) mô tả IK, skinning, retarget clip GLB, xuất morph animation GLB và tạo ảnh kiểm tra 8 khung bằng CPU. Dự án đề xuất Jolteon cho ánh sáng và render.

### Inferences
- Giữ [Blockbench](https://github.com/JannisX11/blockbench) như ứng dụng riêng để tạo tài sản mới; dùng [BoneDry](https://github.com/wrong-nebula/bonedry#readme) khi cần khớp hoặc biến dạng. Chuyển GLB sang renderer đã chọn để bố trí đèn và xuất phim.

### Gaps
- Chưa tìm được bằng chứng Blockbench nhập lại GLB Sculta mà giữ nguyên PBR, rig và phân cấp, hoặc có CLI headless xuất phim. Chưa kiểm chứng BoneDry tự gắn xương cho GLB Sculta bất kỳ. Nghiên cứu chỉ đối chiếu tài liệu và mã nguồn, không cài đặt hay chạy benchmark.
