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

### AI source, VoiceStudio và BYOK

Orbital dùng ba nguồn AI có thể chọn theo capability.

```text
VoiceStudio local → speech, transcription, captions, voice clone, dubbing
BYOK             → provider API do người dùng cấu hình
Orbital Cloud    → fallback tùy chọn, có credit và phải được bật rõ ràng
```

- VoiceStudio được phát hiện qua `http://127.0.0.1:3900/health`, `/mcp` và
  `/.well-known/voicestudio-speech`.
- VoiceStudio hiện có MCP `transcribe` và `generate_speech`, ASR batch/streaming,
  partial transcript, word timestamps, TTS, clone voice, design voice và
  `start_dub_prep`.
- MCP VoiceStudio chưa có native `semantic_listen`. Semantic listen là capability
  kết hợp `transcribe` với LLM local hoặc LLM BYOK, sau đó trả về answer và các
  evidence timestamps.
- Auto captions dùng transcript của VoiceStudio khi nguồn local được chọn.
- Dubbing đầy đủ cần adapter cho các bước transcribe, translate, generate, sync,
  QC và export. MCP hiện mới expose bước ingest và job status, còn HTTP API đã có
  các route `/dub/*` tương ứng.
- BYOK không gửi request qua Orbital Cloud. Key chỉ lưu trong keychain của hệ
  điều hành và không xuất hiện trong source, log, argv hoặc sync payload.
- Nếu VoiceStudio hoặc BYOK lỗi, agent không tự chuyển sang provider có phí.
  Agent phải báo nguồn, model, dữ liệu sẽ gửi đi và yêu cầu chọn fallback.
- Nguồn local và BYOK không dùng Orbital credit. `estimate` chỉ áp dụng cho
  Orbital Cloud.

Capability không có trong VoiceStudio hiện tại như tạo ảnh, tạo video, tạo nhạc,
sound effect, xóa nền và upscale tiếp tục dùng BYOK hoặc provider Cloud tùy chọn.

VoiceStudio đang chạy được trên MPS, nhưng model OmniVoice hiện báo license
`CC-BY-NC` và commercial outputs chưa được xác nhận. Đây là HOLD pháp lý trước
khi dùng model này làm mặc định cho bản thương mại. Diarization pyannote cũng
chưa được cài model, còn LLM engine của VoiceStudio hiện đang tắt.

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

## Điểm nên học từ Revideo

Revideo là rendering engine code-first với headless render API, browser player,
dynamic variables, frame-accurate media/audio và parallel rendering. Orbital đã
có nhiều nền tảng tương ứng, nên chỉ lấy các workflow phù hợp với runtime ECS
và source JSX hiện tại. [Revideo README](https://github.com/midrender/revideo),
[Revideo rendering guide](https://midrender.com/revideo/docs/guide/rendering-videos)

### Trạng thái triển khai

| Hạng mục | Trạng thái | Ghi chú |
| --- | --- | --- |
| Named time events contract và command API | **DONE** | Runtime model, validation, undo/history và DAPI đã có |
| Named events hiển thị/kéo trên timeline canvas | **DONE** | Timeline canvas đọc canonical TimelineState, hỗ trợ kéo marker và commit `move-marker` qua command history |
| Player dynamic input props | **DONE** | `getInputProps`, `setInputProps` và copy-on-write đã có |
| Host remount sau khi đổi input props | **PARTIAL** | Runtime gọi callback, nhưng host chưa có source-project remount hook nên vẫn HOLD |
| Seek-safe motion helpers | **DONE** | `lerp`, cubic easing và `sampleMotionSequence` |
| Seeded randomness | **DONE** | `SeededRandom` và các factory/helper đã export |
| Generator DSL kiểu Revideo | **PENDING** | Chờ benchmark và use case trước khi mở rộng runtime |
| Intra-scene parallel rendering | **PENDING** | Đã có bounded chunk planner và coverage validation; vẫn cần benchmark chunk, audio seam và memory/GPU trước khi chạy worker thật |
| Remote render endpoint/serverless | **PENDING** | Không đưa vào critical path của desktop beta |

### 1. Named time events

Revideo có `waitUntil()` để animation dừng tại một event có tên. Event xuất hiện
trên editor timeline và có thể kéo để chỉnh timing, thay vì hard-code thời gian
trong source. [Revideo Time Events](https://midrender.com/revideo/docs/animations/time-events)

Orbital đã triển khai contract tương ứng:

- `TimelineEvent` với `kind`, `source`, `anchor` và `durationInFrames`
- commands `add-event`, `update-marker`, `move-marker`
- DAPI `timeline_event` cho agent add/update/move/remove
- anchor tới transcript cue, screenplay scene và word index
- undo/history và validation dùng chung timeline command manager

**Trạng thái: PARTIAL.** Phần còn lại là nối `TimelineState` vào timeline canvas
để event hiện như marker kéo được. Việc này giữ ở backlog vì state manager hiện
chưa thuộc ownership của timeline render loop.

### 2. Player nhúng và dynamic input props

Revideo dùng cùng project cho editor, browser preview và render cuối, đồng thời
cho phép truyền variables để tạo preview nhiều phiên bản. [Revideo Player](https://midrender.com/revideo/docs/guide/building-webapps/using-the-player),
[Parameterized Videos](https://midrender.com/revideo/docs/guide/parameterized-video)

Orbital đã bổ sung vào `CompositionPlayer`:

- `inputProps` override khi tạo player
- `getInputProps()` và `setInputProps()`
- copy-on-write để không mutate composition gốc
- `onInputPropsChange` callback để host remount source project

**Trạng thái: PARTIAL.** Host vẫn phải thực hiện remount JSX để thay đổi hình ảnh thực tế. Runtime giữ
API canvas-neutral và không kéo Solid hoặc Electron vào contract.

### 3. Motion helpers và deterministic randomness

Revideo có signals, tween chaining, easing, spring và seeded random cho scene
procedural. [Revideo Signals](https://midrender.com/revideo/docs/animations/signals),
[Revideo Tweening](https://midrender.com/revideo/docs/animations/tweening)

**Trạng thái: DONE cho helper nền tảng.** Orbital đã bổ sung các helper thuần và
seek-safe trong `@orbital/runtime`:

- `SeededRandom`, `createSeededRandom`, `hashSeed`
- `lerp`, cubic easing và `sampleMotionSequence`
- export qua `@orbital/runtime/utils`

Không thay runtime ECS hoặc keyframe model. Generator DSL đầy đủ kiểu Revideo
chỉ được xem xét sau khi có benchmark và use case rõ ràng.

### 4. Parallel và remote rendering

Revideo hỗ trợ worker rendering, partial video và render endpoint cho serverless.
Orbital hiện có batch concurrency và partial frame range, nhưng một export trong
app vẫn chạy tuần tự để bảo vệ GPU, audio mix và memory.

**Trạng thái: PENDING.** Backlog P2/P3:

- benchmark intra-scene chunk rendering
- ghép chunk với audio timeline duy nhất
- frame hash ở seam giữa các chunk
- chỉ sau đó mới mở worker process hoặc render endpoint

Không đưa remote rendering vào critical path của desktop beta.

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
| Named time events | [Revideo Time Events](https://midrender.com/revideo/docs/animations/time-events) | Dùng `TimelineEvent` và `timeline_event` để neo animation vào transcript/screenplay cue thay cho hard-code thời gian | P0 — core đã xong, UI canvas còn HOLD |
| Dynamic player variants | [Revideo Player](https://midrender.com/revideo/docs/guide/building-webapps/using-the-player), [Parameterized Videos](https://midrender.com/revideo/docs/guide/parameterized-video) | Expose `inputProps`, `getInputProps`, `setInputProps` và host remount callback trên `CompositionPlayer` | P1 — core đã xong |
| Seek-safe motion helpers | [Revideo Signals](https://midrender.com/revideo/docs/animations/signals), [Revideo Tweening](https://midrender.com/revideo/docs/animations/tweening) | Thêm easing, motion sequence và seeded RNG thuần, không thay ECS/keyframe runtime | P1 — đã xong |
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
| Parallel/partial render | [Revideo rendering guide](https://midrender.com/revideo/docs/guide/rendering-videos) | Dùng bounded chunks, ghép video/audio và kiểm tra seam bằng frame hash sau benchmark | P2 |

### Các feature nên đưa vào backlog ngay

#### P0

- Composition contract dùng chung cho runtime, player, capture, encoder, CLI và MCP
- Frame clock và deterministic render test
- `orbital check`, `orbital capture`, `orbital render` với JSON contract
- Agent skill `/orbital` và `/orbital-render`
- Readiness barrier cho font, media, async data và WebGPU surface
- AI source contract cho VoiceStudio local, BYOK và Orbital Cloud
- Transcript schema có segment, word timestamps, speaker và evidence timestamps

#### P1

- `CompositionPlayer`
- Multi-track timeline với zoom, selection, marker và snapping
- Input props và dynamic metadata
- Caption model và font preflight
- Undo/redo command log
- Render progress, cancel và retry
- VoiceStudio adapter cho transcribe, auto captions và TTS
- Semantic listen composed từ VoiceStudio transcript và LLM local/BYOK
- Dubbing adapter với job polling, translation, timing fit, QC và export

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

#### Trạng thái các mục Revideo

- [x] Timeline event contract, commands, validation, history và DAPI
- [x] Timeline canvas render/drag cho named events
- [x] `CompositionPlayer` dynamic `inputProps` API
- [~] Host remount realtime sau khi đổi `inputProps`
- [x] Seek-safe motion helpers
- [x] Seeded randomness helpers
- [ ] Generator/tween DSL đầy đủ kiểu Revideo
- [ ] Intra-scene parallel rendering (chunk planner đã có, worker/audio seam vẫn HOLD)
- [ ] Remote render endpoint/serverless

`[~]` nghĩa là contract đã có nhưng integration ở host còn thiếu.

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
- named time events gắn transcript/screenplay
- player variant API cho preview nhiều input props
- seek-safe motion helpers và seeded randomness cho procedural blocks

Acceptance:

- thao tác từ UI và agent tạo cùng command result
- mọi edit quan trọng có thể undo/redo
- timeline state có thể serialize và restore
- named event có thể được agent tạo, sửa, di chuyển và xóa qua DAPI
- host remount được composition sau khi input props thay đổi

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

### M7 — Screenplay Studio

Phạm vi:

- screenplay contract v1 trong `packages/screenplay`
- Fountain source và `script.meta.json`
- Script Editor với scene heading, action, character, dialogue, parenthetical,
  transition và note
- scene outline, search, filter và scene metadata
- Script Reader, presentation mode và teleprompter
- liên kết scene với timeline marker, composition và transcript
- CLI/agent workflow cho check, scenes, show và export

Acceptance:

- Người dùng tạo, mở, sửa và lưu screenplay trong project local-only.
- Script source vẫn editable và round-trip Fountain không mất nội dung.
- Scene selection đồng bộ giữa Script Editor, canvas và timeline.
- Reader và presentation mode không sửa source ngoài explicit edit command.
- Dialogue có thể chuyển thành transcript/caption mà không làm thay đổi screenplay.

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
- Người dùng có thể viết, chỉnh sửa, tìm scene và trình chiếu screenplay.
- Screenplay có thể liên kết với scene, timeline, transcript và composition.
- Package cài mới và update được trên các OS đã công bố.

## Ghi chú license

HyperFrames công bố framework dưới Apache-2.0. Remotion có license riêng, còn Editor Starter và Timeline có điều khoản riêng. Orbital nên học abstraction, workflow và test strategy, sau đó tự triển khai code trong license của project. [HyperFrames README](https://github.com/heygen-com/hyperframes), [Remotion repository](https://github.com/remotion-dev/remotion)
