# Spec: Orbital Project File — V1

## Objective

Cho phép Orbital Studio mở project bằng một file duy nhất, tương tự Visual
Studio, Photoshop hoặc Premiere, trong khi vẫn giữ source và assets ở thư mục
project hiện tại.

File mặc định có đuôi `.orbital`, ví dụ `MyVideo.orbital`, là một descriptor nhỏ
trỏ tới thư mục project. Khi người dùng mở file này, app resolve thư mục được
khai báo rồi sử dụng toàn bộ project hiện tại như trước.

## User flows

- **File > Open** mở file `.orbital` bằng native file picker.
- Double-click file `.orbital` trong Finder/Explorer mở project đó trong Orbital
  Studio; nếu app đang chạy thì dùng instance hiện tại.
- Kéo file `.orbital` vào cửa sổ app mở project đó.
- Mở một folder project cũ vẫn hoạt động và tự tạo descriptor `.orbital` cạnh
  folder để lần sau người dùng có thể mở bằng file.
- Recent projects tiếp tục được lưu theo project folder và không bị phá vỡ bởi
  descriptor.

## Descriptor format

`.orbital` là JSON UTF-8, có schema version để dễ nâng cấp:

```json
{
  "version": 1,
  "projectPath": "./MyVideo"
}
```

- `projectPath` là đường dẫn tương đối tính từ thư mục chứa file descriptor.
- Đường dẫn tuyệt đối được chấp nhận để hỗ trợ file được tạo thủ công, nhưng
  descriptor mới do app tạo sẽ dùng đường dẫn tương đối khi có thể.
- App phải kiểm tra JSON, `version`, đường dẫn và project folder trước khi mở.
- File descriptor không chứa source, media, credential hoặc dữ liệu nhạy cảm.

## Compatibility

- Folder project là source of truth trong V1.
- `initProject`/mở folder hiện tại không đổi semantics; sau khi resolve thành
  công, app tạo descriptor nếu chưa có.
- Nếu descriptor bị thiếu, sai JSON, sai version hoặc trỏ tới folder không tồn
  tại, app hiển thị lỗi có thể hiểu được và không thay đổi project đang mở.
- Không đổi profile giữa Stable và Beta.

## Commands

- Focused tests: `npm run test --workspace=@orbital/desktop`
- Type check: `npm run check --workspaces --if-present`
- Lint: `npm run lint`
- Build: `npm run build:desktop`

## Project structure

- `apps/desktop/src/projects.ts`: descriptor format, read/write/resolve và
  native file picker.
- `apps/desktop/src/projects.*.test.ts`: unit tests cho descriptor và migration
  từ folder.
- `apps/desktop/src/main.ts`: file association, startup arguments, single
  instance và drag/drop bridge.
- `apps/desktop/src/menu.ts`: native File > Open command.
- `apps/desktop/forge.config.ts`: đăng ký `.orbital` file association cho Beta
  và Stable với metadata riêng của từng channel.
- `packages/desktop-host/src/main-channels.ts`: typed IPC contract.
- `apps/web/src/projects/host.ts`: renderer-side open-file command.
- `apps/web/src/components/sidebar-left/project-menu/file-menu.tsx`: menu item
  và keyboard shortcut.
- `apps/web/src/app.tsx`: nhận file được kéo vào cửa sổ.

## Code style

- Giữ logic filesystem ở main process; renderer chỉ gọi typed `mainBridge`.
- Dùng helper nhỏ, pure cho parse/resolve descriptor để test không cần Electron.
- Không thêm dependency mới.
- Giữ message tiếng Anh theo convention hiện tại của app.

## Testing strategy

- Unit tests cho parse descriptor hợp lệ, JSON lỗi, version không hỗ trợ, path
  tương đối, path tuyệt đối và missing target.
- Integration tests cho mở folder cũ tạo descriptor đúng một lần, không ghi đè
  descriptor người dùng đã sửa, và mở descriptor trả về đúng `ProjectInfo`.
- Tests cho argument routing: startup/second instance chỉ nhận `.orbital`, không
  coi các cờ Electron là project path.
- Chạy type check, lint và desktop build sau focused tests.
- Kiểm tra thủ công trên macOS dev build: File > Open, double-click/launch với
  `.orbital`, kéo thả vào cửa sổ, mở project cũ và lỗi descriptor.

## Boundaries

- **Always:** giữ compatibility với folder project, validate input ở main
  process, giữ Beta/Stable isolation, không log nội dung descriptor nhạy cảm.
- **Ask first:** thay đổi format descriptor sau V1, đóng gói source/assets vào
  một file duy nhất, hoặc thay đổi schema package.json của project.
- **Never:** tự động di chuyển source/assets, ghi đè descriptor của người dùng,
  mở đường dẫn ngoài descriptor mà không kiểm tra, hoặc dùng profile Stable cho
  Beta.

## Success criteria

- [x] `.orbital` mới mở đúng project từ File > Open.
- [x] Mở `.orbital` qua Launch Services trên macOS hoặc command line đưa project
  vào instance Orbital đang chạy.
- [ ] Kiểm tra double-click trong Explorer trên máy Windows sau khi cài đặt.
- [x] Kéo `.orbital` vào cửa sổ mở đúng project.
- [x] Mở folder project cũ tạo descriptor và vẫn mở đúng project.
- [x] Descriptor lỗi không làm mất project đang mở và hiển thị lỗi rõ ràng.
- [x] Recent projects, `orbital open <folder>` và Beta/Stable channel boundary
  vẫn hoạt động.
- [x] Focused tests, type check, lint và desktop build đều pass.

## Out of scope (Deferred)

- Đóng gói source/assets vào trong `.orbital`.
- Nhiều composition hoặc nhiều folder source trong một descriptor.
- Đồng bộ descriptor với cloud hoặc lưu security-scoped bookmark cho Mac App
  Store sandbox.
- Tự động chuyển đổi các project format khác.

## Open questions

- Không còn câu hỏi cho V1 sau các lựa chọn của người dùng: descriptor là file
  `.orbital` trỏ tới folder, hỗ trợ cả ba cách mở, và project folder cũ tự tạo
  descriptor.
