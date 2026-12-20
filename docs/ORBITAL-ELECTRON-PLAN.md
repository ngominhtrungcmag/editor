# Orbital Studio Electron development plan

## Mục tiêu

Xây dựng Orbital Studio thành một video editor local-first, source-first và agent-first.

Luồng sản phẩm chính là:

```text
ý tưởng hoặc footage
  → agent lập kế hoạch
  → project JSX/TSX có thể chỉnh sửa
  → preview và timeline
  → check/capture
  → render MP4
```

Electron là desktop host chính. SolidJS, JSX, runtime ECS, reconciler và encoder hiện tại vẫn là nền tảng của Orbital.

Login là tùy chọn và chỉ phục vụ identity, project sync và settings sync. Google, GitHub và Apple có thể là các OAuth provider. Sản phẩm không có subscription, billing, credits hoặc checkout.

## Nguyên tắc sản phẩm

### Local-first

- Không login vẫn mở, chỉnh sửa, preview, capture và render project local.
- Mất mạng không chặn việc chỉnh sửa.
- Credential, API key và token chỉ lưu trên máy qua Electron `safeStorage`.
- Sync là lớp bổ sung, không phải điều kiện để dùng editor.

### Source-first

- Project source là dữ liệu gốc.
- Mọi thay đổi từ canvas, timeline hoặc agent phải có thể truy ngược về source.
- Catalog component được cài dưới dạng source editable.
- Output MP4 và preview không trở thành nguồn dữ liệu duy nhất.

### Deterministic rendering

- Animation phụ thuộc composition time và frame index.
- Preview, capture và export dùng chung composition contract.
- Asset chưa sẵn sàng phải tạo trạng thái chờ hoặc lỗi rõ ràng.
- Một project, một frame và một input giống nhau phải tạo output tương đương trong sai số pixel đã định nghĩa.

### Agent-observable

- Mọi thao tác quan trọng có CLI và MCP tương ứng.
- Output của CLI là JSON ổn định, có exit code và lỗi có thể khắc phục.
- Agent luôn có cách kiểm tra cấu trúc, xem frame và xác nhận render.

## Điểm nên học từ HyperFrames

HyperFrames kết hợp editor cho người dùng, CLI, agent skills, browser preview và rendering core trong cùng một workflow. README của dự án mô tả HTML/CSS/JavaScript có thể render thành MP4 deterministic, chạy local hoặc qua coding agent, đồng thời hỗ trợ catalog block và design system dành cho camera. [HyperFrames README](https://github.com/heygen-com/hyperframes)

### 1. Production loop ngắn và có thể tự động hóa

Orbital nên chuẩn hóa một vòng lặp tương tự:

```text
plan → scaffold → inspect → edit → lint/check → preview → capture → render
```

Agent không nên dừng ở bước viết code. Sau mỗi thay đổi hình ảnh, agent cần gọi `check` hoặc `capture`, đọc kết quả, rồi mới kết luận.

### 2. CLI non-interactive làm API chính cho agent

CLI nên hỗ trợ các nhóm lệnh sau:

```text
orbital init
orbital open
orbital preview
orbital context
orbital check
orbital capture
orbital render
orbital history
orbital registry
```

Mỗi lệnh cần có JSON schema, exit code, timeout, cancel và thông báo lỗi có hướng xử lý.

### 3. Seekable animation adapter

HyperFrames cho phép GSAP, CSS, Lottie, Three.js, Anime.js, WAAPI hoặc runtime riêng chạy qua adapter có thể seek theo frame. Orbital nên có interface tương tự cho các animation runtime:

```ts
type FrameAdapter = {
  prepare(): Promise<void>;
  seek(timeSeconds: number): void;
  render(): Promise<void>;
  dispose(): void;
};
```

Các adapter phải dùng composition clock. Wall-clock timer và CSS animation không được điều khiển frame export.

### 4. Catalog component dưới dạng source

Orbital nên có catalog cho:

- lower third
- animated captions
- title card
- logo reveal
- chart và data visualization
- map animation
- transitions
- background shader
- social overlays

`orbital registry add <block>` sẽ chép source vào project để agent và người dùng chỉnh tiếp.

### 5. Design system dành cho video

Từ ý tưởng `frame.md` của HyperFrames, bổ sung tài liệu `docs/brand/FRAME.md` với:

- camera-safe area
- typography scale theo resolution
- motion rules
- caption hierarchy
- contrast và accessibility
- brand color tokens
- transition rules
- quy tắc dùng logo và media

Tài liệu này được đưa vào agent context để agent tạo video nhất quán hơn.

## Điểm nên học từ Remotion

Remotion có các abstraction rõ cho composition, player, renderer, input props, async render readiness và server-side rendering. Player có thể nhúng vào app khác, còn Editor Starter mô tả timeline nhiều track, zoom, selection, keyboard shortcut, asset upload, persistence và undo/redo. [Remotion Player](https://www.remotion.dev/docs/player), [Remotion Editor Starter](https://www.remotion.dev/docs/editor-starter), [Remotion Timeline](https://www.remotion.dev/docs/timeline)

### 1. Composition contract

Orbital cần một contract chung cho runtime, player, capture, encoder, CLI và MCP:

```ts
type CompositionDefinition = {
  id: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  inputProps: unknown;
  assets: AssetManifest;
};
```

Contract này cần xác định rõ:

- composition ID
- resolution
- FPS
- duration
- input props
- asset manifest
- font requirements
- metadata động
- error state

### 2. Player dùng chung cho preview và editor

Tạo `CompositionPlayer` dùng chung cho:

- canvas preview
- timeline scrubber
- thumbnail và filmstrip
- capture frame
- render preflight

Player cần expose:

- current frame
- playback state
- duration
- buffering state
- error state
- selected node
- zoom và viewport

### 3. Render lifecycle cho async asset

Remotion dùng `delayRender`, `continueRender` và `cancelRender` để render chờ dữ liệu hoặc dừng bằng lỗi cụ thể. [Remotion delayRender](https://www.remotion.dev/docs/delay-render)

Orbital nên bổ sung contract tương tự:

```ts
const hold = readiness.hold("Loading font");
try {
  await loadFont();
  hold.release();
} catch (error) {
  hold.fail(error);
}
```

Yêu cầu:

- label cho từng barrier
- timeout theo barrier
- retry cho asset có lỗi mạng tạm thời
- cancel render
- không tạo frame đen khi asset chưa sẵn sàng
- preview có buffering state riêng

### 4. Timeline state và command history

Timeline hiện tại nên tiến tới state model có:

- track
- item
- asset reference
- start/end
- sourceIn/sourceOut
- transform
- effects
- selection
- marker
- command history

Mọi thao tác UI và agent cần đi qua command API để có undo/redo, logging và sync revision.

### 5. Input props và parameterized video

Composition nên nhận input props ổn định để agent có thể tạo nhiều phiên bản mà không sửa logic nền:

```json
{
  "title": "Orbital Studio",
  "accent": "#6E56CF",
  "duration": 15,
  "aspectRatio": "9:16"
}
```

CLI cần hỗ trợ `--props` từ JSON file và ghi lại props vào render manifest.

### 6. Render server contract

Remotion tách Node render API, progress, cancel, frame callback và distributed rendering. [Remotion server-side rendering](https://www.remotion.dev/docs/ssr)

Orbital trước mắt giữ local Electron renderer, sau đó có thể mở rộng thành:

- local headless render
- render worker riêng
- Docker render
- CI render
- remote render backend tùy chọn

Không đưa remote render vào critical path của desktop beta.

## Feature mapping và source tham khảo

Bảng này ghi rõ feature nên học, source cần đọc và cách áp dụng vào Orbital. Mục tiêu là học contract và workflow, sau đó triển khai bằng runtime của Orbital.

| Feature cần học | Source tham khảo | Cách áp dụng cho Orbital | Ưu tiên |
| --- | --- | --- | --- |
| Agent production loop | [HyperFrames README](https://github.com/heygen-com/hyperframes#quick-start-for-developers), [HyperFrames skills](https://github.com/heygen-com/hyperframes/tree/main/skills) | Chuẩn hóa `plan → inspect → edit → check → capture → render` trong agent chat, CLI và MCP | P0 |
| CLI non-interactive | [HyperFrames CLI docs](https://hyperframes.heygen.com/introduction), [HyperFrames CLI skill](https://github.com/heygen-com/hyperframes/tree/main/skills) | Thêm `orbital preview`, `check`, `capture`, `render`, `history` với JSON output và exit code ổn định | P0 |
| Source project có thể chỉnh từng phần | [HyperFrames README](https://github.com/heygen-com/hyperframes#how-it-works) | Giữ JSX/TSX là source gốc, đảm bảo agent có thể sửa title, caption, clip và transition riêng lẻ | P0 |
| HTML/CSS/JS adapter | [HyperFrames README](https://github.com/heygen-com/hyperframes#how-it-works) | Tạo `FrameAdapter` cho GSAP, Lottie, Three.js, Anime.js và HTML-in-canvas mà không thay authoring model hiện tại | P1 |
| Deterministic headless render | [HyperFrames README](https://github.com/heygen-com/hyperframes#why-hyperframes), [Remotion SSR](https://www.remotion.dev/docs/ssr) | Tách render clock khỏi preview clock, tạo frame hash và golden capture cho regression | P0 |
| Catalog block source-editable | [HyperFrames catalog](https://hyperframes.heygen.com/catalog), [HyperFrames registry](https://github.com/heygen-com/hyperframes/tree/main/registry) | Tạo `packages/catalog`, hỗ trợ `orbital registry search/add`, chép block source vào project | P2 |
| Camera-oriented design system | [HyperFrames frame.md](https://github.com/heygen-com/hyperframes#frame-md) | Thêm `docs/brand/FRAME.md`, đưa safe area, type scale, motion và caption rules vào agent context | P2 |
| Reverse video thành project editable | [HyperFrames reverse-any-video skill](https://github.com/heygen-com/hyperframes/tree/main/skills) | Thêm workflow phân tích video, tạo scene/clip/caption skeleton và xác minh bằng frame comparison | P3 |
| Player nhúng được | [Remotion Player](https://www.remotion.dev/docs/player) | Xây `CompositionPlayer` dùng chung cho canvas, scrubber, thumbnail, capture và preflight | P1 |
| Composition, Sequence, Track, Marker | [Remotion API overview](https://www.remotion.dev/docs/api) | Chuẩn hóa composition contract, scene timing, track grouping, markers và nested sequence trong runtime | P1 |
| Input props và dynamic metadata | [Remotion API overview](https://www.remotion.dev/docs/api), [dynamic metadata](https://www.remotion.dev/docs/dynamic-metadata) | Cho phép render nhiều phiên bản bằng `--props`, tính duration/resolution từ input trước render | P1 |
| Frame-driven animation | [Remotion API overview](https://www.remotion.dev/docs/api), [CSS animation guidance](https://www.remotion.dev/docs/troubleshooting/css-animations) | Dùng frame index và composition time cho animation, chặn timer/CSS animation trong export path | P0 |
| Async readiness và cancel | [Remotion delayRender](https://www.remotion.dev/docs/delay-render), [Remotion API overview](https://www.remotion.dev/docs/api) | Thêm `hold/release/fail`, timeout, retry, buffering state và cancel render có nguyên nhân | P0 |
| Asset preload | [Remotion Player best practices](https://www.remotion.dev/docs/player#guide), [Remotion API overview](https://www.remotion.dev/docs/api) | Preload font, image, audio và video trước capture, tránh flicker và frame đen | P1 |
| Caption primitives | [Remotion captions API](https://www.remotion.dev/docs/api#remotion-captions) | Chuẩn hóa transcript model, SRT/VTT conversion, word timing và animated caption blocks | P1 |
| Font và text measurement | [Remotion fonts](https://www.remotion.dev/docs/api#remotion-fonts), [layout utils](https://www.remotion.dev/docs/api#remotion-layout-utils) | Preflight font loading, đo text trước render và kiểm tra overflow trên từng resolution | P1 |
| Motion blur và visual effects | [Remotion motion blur](https://www.remotion.dev/docs/api#remotion-motion-blur), [Remotion effects](https://www.remotion.dev/docs/api#remotion-effects) | Đưa motion blur, LUT, light leak và effect preset vào catalog có golden fixture | P2 |
| Timeline editor | [Remotion Editor Starter](https://www.remotion.dev/docs/editor-starter), [Remotion Timeline](https://www.remotion.dev/docs/timeline) | Ưu tiên multi-track, zoom, drag/drop, selection, keyboard shortcut, snapping và persistence | P1 |
| Undo/redo và command history | [Remotion Editor Starter](https://www.remotion.dev/docs/editor-starter) | Cho UI và agent dùng cùng command API, lưu history và tạo sync revision | P1 |
| Agent skill marketplace | [Remotion Agent Skills](https://www.remotion.dev/docs/agents/skills), [HyperFrames skills](https://github.com/heygen-com/hyperframes/tree/main/skills) | Mở rộng `docs/skills` thành bộ skill Orbital có trigger, tool contract, verification và recovery | P0 |
| Render progress, frame callback và backpressure | [Remotion renderFrames](https://www.remotion.dev/docs/renderer/render-frames), [Remotion SSR](https://www.remotion.dev/docs/ssr) | Encoder báo progress theo frame, chờ consumer, cancel được và không nuốt lỗi | P1 |
| Local/CI/distributed render | [HyperFrames render model](https://hyperframes.heygen.com/introduction), [Remotion SSR](https://www.remotion.dev/docs/ssr) | Hoàn thiện local headless trước, sau đó mới mở Docker/CI/remote worker | P3 |

### Các feature nên đưa vào backlog ngay

#### P0

- Composition contract dùng chung cho runtime, player, capture, encoder, CLI và MCP
- Frame clock và deterministic render test
- `orbital check`, `orbital capture`, `orbital render` với JSON contract
- Agent skill `/orbital` và `/orbital-render`
- Readiness barrier cho font, media, async data và WebGPU surface

#### P1

- `CompositionPlayer`
- Multi-track timeline với zoom, selection, marker và snapping
- Input props và dynamic metadata
- Caption model và font preflight
- Undo/redo command log
- Render progress, cancel và retry

#### P2

- Source-editable component registry
- `FRAME.md` và design tokens cho video
- Lower thirds, captions, title cards, transitions, charts và LUT presets
- Agent skills `/orbital-registry`, `/orbital-captions` và `/orbital-debug-render`

#### P3

- Reverse-video workflow
- Local headless render worker
- Docker/CI render
- Optional remote render backend

### Những thứ chỉ lấy ý tưởng

- HyperFrames dùng HTML-native authoring. Orbital giữ JSX vì cần Solid graph, ECS và write-back.
- Remotion dùng React component model. Orbital giữ reconciler hiện tại và chỉ mượn composition/player/timing contract.
- Remotion Editor Starter và Timeline có license riêng. Orbital tự viết implementation dựa trên feature behavior và không chép source.

## AI agent skills và cách làm việc

### Bộ skill chính

Mở rộng `docs/skills` thành các skill có contract rõ:

| Skill | Trách nhiệm |
| --- | --- |
| `/orbital` | Quy trình chung và nguyên tắc render |
| `/orbital-compose` | Tạo composition và markup JSX |
| `/orbital-media` | Probe, grab, filmstrip, waveform và transcript |
| `/orbital-captions` | Tạo, style và kiểm tra captions |
| `/orbital-editor` | Timeline, trims, transforms và write-back |
| `/orbital-check` | Structural check và phát hiện lỗi source |
| `/orbital-capture` | Capture frame và đọc kết quả hình ảnh |
| `/orbital-render` | Preflight, export, progress và cancel |
| `/orbital-registry` | Tìm và cài block source editable |
| `/orbital-debug-render` | Chẩn đoán frame đen, flicker, font và asset lỗi |
| `/orbital-sync` | Project/settings sync và conflict resolution |

Remotion cũng tổ chức skills theo task như create, markup, studio, render, captions, interactivity và multimedia. [Remotion Agent Skills](https://www.remotion.dev/docs/agents/skills)

### Nội dung bắt buộc của mỗi skill

Mỗi skill nên có:

1. Khi nào dùng
2. Input cần hỏi hoặc kiểm tra
3. Lệnh CLI/MCP được phép gọi
4. Schema output cần đọc
5. Quy trình kiểm chứng
6. Các lỗi thường gặp
7. Cách phục hồi
8. Những thao tác cần hỏi người dùng trước

### Quy trình agent chuẩn

```text
1. Đọc project context
2. Đọc DESIGN.md hoặc FRAME.md nếu có
3. Probe media trước khi đặt vào timeline
4. Lập plan ngắn và nêu file sẽ sửa
5. Sửa source project
6. Chạy orbital check
7. Capture các frame đại diện
8. Đọc kết quả bằng vision hoặc diagnostics
9. Sửa các lỗi visual/structural
10. Render khi người dùng yêu cầu
11. Trả summary gồm file đã đổi, output và lỗi chưa xử lý
```

### Guardrails cho agent

- Không xóa hoặc overwrite media trước khi hỏi người dùng.
- Không sửa file ngoài project nếu chưa được cho phép.
- Không đưa API key vào source, log, CLI argument hoặc sync payload.
- Không dùng `Date.now()`, `Math.random()` hoặc timer để quyết định cấu trúc render.
- Không kết luận video đúng chỉ từ compile pass.
- Luôn dùng `check` và `capture` trước khi render dài.
- Khi render lỗi, đọc error và retry theo nguyên nhân thay vì lặp vô hạn.
- Dùng output path rõ ràng và ghi manifest của render.

## Roadmap triển khai

### M0 — Baseline Electron và contract

Phạm vi:

- Giữ Electron là desktop host chính.
- Phân loại các thay đổi dirty hiện tại.
- Chốt composition contract.
- Chốt login optional cho sync.
- Gỡ toàn bộ subscription, billing, credits và checkout khỏi product plan.

Kết quả:

- `CompositionDefinition` được dùng bởi preview/capture/export.
- Có bảng compatibility cho project hiện tại.
- Không làm thêm cutover Tauri/Rust.

### M1 — Deterministic render core

Phạm vi:

- frame clock thống nhất
- readiness barrier
- async asset lifecycle
- cancel, timeout và retry
- frame hash và golden capture

Khu vực chính:

- `/Users/ngominhtrung/sources/github/editor/packages/runtime`
- `/Users/ngominhtrung/sources/github/editor/packages/encoder`
- `/Users/ngominhtrung/sources/github/editor/apps/web/src/context/render.ts`

Acceptance:

- preview, capture và export dùng cùng thời gian composition
- asset chưa load không tạo frame đen
- render có progress và cancel hoạt động

### M2 — Player và timeline editor

Phạm vi:

- `CompositionPlayer`
- timeline multi-track
- zoom, snapping, markers
- selection và keyboard shortcuts
- undo/redo command log
- input props

Acceptance:

- thao tác từ UI và agent tạo cùng command result
- mọi edit quan trọng có thể undo/redo
- timeline state có thể serialize và restore

### M3 — Agent workflow và CLI

Phạm vi:

- `orbital` CLI alias chính
- JSON output contract
- bộ skill Orbital
- project context và render manifest
- check/capture loop trong agent chat

Acceptance:

```text
orbital open
orbital context
orbital check
orbital capture
orbital render
```

chạy được từ shell, MCP và agent chat với cùng schema.

### M4 — Catalog và design system

Phạm vi:

- catalog source-editable
- lower thirds, captions, title cards, transitions và charts
- `FRAME.md`
- template project
- visual regression cho từng block

Acceptance:

- agent tìm được block phù hợp trước khi tự viết từ đầu
- block sau khi cài vẫn chỉnh được bằng source
- mỗi block có preview và fixture render

### M5 — Optional login và sync

Phạm vi:

- Google/GitHub/Apple OAuth
- local-only mode
- settings sync
- project metadata và source sync
- offline queue
- revision/conflict handling

Credential và API key không được sync. Media lớn giữ local ở V1, sync media là phase riêng.

### M6 — Packaging và release

Phạm vi:

- packaged smoke test
- macOS signing/notarization
- Windows signing
- updater test
- clean profile test
- upgrade test
- artifact name và repository URL thống nhất

## Acceptance cuối cùng

Orbital được xem là beta sẵn sàng khi:

- User có thể dùng editor đầy đủ khi signed out.
- OAuth chỉ mở thêm sync.
- Agent có thể tạo, kiểm tra, sửa và render một project bằng CLI/MCP.
- Preview, capture và export nhất quán theo frame clock.
- Project source luôn editable và khôi phục được.
- Async asset lỗi có diagnostics rõ.
- Catalog component không khóa source.
- Render có cancel, retry và progress.
- Package cài mới và update được trên các OS đã công bố.

## Ghi chú license

HyperFrames công bố framework dưới Apache-2.0. Remotion có license riêng, còn Editor Starter và Timeline có điều khoản riêng. Orbital nên học abstraction, workflow và test strategy, sau đó tự triển khai code trong license của project. [HyperFrames README](https://github.com/heygen-com/hyperframes), [Remotion repository](https://github.com/remotion-dev/remotion)
