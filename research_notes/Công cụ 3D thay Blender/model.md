# Sáu repo dựng 3D bằng mã, chạy không cần Blender

## Công cụ nào gần Sculta nhất cho tác nhân AI?

### Takeaway
Ưu tiên [Three Live](https://github.com/google/three-live) nếu agent cần MCP để xem và sửa cảnh rồi xuất GLB. Chọn [badCAD](https://github.com/wrongbad/badcad) nếu một thiết kế phải có cả GLB để xem và STEP cho CAD. [Sculta](https://github.com/wrong-nebula/sculta#readme) đã xuất được cả hai; điểm cần so là cách kiểm tra mô hình và loại hình học.

### Cited Findings
- **google/three-live** — [v2.2.2](https://github.com/google/three-live/releases/tag/v2.2.2), [Apache-2.0](https://github.com/google/three-live/blob/main/LICENSE). Agent viết Three.js; CLI/MCP chạy headless, kiểm tra hình ảnh, vùng bao và chồng lấn, xuất GLB/USDZ không cần GPU. [README và hướng dẫn chọn công cụ](https://github.com/google/three-live#readme).
- **wrongbad/badcad** — [v0.2.2](https://github.com/wrongbad/badcad/releases/tag/v0.2.2), [MIT](https://github.com/wrongbad/badcad/blob/main/pyproject.toml#L10). [Skill cho agent](https://github.com/wrongbad/badcad/blob/main/plugin/skills/badcad/SKILL.md) hướng dẫn viết Python, đo và xem ảnh. `Scene.glb()` xuất cả cụm; dùng OpenCascade để xuất STEP. Backend Manifold phù hợp thử nhanh nhưng một số phép dựng chỉ có ở backend này. [Hai backend và ví dụ](https://github.com/wrongbad/badcad#two-engines).
- **Fantety/FanShape** — [v0.4.0](https://github.com/Fantety/FanShape/releases/tag/v0.4.0), [MIT](https://github.com/Fantety/FanShape/blob/master/LICENSE), [điều khoản OCCT riêng](https://github.com/Fantety/FanShape/blob/master/licenses/README.md). CLI nhận tệp `.iforge`, thay tham số, xuất STEP/BREP/STL/PNG và đọc lại STEP để đo; có kiểm tra tiếp xúc và khe hở. [Ví dụ CLI](https://github.com/Fantety/FanShape#readme). Repo mới tạo 18/12/2026 theo [metadata GitHub](https://api.github.com/repos/Fantety/FanShape).

### Inferences
- Với badCAD, nên chạy OpenCascade từ đầu nếu cần STEP để tránh phải sửa thao tác chỉ hỗ trợ Manifold. FanShape đáng thử khi cần kiểm tra lắp ghép, nhưng lịch sử công khai còn ngắn. [badCAD](https://github.com/wrongbad/badcad#two-engines) · [FanShape](https://github.com/Fantety/FanShape#readme).

### Gaps
- Chưa xác nhận xuất STEP từ Three Live, GLB hoặc máy chủ MCP hoạt động từ FanShape. [Mô tả repo FanShape](https://github.com/Fantety/FanShape) nhắc MCP nhưng [tài liệu agent](https://github.com/Fantety/FanShape/blob/master/docs/Agent.md) chưa cho thấy cách chạy.

## Nên dùng thư viện nào để tự động hóa CAD và xử lý mesh?

### Takeaway
Chọn [CadQuery](https://github.com/CadQuery/cadquery) làm mốc so sánh cho CAD Python; [build123d](https://github.com/gumyr/build123d) là lựa chọn khác nếu thích cú pháp đại số hoặc khối dựng hình. Dùng [Trimesh](https://github.com/mikedh/trimesh) để kiểm tra mesh đầu ra.

### Cited Findings
- **CadQuery/cadquery** — [v2.8.0](https://github.com/CadQuery/cadquery/releases/tag/v2.8.0), [Apache-2.0, Python tham số và STEP](https://github.com/CadQuery/cadquery#readme). `exportGLTF` cho cụm lắp ráp hỗ trợ glTF nhị phân (GLB), chuyển trục Z-up sang Y-up. [Mã xuất](https://github.com/CadQuery/cadquery/blob/master/cadquery/occ_impl/exporters/assembly.py#L438-L470).
- **gumyr/build123d** — [v0.15.0](https://github.com/gumyr/build123d/releases/tag/v0.15.0), [Apache-2.0, API Python và `export_step`](https://github.com/gumyr/build123d#readme). Khi xuất GLB phải đặt `export_gltf(..., binary=True)` vì mặc định là `False`. [Mã xuất](https://github.com/gumyr/build123d/blob/main/src/build123d/exporters3d.py#L333-L396).
- **mikedh/trimesh** — [5.2.6](https://github.com/mikedh/trimesh/releases/tag/5.2.6), [MIT](https://api.github.com/repos/mikedh/trimesh/license). Python đọc/ghi GLB, kiểm tra `is_watertight`, thể tích và kích thước. Tác giả khuyên cố định phiên bản vì API có thể đổi. [README](https://github.com/mikedh/trimesh#readme).

### Inferences
- Với chi tiết cơ khí, giữ mã Python và STEP làm bản gốc, xuất thêm GLB để xem. Kiểm tra kích thước, hướng trục và độ kín sau khi xuất bằng Trimesh; riêng kiểm tra độ kín không chứng minh chi tiết đúng dung sai. [CadQuery](https://github.com/CadQuery/cadquery/blob/master/cadquery/occ_impl/exporters/assembly.py#L438-L470) · [Trimesh](https://github.com/mikedh/trimesh#readme).

### Gaps
- Khảo sát GitHub ngày 01/01/2027, không cài hay chạy thử. Phiên bản là mốc phát hành; mã trên nhánh chính có thể mới hơn. Chưa xác nhận xuất STEP từ Trimesh, đo tốc độ, kiểm tra độ chính xác khi đọc lại tệp hoặc rà giấy phép toàn bộ phụ thuộc.
