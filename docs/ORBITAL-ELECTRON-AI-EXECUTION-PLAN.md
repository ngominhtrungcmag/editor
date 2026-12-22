# Orbital Electron AI execution plan

Tài liệu này chuyển `docs/ORBITAL-ELECTRON-PLAN.md` thành backlog có thể giao trực tiếp cho AI agent. Agent thực hiện từng task nhỏ, kiểm tra sau mỗi task và không tự mở rộng phạm vi.

## Cách sử dụng

- Mỗi lần chỉ giao một task `TODO`.
- Agent phải đọc task, kiểm tra trạng thái repository rồi mới sửa code.
- Agent không được reset, stash, commit, push hoặc ghi đè dirty work nếu chưa được yêu cầu.
- Agent chỉ sửa các file thuộc phạm vi task.
- Sau khi sửa, agent chạy đúng verification được ghi trong task.
- Nếu verification thất bại, agent sửa trong phạm vi task hoặc báo `BLOCKED` kèm lỗi cụ thể.
- Agent cập nhật trạng thái trong bảng và phần `Execution log` sau khi task hoàn thành.
- Không bắt đầu task phụ thuộc khi task trước chưa đạt acceptance.

## Trạng thái

Các trạng thái hợp lệ là `TODO`, `IN PROGRESS`, `DONE` và `BLOCKED`.

| Mã | Sprint | Trạng thái | Task |
|---|---:|---|---|
| S0-01 | 0 | DONE | Kiểm kê baseline và compatibility |
| S0-02 | 0 | DONE | Chốt composition contract version 1 |
| S0-03 | 0 | DONE | Tạo fixture project và render manifest mẫu |
| S1-01 | 1 | DONE | Chuẩn hóa frame clock |
| S1-02 | 1 | DONE | Nối composition contract vào preview, capture và encoder |
| S1-03 | 1 | DONE | Thêm deterministic render tests |
| S2-01 | 2 | DONE | Implement readiness barrier |
| S2-02 | 2 | DONE | Implement timeout, retry và cancel |
| S2-03 | 2 | DONE | Thêm buffering và diagnostics cho asset |
| S3-01 | 3 | DONE | Frame hash và golden capture |
| S3-02 | 3 | DONE | Render progress và render manifest |
| S3-03 | 3 | DONE | CLI contract cho check, capture và render |
| S4-01 | 4 | DONE | Xây CompositionPlayer |
| S4-02 | 4 | DONE | Nối player vào canvas và scrubber |
| S4-03 | 4 | DONE | Thumbnail, filmstrip và preflight dùng player |
| S5-01 | 5 | DONE | Timeline state model |
| S5-02 | 5 | DONE | Command API và undo/redo |
| S5-03 | 5 | DONE | Input props và serialize/restore |
| S6-01 | 6 | DONE | Hoàn thiện orbital CLI |
| S6-02 | 6 | DONE | Project context và agent render loop |
| S6-03 | 6 | DONE | Bộ skill agent P0 |
| S7-01 | 7 | DONE | Source-editable registry |
| S7-02 | 7 | DONE | FRAME.md và design tokens |
| S8-01 | 8 | DONE | Catalog blocks P2 |
| S8-02 | 8 | DONE | Caption model và font preflight |
| S8-03 | 8 | DONE | Visual regression cho catalog |
| S9-01 | 9 | DONE | Local-only mode và OAuth shell |
| S9-02 | 9 | DONE | Settings/project sync |
| S9-03 | 9 | DONE | Offline queue và conflict resolution |
| S10-01 | 10 | DONE | Packaged smoke test |
| S10-02 | 10 | BLOCKED | Signing, updater và upgrade test |
| S10-03 | 10 | DONE | Release evidence và beta checklist |
| S11-01 | 11 | DONE | AI source contract cho VoiceStudio local, BYOK và Orbital Cloud |
| S11-02 | 11 | DONE | VoiceStudio discovery, health check và capability adapter |
| S11-03 | 11 | DONE | VoiceStudio transcription, auto captions và TTS integration |
| S11-04 | 11 | DONE | Semantic listen từ transcript và LLM local/BYOK |
| S11-05 | 11 | DONE | VoiceStudio dubbing adapter và job lifecycle |
| S11-06 | 11 | DONE | BYOK provider selection, keychain storage và cost/source UI |
| S12-01 | 12 | DONE | Screenplay contract và Fountain round-trip |
| S12-02 | 12 | TODO | Script project persistence và scene metadata |
| S12-03 | 12 | TODO | Script Editor MVP |
| S12-04 | 12 | TODO | Scene outline và script navigation |
| S12-05 | 12 | TODO | Script Reader và presentation mode |
| S12-06 | 12 | TODO | Liên kết script với timeline, composition và transcript |
| S12-07 | 12 | TODO | Script CLI, agent workflow và import/export |

## Quy tắc agent bắt buộc

### Trước khi sửa

1. Đọc `AGENTS.md` và task đang được giao.
2. Chạy `git status --short --branch`.
3. Đọc các file trực tiếp liên quan đến task.
4. Ghi nhận dirty hoặc untracked work có sẵn.
5. Nêu ngắn gọn file dự kiến sửa và verification sẽ chạy.

### Trong khi sửa

- Giữ thay đổi nhỏ và tương thích với code hiện tại.
- Giữ source JSX/TSX là dữ liệu gốc của project.
- Không đưa API key, token hoặc credential vào source, log, argv hay sync payload.
- Không dùng `Date.now()`, `Math.random()` hoặc wall-clock timer để quyết định output render.
- Không sửa ngoài phạm vi task để dọn dẹp code.
- Không thay đổi package API công khai mà không cập nhật test hoặc contract liên quan.

### Sau khi sửa

1. Chạy verification hẹp nhất của task.
2. Kiểm tra diff và file ngoài phạm vi.
3. Cập nhật trạng thái task.
4. Báo các test đã chạy, blocker và phần chưa được xác minh.

## Definition of Done dùng chung

Một task chỉ được đánh dấu `DONE` khi:

- Code hoặc tài liệu nằm đúng phạm vi task.
- Có test hoặc verification phù hợp với thay đổi.
- Error path, timeout và cancel được xử lý nếu task có async work.
- Không làm lộ credential hoặc phá local-first mode.
- Diff không chứa thay đổi ngoài chủ đích.
- Acceptance criteria của task đạt đầy đủ.

# Sprint backlog

## Sprint 0 – Baseline và contract

### S0-01 – Kiểm kê baseline và compatibility

**Mục tiêu**

Xác định composition, preview, capture, encoder, CLI và Electron host hiện đang nằm ở đâu.

**Phạm vi đọc**

- `packages/runtime`
- `packages/encoder`
- `apps/web/src`
- `apps/cli`
- `apps/desktop`

**Đầu ra**

- Bảng mapping module hiện tại với contract mới.
- Danh sách incompatibility của project hiện tại.
- Danh sách test hoặc fixture đang có.

**Acceptance**

- Mỗi phần runtime, preview, capture, export và CLI có owner module rõ ràng.
- Không sửa code nếu chưa phát hiện incompatibility cần sửa.

### S0-02 – Chốt composition contract version 1

**Mục tiêu**

Tạo một contract dùng chung cho runtime, player, capture, encoder, CLI và MCP.

**Contract tối thiểu**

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

Contract phải có cách biểu diễn font requirements, metadata động và error state.

**Acceptance**

- Có type/schema và version rõ ràng.
- Có validation cho field bắt buộc và giá trị không hợp lệ.
- Có test cho composition hợp lệ và không hợp lệ.

### S0-03 – Tạo fixture project và render manifest mẫu

**Mục tiêu**

Tạo project nhỏ có title, asset và animation frame-driven để dùng cho mọi sprint sau.

**Acceptance**

- Fixture chạy được trong preview.
- Fixture có thể capture ít nhất một frame.
- Manifest ghi composition, props, assets và output metadata.

## Sprint 1 – Deterministic render core

### S1-01 – Chuẩn hóa frame clock

**Mục tiêu**

Tạo một nguồn thời gian dựa trên `frameIndex`, `fps` và composition time.

**Acceptance**

- Preview và export có cùng công thức thời gian.
- Không có wall-clock dependency trong export path.
- Cùng input tạo cùng frame trong test lặp lại.

### S1-02 – Nối composition contract vào các consumer

**Mục tiêu**

Đưa contract vào runtime, preview, capture và encoder mà không tạo thêm format song song.

**Acceptance**

- Consumer dùng cùng `id`, resolution, FPS và duration.
- Invalid contract bị chặn trước khi render.
- Test contract-to-consumer chạy được.

### S1-03 – Deterministic render tests

**Mục tiêu**

Tạo test cho cùng composition, frame và props.

**Acceptance**

- Có test cùng input cho output tương đương.
- Có test khác frame hoặc props tạo output khác.
- Sai số pixel được định nghĩa trong test.

## Sprint 2 – Readiness và asset lifecycle

### S2-01 – Implement readiness barrier

**Mục tiêu**

Thêm API tương đương `hold`, `release` và `fail` cho font, media, async data và surface.

**Acceptance**

- Mỗi barrier có label.
- Render chỉ tiếp tục sau khi barrier được release.
- Barrier fail trả error có nguyên nhân.

### S2-02 – Timeout, retry và cancel

**Mục tiêu**

Xử lý asset chậm, lỗi tạm thời và yêu cầu hủy render.

**Acceptance**

- Timeout không treo render.
- Retry có giới hạn và không lặp vô hạn.
- Cancel giải phóng resource và trả trạng thái `cancelled`.

### S2-03 – Buffering và diagnostics

**Mục tiêu**

Hiển thị trạng thái chờ hoặc lỗi rõ ràng trong preview và preflight.

**Acceptance**

- Asset chưa sẵn sàng không tạo frame đen.
- Diagnostics chứa asset, barrier, trạng thái và hướng xử lý.

## Sprint 3 – Capture, hash và CLI nền

### S3-01 – Frame hash và golden capture

**Mục tiêu**

Tạo cơ chế hash frame và fixture golden để bắt regression.

**Acceptance**

- Hash phụ thuộc vào frame và input ổn định.
- Golden mismatch báo frame và expected/actual rõ ràng.

### S3-02 – Progress và render manifest

**Mục tiêu**

Encoder phát progress theo frame và ghi manifest cho mỗi render.

**Acceptance**

- Progress có total, completed, percentage và trạng thái.
- Consumer chậm không làm mất event.
- Manifest ghi props, composition, assets, output và lỗi.

### S3-03 – CLI contract cho check, capture và render

**Mục tiêu**

Tạo command không tương tác với JSON output ổn định.

**Acceptance**

- Command có exit code riêng cho success, input error, render error và cancelled.
- JSON schema có version.
- `--help`, timeout và cancel được kiểm tra.

## Sprint 4 – CompositionPlayer

### S4-01 – Xây CompositionPlayer

**Mục tiêu**

Tạo player dùng chung cho canvas, scrubber, thumbnail, capture và preflight.

**API tối thiểu**

- current frame
- playback state
- duration
- buffering state
- error state
- selected node
- zoom và viewport

**Acceptance**

- Player seek được tới frame bất kỳ.
- Player không tạo clock riêng cho export.
- State có thể quan sát và test được.

### S4-02 – Nối player vào canvas và scrubber

**Acceptance**

- Scrub timeline cập nhật cùng frame với canvas.
- Play, pause và seek có state rõ ràng.
- Error và buffering được hiển thị.

### S4-03 – Thumbnail, filmstrip và preflight

**Acceptance**

- Thumbnail dùng cùng composition contract.
- Filmstrip không tạo logic render riêng.
- Preflight báo asset hoặc font chưa sẵn sàng trước export.

## Sprint 5 – Timeline và command history

### S5-01 – Timeline state model

**Mục tiêu**

Chuẩn hóa track, item, asset reference, timing, transform, effects, selection và marker.

**Acceptance**

- State serialize/restore được.
- Timing không mất precision khi serialize.
- Invalid overlap hoặc reference có diagnostics.

### S5-02 – Command API và undo/redo

**Acceptance**

- UI và agent dùng cùng command API.
- Mỗi command có input, result và error.
- Undo/redo giữ đúng state và tạo revision.

### S5-03 – Input props

**Acceptance**

- Render nhận props từ JSON file.
- Props được ghi vào render manifest.
- Dynamic metadata được tính trước render và có test.

## Sprint 6 – Agent workflow và CLI

### S6-01 – Hoàn thiện orbital CLI

**Commands**

- `orbital open`
- `orbital context`
- `orbital check`
- `orbital capture`
- `orbital render`
- `orbital history`

**Acceptance**

- Shell, MCP và agent chat dùng cùng service và schema.
- Output không phụ thuộc formatting của terminal.
- Lỗi có hướng xử lý.

### S6-02 – Project context và production loop

**Loop**

```text
context → plan → edit → check → capture → inspect → render
```

**Acceptance**

- Context gồm project source, composition, assets, FRAME nếu có và revision.
- Agent không được kết luận thành công chỉ từ compile pass.
- Render summary ghi file đổi, output, warning và unresolved error.

### S6-03 – Bộ skill agent P0

Tạo hoặc cập nhật:

- `/orbital`
- `/orbital-compose`
- `/orbital-check`
- `/orbital-capture`
- `/orbital-render`

Mỗi skill phải có trigger, input, tool contract, output schema, verification, recovery và thao tác cần hỏi người dùng.

## Sprint 7 – Registry và design system

### S7-01 – Source-editable registry

**Acceptance**

- `orbital registry search` trả block metadata ổn định.
- `orbital registry add` chép source vào project.
- Block đã cài không phụ thuộc registry để tiếp tục chỉnh sửa.

### S7-02 – FRAME.md và design tokens

**Nội dung tối thiểu**

- camera-safe area
- typography scale
- motion rules
- caption hierarchy
- contrast và accessibility
- brand colors
- logo và transition rules

**Acceptance**

- Agent context đọc được FRAME.md.
- Có validation hoặc fixture cho token quan trọng.

## Sprint 8 – Catalog và captions

### S8-01 – Catalog blocks P2

Ưu tiên lower third, title card, captions, transition và chart. Mỗi block cần source, props, preview và fixture render.

### S8-02 – Caption model và font preflight

**Acceptance**

- Có transcript model và SRT/VTT conversion.
- Có word timing khi dữ liệu đầu vào có timing.
- Font load và text overflow được kiểm tra trước render.

### S8-03 – Visual regression

**Acceptance**

- Mỗi block có frame đại diện.
- Regression result lưu expected/actual và sai số.
- Mismatch không bị bỏ qua bằng cách hạ threshold tùy tiện.

## Sprint 9 – Optional login và sync

### S9-01 – Local-only mode và OAuth shell

**Acceptance**

- Signed-out user mở, edit, preview, capture và render được.
- OAuth chỉ bổ sung identity và sync.
- Token lưu bằng Electron `safeStorage`.

### S9-02 – Settings và project sync

**Acceptance**

- Settings sync không chứa credential.
- Project source và metadata có revision.
- Media lớn vẫn local trong V1.

### S9-03 – Offline queue và conflict resolution

**Acceptance**

- Mất mạng không chặn local editing.
- Queue có retry và trạng thái rõ.
- Conflict không tự ghi đè source mà không có policy.

## Sprint 10 – Packaging và release

### S10-01 – Packaged smoke test

Kiểm tra cài mới, local-only mode, mở project, preview, capture và render trên package thật.

### S10-02 – Signing, updater và upgrade

Kiểm tra signing/notarization theo OS đã công bố, updater, upgrade từ version trước và clean profile.

Hạng mục này được bàn giao cho developer/release team khác và nằm ngoài phạm vi
critical path của Sprint 12. Không dùng kết quả local Beta để kết luận Stable.

### S10-03 – Release evidence

**Acceptance**

- Có checklist OS, package, version, artifact, updater và known limitations.
- Mỗi acceptance có evidence path hoặc trạng thái `HOLD`.
- Không đánh dấu beta chỉ dựa trên focused test nếu chưa có packaged smoke test.

## Sprint 11 – AI source routing và VoiceStudio

Sprint này chốt nguồn AI local-first cho speech workflows. Orbital Cloud vẫn là
provider tùy chọn, không được gọi ngầm khi VoiceStudio hoặc BYOK thất bại.

### S11-01 – AI source contract

**Phạm vi**

- Thêm capability source `voicestudio-local`, `byok` và `orbital-cloud`.
- Chuẩn hóa job metadata gồm `source`, `provider`, `model`, `costType` và
  `fallbackReason`.
- Giữ credential ngoài source, log, argv và sync payload.

**Acceptance**

- Người dùng chọn được nguồn AI cấp ứng dụng hoặc theo capability.
- Local và BYOK không gọi Cloud route.
- Cloud job hiển thị credit và BYOK hiển thị chi phí không khả dụng hoặc chi phí
  do provider trả về.

### S11-02 – VoiceStudio discovery và adapter

**Phạm vi**

- Probe `/health`, `/mcp` và `/.well-known/voicestudio-speech` trên loopback.
- Đọc `/engines/tts`, `/engines/asr`, `/engines/llm` và `/engines/diarisation`.
- Dùng MCP Streamable HTTP hoặc MCP stdio tùy môi trường.
- Dùng file path trong `OMNIVOICE_MCP_BASE_PATH` thay cho việc đưa audio lớn vào
  context của agent.

**Acceptance**

- Orbital báo rõ VoiceStudio đang sẵn sàng, engine, device và capability.
- VoiceStudio unavailable không làm hỏng local editing.
- Probe không ghi credential hoặc dữ liệu audio vào log.

### S11-03 – Transcription, auto captions và TTS

**Phạm vi**

- Map VoiceStudio transcript về transcript model của Orbital.
- Giữ segment timing, word timing và speaker khi dữ liệu có sẵn.
- Dùng `transcribe` cho auto captions khi source là VoiceStudio local.
- Dùng `list_voices` và `generate_speech` cho voiceover, clone voice và design
  voice.

**Acceptance**

- Auto captions tạo được từ VoiceStudio mà không trừ Orbital credit.
- TTS trả asset WAV/OGG/Opus vào project library.
- Transcript thiếu word timing có trạng thái rõ và không bị coi là timing chính xác.

### S11-04 – Semantic listen

**Phạm vi**

- Không giả định VoiceStudio MCP có native `semantic_listen`.
- Chạy `transcribe` trước, sau đó gửi transcript cho LLM local hoặc LLM BYOK.
- Trả answer kèm evidence timestamps.
- Chỉ dùng raw audio cho LLM khi người dùng chọn rõ provider đó.

**Acceptance**

- Agent có thể hỏi nội dung audio, speaker, quote và scene moment.
- Kết quả luôn chứa nguồn timestamp hoặc nêu rõ không có evidence.
- LLM engine tắt hoặc unavailable trả lỗi có hướng dẫn, không fallback ngầm sang
  Orbital Cloud.

### S11-05 – Dubbing adapter

**Phạm vi**

- Nối ingest, transcription, translation, timing fit, TTS, preview, QC và export.
- Poll job theo trạng thái pending, running, done, failed và cancelled.
- Expose các HTTP `/dub/*` capability cần thiết qua adapter MCP của Orbital.

**Acceptance**

- Dubbing có thể chạy local end-to-end hoặc dừng ở bước người dùng chọn.
- SRT, VTT, ASS, audio và video export giữ đúng timeline.
- Cancel và lỗi job không làm mất source project.

### S11-06 – BYOK provider selection

**Phạm vi**

- Mở rộng provider catalog cho VoiceStudio local và provider API người dùng.
- Lưu key bằng keychain hoặc Electron `safeStorage`.
- Hiển thị provider, model, source dữ liệu và cost mode trước khi chạy.

**Acceptance**

- BYOK có thể thay provider Cloud cho capability tương ứng.
- Không có Cloud retry sau lỗi BYOK nếu chưa có lựa chọn mới.
- Test kiểm tra key không xuất hiện trong source, argv, log hoặc sync payload.

## Sprint 12 – Screenplay Studio

Sprint này đưa kịch bản thành một source độc lập trong project. Mục tiêu là hỗ
trợ viết, chỉnh sửa, đọc và liên kết kịch bản với video timeline mà không biến
caption hoặc transcript thành screenplay model.

### S12-01 – Screenplay contract và Fountain round-trip

**Phạm vi**

- Tạo package `packages/screenplay`.
- Định nghĩa `ScriptDocument`, `ScriptBlock`, `ScriptScene` và version 1.
- Hỗ trợ scene heading, action, character, dialogue, parenthetical, transition
  và note.
- Parse và serialize Fountain, giữ source range và thứ tự block.

**Acceptance**

- Một file `.fountain` có thể parse, serialize và parse lại mà không mất nội dung.
- Parser báo diagnostic có line, column, block type và remediation.
- Unknown syntax được giữ lại hoặc báo rõ trước khi ghi đè.

**Verification**

- Unit tests cho parser, serializer, malformed input và round-trip fixture.
- Typecheck `@orbital/screenplay`.

### S12-02 – Script project persistence và scene metadata

**Phạm vi**

- Lưu `script.fountain` ở root project.
- Lưu `script.meta.json` cho scene ID, synopsis, character list, location,
  time-of-day và liên kết timeline.
- Ghi script và metadata theo transaction, có revision và recovery path.

**Acceptance**

- Mở project cũ không có script vẫn hoạt động bình thường.
- Sửa script không làm mất source JSX, asset hoặc project config.
- Scene ID ổn định qua lần reload và thay đổi text trong scene.

**Verification**

- Persistence tests cho create, reload, interrupted write và recovery.
- Test kiểm tra file ngoài project root không bị ghi.

### S12-03 – Script Editor MVP

**Phạm vi**

- Thêm Script tab vào editor shell hiện tại.
- Text editing theo block type với keyboard navigation.
- Tab hoặc Enter chuyển được giữa action, character, dialogue và parenthetical.
- Autocomplete character và location từ document hiện tại.
- Undo/redo dùng command origin `ui` và ghi revision.

**Acceptance**

- Người dùng tạo mới và viết được một scene hoàn chỉnh.
- Mỗi thay đổi có thể undo/redo mà không làm sai block type.
- Lỗi parse giữ bản nháp cuối cùng và hiển thị remediation.

**Verification**

- Component tests cho keyboard flow, autocomplete, undo/redo và parse error.
- Manual smoke trên project trống và project có sẵn `script.fountain`.

### S12-04 – Scene outline và script navigation

**Phạm vi**

- Sidebar hiển thị danh sách scene, synopsis, nhân vật và trạng thái.
- Search/filter theo scene heading, character, location và text.
- Drag reorder scene và cập nhật source theo command.
- Hiển thị page estimate, word count và scene count.

**Acceptance**

- Chọn scene trong outline đưa editor đến đúng block.
- Reorder scene cập nhật Fountain và giữ scene metadata đúng ID.
- Filter không làm thay đổi nội dung document.

**Verification**

- Tests cho index, search, reorder và selection synchronization.
- Visual regression cho outline empty, populated và filtered states.

### S12-05 – Script Reader và presentation mode

**Phạm vi**

- Chế độ đọc toàn màn hình với typography screenplay.
- Chế độ presentation/teleprompter cho scene hoặc dialogue đã chọn.
- Highlight scene và dialogue hiện tại.
- Điều khiển font size, line height, theme và auto-scroll.

**Acceptance**

- Reader không tạo edit ngoài ý muốn.
- Có thể mở reader ở project local-only.
- Presentation mode khôi phục được scene, block và vị trí đọc cuối cùng.

**Verification**

- Component tests cho navigation, keyboard controls và persistence của reader state.
- Manual smoke trên màn hình nhỏ và màn hình rộng.

### S12-06 – Liên kết script với timeline, composition và transcript

**Phạm vi**

- Mỗi scene có thể liên kết với timeline marker và composition ID.
- Chọn scene trong script seek canvas và timeline đến frame tương ứng.
- Chọn marker trong timeline mở đúng scene trong script.
- Cung cấp converter một chiều từ dialogue sang transcript/caption cue.
- Giữ `TranscriptModel` cho caption và transcript, không dùng làm screenplay model.

**Acceptance**

- Script, canvas và timeline giữ cùng scene selection.
- Link bị hỏng trả diagnostic có remediation.
- Chuyển dialogue sang caption không làm thay đổi source screenplay.

**Verification**

- Integration tests cho scene selection, marker seek và broken links.
- Fixture E2E có ít nhất ba scene, một composition và một transcript.

### S12-07 – Script CLI, agent workflow và import/export

**Phạm vi**

- Thêm `orbital script check`, `orbital script scenes`, `orbital script show` và
  `orbital script export` với JSON envelope v1.
- Cho agent lấy context scene, sửa qua command và xem diff trước khi ghi.
- Export plain Fountain và PDF screenplay ở V1.
- Để FDX import/export ở adapter sau khi contract ổn định.

**Acceptance**

- CLI và UI trả cùng scene IDs, diagnostics và revision.
- Agent không được ghi thay đổi screenplay nếu chưa có explicit confirmation.
- Export giữ thứ tự scene, dialogue và page-break intent.

**Verification**

- CLI contract tests và fixture golden output.
- Packaged smoke kiểm tra `orbital script --help` và `orbital script check --json`.

### Sprint 12 checkpoint

- Một người dùng tạo project, viết ba scene, sửa dialogue, mở outline và đọc bằng
  presentation mode.
- Chọn scene trong script đưa timeline và canvas đến đúng vị trí.
- Reload project vẫn giữ source, scene IDs và reader state.
- Chưa mở rộng sang reverse video, remote render, media sync lớn hoặc marketplace.

# Sau beta

Các mục sau không được đưa vào critical path của desktop beta:

- reverse video thành project editable
- Docker/CI render
- remote render backend
- đồng bộ media lớn
- marketplace hoàn chỉnh

Chỉ bắt đầu khi local render, source editing, CLI/MCP workflow và packaging đã đạt acceptance.

# Execution log

| Ngày | Task | Agent | Kết quả | Evidence | Ghi chú |
|---|---|---|---|---|---|
| 2026-12-20 | S0-01 | antigravity (Orca worker) | DONE | docs/ORBITAL-ELECTRON-BASELINE.md | Kiểm kê đầy đủ owner modules (runtime, preview, capture, export/encoder, CLI, Electron host), danh sách incompatibility so với contract Orbital Electron, và inventory test/fixture hiện có. |
| 2026-12-20 | S0-02 | antigravity (Orca worker) | DONE | packages/runtime/src/contract/composition.ts, packages/runtime/src/contract/composition.test.ts | Chốt CompositionDefinition v1, validation, helpers và test; `npm run check --workspace=@orbital/runtime` exit 0 và `npm run test --workspace=@orbital/runtime` pass (7 files, 54 passed, 1 pre-existing skipped; 16/16 contract tests passed). |
| 2026-12-20 | S0-03 | antigravity (Orca worker) | DONE | tests/fixtures/orbital-basic/, packages/runtime/src/contract/fixture.test.ts, apps/desktop/src/fixture-smoke.test.ts | Tạo fixture `orbital-basic` + `render-manifest.sample.json`; `@orbital/runtime` check exit 0 & test pass (8 files, 58 passed, 1 pre-existing skipped), `apps/desktop/src/fixture-smoke.test.ts` pass (3/3) & `@orbital/desktop` check exit 0. |
| 2026-12-20 | S1-01 | antigravity (Orca worker) | DONE | packages/runtime/src/clock/frame-clock.ts, packages/runtime/src/systems/playback.ts, packages/encoder/src/encoder.ts, packages/encoder/src/image-encoder.ts, apps/web/src/dapi/handlers/capture.ts | Chuẩn hóa frame clock (`createFrameClock`, `applyFrameClockToWorld`, `frameIndexToSeconds`, `secondsToFrameIndex`); `@orbital/runtime` check exit 0 & test pass (9 files, 62 passed, 1 pre-existing skipped; 4/4 clock tests), `@orbital/encoder` check exit 0, `capture.test.ts` pass (6/6) & `@orbital/web` check exit 0. |
| 2026-12-20 | S1-02 | antigravity (Orca worker) | DONE | packages/runtime/src/contract/world.ts, packages/runtime/src/traits/world.ts, packages/encoder/src/encoder.ts, packages/encoder/src/image-encoder.ts, apps/web/src/engine/create-engine.ts, apps/web/src/engine/capture.ts | Nối `CompositionDefinition` v1 vào world (`Composition` trait, `applyCompositionToWorld`, `extractCompositionDefinition`, `resolveWorldComposition`), `createEncoder`, `createImageEncoder`, `Engine`, và `createCapture`. `@orbital/runtime` check exit 0 & test pass (10 files, 68 passed, 1 pre-existing skipped), `@orbital/encoder` check exit 0, `@orbital/web` check exit 0, `capture.test.ts` (6/6) & `render.test.ts` (1/1) pass; `create-engine.test.ts` pass test mới `sets, reads, and validates CompositionDefinition on Engine` (test Legacy history có sẵn fail do `installLegacyDesktop` là no-op trong `src/lib/desktop.ts`). |
| 2026-12-20 | S1-03 | antigravity (Orca worker) | DONE | packages/runtime/src/contract/deterministic-render.test.ts | Thêm deterministic render tests (`comparePixelBuffers` với `PixelTolerance`, software RGBA 2D canvas surface chạy `renderSystem` qua `CompositionDefinition` v1 + `applyFrameClockToWorld`); `@orbital/runtime` check exit 0 & test pass (11 files, 72 passed, 1 pre-existing skipped; 4/4 deterministic render tests pass). |
| 2026-12-20 | S2-01 | antigravity (Orca worker) | DONE | packages/runtime/src/readiness/barrier.ts, packages/runtime/src/readiness/barrier.test.ts, packages/runtime/src/traits/world.ts, packages/runtime/src/world/create-world.ts, packages/encoder/src/encoder.ts | Implement `ReadinessBarrier` (`hold`/`release`/`fail`, `ReadinessBarrierError`, `awaitWorldReadiness`), đăng ký `Readiness` trait và nối vào `warmupAssets`/`resolverSystem`; `@orbital/runtime` check exit 0 & test pass (12 files, 77 passed, 1 pre-existing skipped; 5/5 barrier tests pass), `@orbital/encoder` check exit 0. |
| 2026-12-20 | S2-02 | antigravity (Orca worker) | DONE | packages/runtime/src/readiness/lifecycle.ts, packages/runtime/src/readiness/barrier.ts, packages/runtime/src/readiness/lifecycle.test.ts, packages/encoder/src/encoder.ts, packages/encoder/src/image-encoder.ts | Implement `ReadinessTimeoutError`, `ReadinessCancelledError`, `retryWithBackoff`, `WaitUntilReadyOptions` (`timeoutMs`, `signal`), và nối vào `createEncoder`/`createImageEncoder`; `@orbital/runtime` check exit 0 & test pass (13 files, 81 passed, 1 pre-existing skipped; 4/4 lifecycle tests pass), `@orbital/encoder` & `@orbital/web` check exit 0. |
| 2026-12-20 | S2-03 | antigravity (Orca worker) | DONE | packages/runtime/src/readiness/diagnostics.ts, packages/runtime/src/readiness/diagnostics.test.ts, apps/web/src/engine/create-engine.ts, apps/web/src/engine/create-engine.test.ts, apps/web/src/dapi/handlers/check.ts | Implement `collectWorldReadinessDiagnostics` & `isWorldBuffering`, giữ frame cuối thay vì vẽ frame đen khi buffering trong `Engine`, và đưa diagnostics vào `dapi/handlers/check.ts`. `@orbital/runtime` check exit 0 & test pass (14 files, 84 passed, 1 pre-existing skipped; 3/3 diagnostics tests pass), `create-engine.test.ts -t "buffering\|CompositionDefinition"` pass (2/2) & `@orbital/web` check exit 0. |
| 2026-12-20 | S3-01 | antigravity (Orca worker) | DONE | packages/encoder/src/frame-hash.ts, packages/encoder/src/frame-hash.test.ts, packages/encoder/src/image-encoder.ts, tests/fixtures/orbital-basic/golden-frames.json | Implement FIPS 180-4 SHA-256 (`sha256Hex`), `canonicalizeJson`, `hashPngBytes`, `hashFrameBuffer`, `compareGoldenCapture`, `assertGoldenCapture`, populate `CapturedImage.hash`, và tạo golden fixture `orbital-basic`. `@orbital/encoder` check exit 0, `packages/encoder/src/frame-hash.test.ts` pass (5/5), `@orbital/web` check exit 0. |
| 2026-12-20 | S3-02 | antigravity (Orca worker) | DONE | packages/encoder/src/manifest.ts, packages/encoder/src/manifest.test.ts, packages/encoder/src/types.ts, packages/encoder/src/interfaces.ts, packages/encoder/src/encoder.ts | Implement `createProgressQueue` (FIFO không rơi event), `createProgressEvent` (`completed`, `percentage`, `status`), `createRenderManifest` v1 và nối vào `createEncoder`. `@orbital/encoder` check exit 0, `manifest.test.ts` (3/3) & `frame-hash.test.ts` (5/5) pass, `@orbital/web` check exit 0. |
| 2026-12-20 | S3-03 | antigravity (Orca worker) | DONE | apps/cli/src/contract.ts, apps/cli/src/index.ts, apps/cli/src/contract.test.ts | Implement CLI contract (`CLI_SCHEMA_VERSION = 1`, `CLI_EXIT_CODES`, `CliEnvelope`, `parseTimeoutMs`, `executeWithTimeoutAndCancel`, `classifyCliError`), `createCliProgram(deps?)` với `--json`/`--timeout` cho `check`, `capture`, `render`. `@orbital/cli` check exit 0, test pass (2 files, 29/29 tests: `contract.test.ts` 7/7 + `byok.test.ts` 22/22), build exit 0. |
| 2026-12-20 | S4-01 | antigravity (Orca worker) | DONE | packages/runtime/src/player/composition-player.ts, packages/runtime/src/player/index.ts, packages/runtime/src/player/composition-player.test.ts, packages/runtime/src/index.ts | Implement `createCompositionPlayer` (`seek`, `seekTime`, `step`, `play`/`pause`/`togglePlay`, `selectNode`, `setViewport`/`setZoom`, `setError`, `refreshReadiness`, `getClockSample`, `subscribe`, `dispose`); `@orbital/runtime` check exit 0 & test pass (15 files, 87 passed, 1 pre-existing skipped; 3/3 player tests pass). |
| 2026-12-20 | S4-02 | antigravity (Orca worker) | DONE | apps/web/src/engine/create-engine.ts, apps/web/src/engine/canvas.tsx, apps/web/src/engine/timeline/controller.ts, apps/web/src/engine/player-canvas-scrubber.test.ts | Nối `CompositionPlayer` vào `Engine`, `EngineCanvas` (accessible buffering/error overlays), và `createTimelineController` (`seekToFrame`, `scrubToClientX`, `play`, `pause`, `togglePlay`). `player-canvas-scrubber.test.ts` (3/3) & `pointer.test.ts` (9/9) pass, `create-engine.test.ts -t "buffering\|CompositionDefinition"` pass (2/2), `@orbital/web` check exit 0. |
| 2026-12-20 | S4-03 | antigravity (Orca worker) | DONE | packages/runtime/src/player/services.ts, packages/runtime/src/player/index.ts, packages/runtime/src/player/services.test.ts, apps/web/src/dapi/handlers/check.ts | Implement `renderCompositionThumbnail`, `renderCompositionFilmstrip` (delegate sang thumbnail + player clock), `runCompositionPreflight` (kiểm tra composition, fonts, assets, readiness barriers), và nối font preflight vào `dapi/handlers/check.ts`. `@orbital/runtime` check exit 0 & test pass (16 files, 90 passed, 1 pre-existing skipped; 3/3 services tests pass), `@orbital/web` check exit 0. |
| 2026-12-20 | S5-01 | antigravity (Orca worker) | DONE | packages/runtime/src/timeline/state.ts, packages/runtime/src/timeline/index.ts, packages/runtime/src/timeline/state.test.ts, packages/runtime/src/index.ts | Implement `TimelineState` v1 (`TimelineTimebase`, `TimelineTiming`, tracks, items, assetRef, transform, effects, markers, selection), `validateTimelineState` diagnostics, và `serializeTimelineState`/`restoreTimelineState` không mất precision. `@orbital/runtime` check exit 0 & test pass (17 files, 93 passed, 1 pre-existing skipped; 3/3 timeline state tests pass). |
| 2026-12-20 | S5-02 | antigravity (Orca worker) | DONE | packages/runtime/src/timeline/commands.ts, packages/runtime/src/timeline/index.ts, packages/runtime/src/timeline/commands.test.ts | Implement `createTimelineCommandManager` (`execute`, `undo`, `redo`, `canUndo`, `canRedo`, `getHistory`, `subscribe`) với shared UI/agent/system `CommandOrigin`, validation qua `validateTimelineState` trước khi commit, và monotonic `revision`. `npm run check --workspace=@orbital/runtime` exit 0 & `npm run test --workspace=@orbital/runtime` pass (18 files, 97 passed, 1 pre-existing skipped; 4/4 command tests pass). |
| 2026-12-20 | S5-03 | antigravity (Orca worker) | DONE | packages/runtime/src/contract/props.ts, packages/runtime/src/contract/index.ts, packages/runtime/src/contract/props.test.ts, packages/encoder/src/interfaces.ts, packages/encoder/src/encoder.ts, packages/encoder/src/manifest.test.ts, apps/cli/src/index.ts, apps/cli/src/contract.test.ts | Implement `parseInputPropsJson`, `serializeInputProps`, `resolveDynamicMetadata`; nối `inputProps`/`resolveMetadata` vào `createEncoder` trước `warmupAssets`/render và ghi vào `RenderManifest`; thêm `--props <file>` cho `render` CLI (trả exit code `2` nếu thiếu/invalid JSON). `@orbital/runtime` check exit 0 & test pass (19 files, 101 passed, 1 pre-existing skipped; 4/4 props tests pass), `@orbital/encoder` check exit 0 & `manifest.test.ts` (4/4) + `frame-hash.test.ts` (5/5) pass, `@orbital/cli` check exit 0, test pass (2 files, 30/30) & build exit 0. |
| 2026-12-20 | S6-01 | antigravity (Orca worker) | DONE | apps/cli/package.json, apps/cli/src/service.ts, apps/cli/src/index.ts, apps/cli/src/service.test.ts | Thêm `"orbital"` bin entry, tạo `createOrbitalService` (`open`, `context`, `check`, `capture`, `render`, `history`) với `@orbital/dapi` schema, `CliEnvelope` v1, ANSI-free plain JSON output và `error.remediation` trên mọi lỗi; chuyển `program.name("orbital")` và thêm `orbital history`. `@orbital/cli` check exit 0, test pass (3 files, 34/34: `service.test.ts` 4/4, `contract.test.ts` 8/8, `byok.test.ts` 22/22) & build exit 0. |
| 2026-12-20 | S6-02 | antigravity (Orca worker) | DONE | apps/cli/src/production-loop.ts, apps/cli/src/production-loop.test.ts | Implement `collectProjectContext`, `evaluateLoopCompletion`, và `runAgentProductionLoop` theo 7 stage (`context -> plan -> edit -> check -> capture -> inspect -> render`), chặn việc kết luận `succeeded` chỉ từ compile/`check` pass và ghi `RenderLoopSummary` (`changedFiles`, `outputs`, `warnings`, `unresolvedErrors`, `revision`). `@orbital/cli` check exit 0, test pass (4 files, 37/37: `production-loop.test.ts` 3/3, `service.test.ts` 4/4, `contract.test.ts` 8/8, `byok.test.ts` 22/22) & build exit 0. |
| 2026-12-20 | S6-03 | antigravity (Orca worker) | DONE | apps/desktop/docs/skills/orbital.md, apps/desktop/docs/skills/orbital-compose.md, apps/desktop/docs/skills/orbital-check.md, apps/desktop/docs/skills/orbital-capture.md, apps/desktop/docs/skills/orbital-render.md, apps/cli/src/skills.test.ts | Tạo bộ 5 P0 agent skill (`/orbital`, `/orbital-compose`, `/orbital-check`, `/orbital-capture`, `/orbital-render`) đủ 7 section chuẩn (Trigger, Input, Tool Contract, Output Schema, Verification, Recovery, User Confirmation Required), `schemaVersion: 1`, và exit codes `0/2/3/4`. `@orbital/cli` check exit 0 & test pass (5 files, 42/42: `skills.test.ts` 5/5, `production-loop.test.ts` 3/3, `service.test.ts` 4/4, `contract.test.ts` 8/8, `byok.test.ts` 22/22). |
| 2026-12-20 | S7-01 | antigravity (Orca worker) | DONE | apps/cli/src/registry.ts, apps/cli/src/index.ts, apps/cli/src/registry.test.ts | Implement source-editable registry (`REGISTRY_SCHEMA_VERSION = 1`, `searchRegistry`, `addRegistryBlock`) với 2 standalone block (`lower-third-basic`, `title-card-basic`) không phụ thuộc registry package, và nối `orbital registry search`/`add` dùng `CliEnvelope` v1 + overwrite protection. `@orbital/cli` check exit 0, test pass (6 files, 44/44: `registry.test.ts` 2/2, `skills.test.ts` 5/5, `production-loop.test.ts` 3/3, `service.test.ts` 4/4, `contract.test.ts` 8/8, `byok.test.ts` 22/22) & build exit 0. |
| 2026-12-20 | S7-02 | antigravity (Orca worker) | DONE | docs/brand/FRAME.md, tests/fixtures/orbital-basic/FRAME.md, apps/cli/src/design-tokens.ts, apps/cli/src/design-tokens.test.ts | Tạo `docs/brand/FRAME.md` đủ 7 section chuẩn và `tests/fixtures/orbital-basic/FRAME.md`; implement `DESIGN_TOKENS_VERSION = 1`, `DEFAULT_FRAME_TOKENS`, WCAG 2.1 `contrastRatio`, và `validateDesignTokens` kiểm tra safe-area, typography scale, frame-driven motion, caption limits, hex colors và contrast >= 4.5. `@orbital/cli` check exit 0, test pass (7 files, 48/48: `design-tokens.test.ts` 4/4, `registry.test.ts` 2/2, `skills.test.ts` 5/5, `production-loop.test.ts` 3/3, `service.test.ts` 4/4, `contract.test.ts` 8/8, `byok.test.ts` 22/22) & build exit 0. |
| 2026-12-20 | S8-01 | antigravity (Orca worker) | DONE | apps/cli/src/catalog-blocks.ts, apps/cli/src/registry.ts, apps/cli/src/catalog-blocks.test.ts, apps/cli/src/registry.test.ts | Mở rộng catalog lên đủ 5 P2 blocks (`lower-third-basic`, `title-card-basic`, `captions-karaoke`, `transition-wipe`, `chart-bar-animated`), mỗi block có standalone component + preview `.tsx` (không phụ thuộc registry, không dùng `Date.now`/`Math.random`), `defaultProps`, `preview`, và `fixtureRender`. `@orbital/cli` check exit 0, test pass (8 files, 51/51: `catalog-blocks.test.ts` 3/3, `registry.test.ts` 2/2, `design-tokens.test.ts` 4/4, `skills.test.ts` 5/5, `production-loop.test.ts` 3/3, `service.test.ts` 4/4, `contract.test.ts` 8/8, `byok.test.ts` 22/22) & build exit 0. |
| 2026-12-20 | S8-02 | antigravity (Orca worker) | DONE | packages/runtime/src/captions/model.ts, packages/runtime/src/captions/preflight.ts, packages/runtime/src/captions/index.ts, packages/runtime/src/captions/captions.test.ts, packages/runtime/src/index.ts | Implement `TranscriptModel` v1 (`createTranscriptModel`, `toSrt`/`fromSrt`, `toVtt`/`fromVtt`, `getActiveWordAt` với word timing) và caption/font preflight (`checkTextOverflow`, `runCaptionAndFontPreflight` phát hiện `FONT_NOT_LOADED`, `TEXT_OVERFLOW`, `EMPTY_CUE`), export qua `@orbital/runtime`. `@orbital/runtime` check exit 0 & test pass (20 files, 105 passed, 1 pre-existing skipped; 4/4 captions tests pass). |
| 2026-12-20 | S8-03 | antigravity (Orca worker) | DONE | apps/cli/src/catalog-regression.ts, tests/fixtures/catalog/golden-blocks.json, apps/cli/src/catalog-regression.test.ts | Implement visual regression suite (`DEFAULT_VISUAL_THRESHOLD`, `assertValidThreshold` với ceiling `MAX_ALLOWED_CHANNEL_DELTA = 2` / `MAX_ALLOWED_MISMATCH_RATIO = 0.005`, `renderCatalogBlockRepresentativeFrame`, `compareRepresentativeBuffers`, `runCatalogVisualRegression`) và golden fixture v1 cho 5 P2 blocks. `@orbital/cli` check exit 0, test pass (9 files, 54/54: `catalog-regression.test.ts` 3/3) & build exit 0. |
| 2026-12-20 | S9-01 | antigravity (Orca worker) | DONE | apps/web/src/lib/local-mode.ts, apps/web/src/app.tsx, apps/web/src/lib/local-mode.test.ts, apps/desktop/src/credentials/oauth-vault.ts, apps/desktop/src/credentials/oauth-vault.test.ts | Implement `getCapabilities`/`canAccessLocalEditor`, cập nhật `AuthGate` trong `app.tsx` để signed-out user vẫn mở/edit/preview/capture/render được (giữ `/login` và `/auth/callback` cho OAuth tùy chọn), và tạo `OAuthTokenVault` dùng Electron `safeStorage` (`0o600`, atomic persist, redacted summary, từ chối plaintext). `oauth-vault.test.ts` (2/2) & `vault.test.ts` pass, `@orbital/desktop` check exit 0, `local-mode.test.ts` (2/2) & `@orbital/web` check exit 0. |
| 2026-12-20 | S9-02 | antigravity (Orca worker) | DONE | apps/desktop/src/sync/payload.ts, apps/desktop/src/sync/payload.test.ts | Implement `assertNoCredentialsInPayload`, `sanitizeSettingsForSync`, `isLocalOnlyMediaV1`, và `buildProjectSyncPayload` (revisioned text source + SHA-256 + metadata, loại credential keys/tokens, giữ media lớn ở `localMedia` local-only trong V1). `src/sync/payload.test.ts` pass (3/3) & `@orbital/desktop` check exit 0. |
| 2026-12-20 | S9-03 | antigravity (Orca worker) | DONE | apps/desktop/src/sync/offline-queue.ts, apps/desktop/src/sync/offline-queue.test.ts | Implement `createOfflineSyncQueue` (`enqueue`, `flush`, `resolveConflict`, `getSnapshot`) với bounded retry (`queued` -> `retry_scheduled` -> `failed`), không chặn local editing khi offline, và conflict detection mặc định `policy: 'manual'` (không tự ghi đè source, chỉ resolve qua `'keep-local' \| 'keep-remote' \| 'fork-copy'`). `offline-queue.test.ts` (3/3) & `payload.test.ts` (3/3) pass, `@orbital/desktop` check exit 0. |
| 2026-12-20 | S10-01 | antigravity (Orca worker) | BLOCKED | apps/desktop/scripts/packaged-smoke.mjs, docs/release/S10-01-PACKAGED-SMOKE.md | Headless bundle, packaged CLI và clean-profile launch/exit pass, nhưng chưa có bằng chứng interactive GUI mở project, preview, capture và render trên package thật. |
| 2026-12-20 | S10-02 | antigravity (Orca worker) | BLOCKED | docs/skills/orbital*.md, apps/cli/src/skills.test.ts, apps/desktop/src/upgrade-profile.test.ts, docs/release/S10-02-SIGNING-UPDATER-UPGRADE.md | Local audit and upgrade tests pass, but production signing/notarization and live updater feed remain HOLD, so the release acceptance is incomplete. |
| 2026-12-20 | S10-03 | antigravity (Orca worker) | DONE | docs/release/BETA-RELEASE-EVIDENCE.md | Tổng hợp beta release evidence & Sprint 0-10 acceptance checklist (`HOLD` cho signing/notarization, interactive packaged GUI QA, và live GitHub Releases updater feed); dọn `apps/desktop/out` và chạy lại `@orbital/runtime`, `@orbital/cli`, `@orbital/encoder` verification suites. |
| 2026-12-20 | S8-S10 review | review_s8_s10 | PASS with HOLD | apps/cli/src/catalog-blocks.test.ts, apps/cli/src/catalog-regression.test.ts, packages/runtime/src/captions/captions.test.ts, apps/desktop/src/credentials/oauth-vault.test.ts, apps/desktop/src/sync/payload.test.ts, apps/desktop/src/sync/offline-queue.test.ts, apps/desktop/src/upgrade-profile.test.ts | Focused checks passed: CLI catalog 6/6, runtime captions 4/4, desktop vault/sync/upgrade 10/10, plus CLI/runtime/desktop type checks. S10-02 remains BLOCKED pending production signing/notarization and live updater verification. |
| 2026-12-20 | Review S4-01..S7-02 | Codex worker | VERIFIED | `packages/runtime/src/player/{composition-player,services}.test.ts`, `packages/runtime/src/timeline/{state,commands}.test.ts`, `apps/cli/src/{production-loop,registry,design-tokens,skills}.test.ts` | Đối chiếu implementation với acceptance của CompositionPlayer, timeline state/command history, production loop, CLI registry và FRAME/design tokens. Verification hẹp pass: runtime 4 files / 13 tests, CLI 4 files / 14 tests; `npm run check --workspace=@orbital/runtime` và `npm run check --workspace=@orbital/cli` exit 0. Các trạng thái S4-01..S7-02 giữ DONE theo evidence hiện có. |
| 2026-12-20 | Review S0-01..S3-03 | review_s0_s3 | DONE | `npm run check --workspace=@orbital/runtime`, `npm run check --workspace=@orbital/encoder`, `npm run check --workspace=@orbital/cli`; `npx vitest run packages/runtime/src/contract/composition.test.ts packages/runtime/src/contract/fixture.test.ts packages/runtime/src/clock/frame-clock.test.ts packages/runtime/src/readiness/barrier.test.ts packages/runtime/src/readiness/lifecycle.test.ts packages/runtime/src/readiness/diagnostics.test.ts packages/runtime/src/contract/deterministic-render.test.ts packages/encoder/src/frame-hash.test.ts packages/encoder/src/manifest.test.ts apps/cli/src/contract.test.ts` (10 files, 57 passed) | Đối chiếu lại baseline, contract/fixture, frame clock, readiness, deterministic render, frame hash/golden, progress/manifest và CLI contract. Acceptance của S0-01 đến S3-03 có evidence trong source/test/fixture hiện có. Lưu ý `@orbital/encoder` không khai báo script `test`, nên verification encoder dùng Vitest từ root. |
| 2026-12-20 | Wave 1 wiring + Wave 2 release verification (`0.216.1-beta.5`) | antigravity (Release Verification Engineer) | S10-01 BLOCKED / S10-02 BLOCKED | apps/desktop/scripts/packaged-smoke.mjs, docs/release/S10-01-PACKAGED-SMOKE.md, docs/release/S10-02-SIGNING-UPDATER-UPGRADE.md, docs/release/BETA-RELEASE-EVIDENCE.md | Wave 1 đã nối `registry verify --json` và `tokens validate --json` vào CLI; Wave 2 build & package `@orbital/desktop@0.216.1-beta.5` qua `SKIP_SIGN=1 npm run package --workspace=@orbital/desktop` (`package-local.mjs`, exit `0`) và chạy `node apps/desktop/scripts/packaged-smoke.mjs` PASS (bundle layout, `--help` gồm `tokens`, `registry search --json`, `registry verify --json`, `tokens validate --json`, clean-profile Electron launch/exit). Interactive DAPI probe `tests/fixtures/orbital-basic`: `open` ok (`orbital-basic-v1`), `check`/`capture` trả `RENDER_ERROR` (`No such node: "orbital-basic-v1"`, `EADDRINUSE` `127.0.0.1:3274`), chưa có unlocked GUI preview/WebCodecs render nên `S10-01` giữ `BLOCKED` (`HOLD`). `S10-02` giữ `BLOCKED` (`HOLD`) do chưa có production signing/notarization và live GitHub Releases updater feed. Đã dọn `apps/desktop/out` và tiến trình test. |
| 2026-12-20 | Wave 2 Packaged E2E Smoke (`0.216.1-beta.5`) | antigravity (Packaged E2E Smoke Engineer) | S10-01 DONE / S10-02 BLOCKED | apps/desktop/scripts/packaged-smoke.mjs, docs/release/S10-01-PACKAGED-SMOKE.md, docs/release/BETA-RELEASE-EVIDENCE.md, tests/fixtures/orbital-basic/ | Khôi phục `tests/fixtures/orbital-basic/{index.tsx,package.json}` về trạng thái sạch; cập nhật `packaged-smoke.mjs` kiểm tra thêm `context --dir tests/fixtures/orbital-basic --json` (`schemaVersion: 1`, `status: "ok"`). Build & package `@orbital/desktop@0.216.1-beta.5` (`SKIP_SIGN=1`, 25s, exit `0`) và chạy `packaged-smoke.mjs` PASS. Chạy interactive packaged E2E trên `Orbital Studio.app` thật với bản sao tạm `orbital-basic` và profile sạch (DAPI `127.0.0.1:3274` ready sau `505ms`): `open` (`218ms`, `orbital-basic-v1`), `context` (`257ms`), `check wval4n` (`208ms`, 5 nodes, 0 issues), `capture wval4n --times 0s` (`255ms`, `0f.png` `73,421` bytes), `render wval4n` (`2479ms`, `orbital-basic.mp4` `234,054` bytes, `1920x1080` `avc`/`aac`) đều exit `0`. Đánh dấu `S10-01` `DONE`; giữ `S10-02` `BLOCKED` (`HOLD` signing/notarization & live GitHub Releases updater feed). Đã dọn `apps/desktop/out`, thư mục tạm và tiến trình test. |
| 2026-12-20 | S11-01 | Codex worker | DONE | `packages/ai-providers/src/source.ts`, `packages/ai-providers/src/source.test.ts`, `packages/desktop-host/src/main-channels.ts`, `apps/desktop/src/ai-source.ts`, `apps/desktop/src/dapi/server.ts` | Thêm source `voicestudio-local`, `byok`, `orbital-cloud`, metadata job đã loại credential, guard cấm local/BYOK fallback sang Cloud, và wiring source selection Electron IPC. `@orbital/ai-providers` check/test pass, `@orbital/desktop` check pass, focused tests 39/39 pass. |
| 2026-12-20 | S11-02 | Codex worker | DONE | `apps/desktop/src/voicestudio/discovery.ts`, `apps/desktop/src/voicestudio/discovery.test.ts` | Probe loopback `/health`, `/mcp`, speech metadata và bốn engine endpoints, có timeout/AbortSignal, stdio metadata, capability/device reporting, redaction và kiểm tra `OMNIVOICE_MCP_BASE_PATH`. `@orbital/desktop` check pass, focused tests 4/4 pass. |
| 2026-12-20 | S11-03 | Codex worker | DONE | `apps/desktop/src/voicestudio/speech.ts`, `apps/desktop/src/voicestudio/speech.test.ts` | Chuẩn hóa transcript giữ segment/word timing/speaker và báo rõ thiếu word timing; thêm typed MCP calls `transcribe`, `list_voices`, `generate_speech`, chỉ chấp nhận WAV/OGG/Opus và trả asset bytes/metadata deterministic cho project library import. Focused tests 4/4 và strict check module pass. Full desktop check còn lỗi DOM/runtime có sẵn ngoài phạm vi task. |
| 2026-12-20 | S11-04 | Codex worker | DONE | `apps/desktop/src/voicestudio/semantic-listen.ts`, `apps/desktop/src/voicestudio/semantic-listen.test.ts` | Chạy transcribe trước rồi gửi transcript tới LLM local/BYOK đã chọn, hỗ trợ raw audio chỉ khi explicit, trả answer cùng evidence timestamps hoặc `evidenceStatus: none`, và chặn Orbital Cloud fallback. Focused tests 4/4 và strict check module pass. |
| 2026-12-20 | S11-05 | Codex worker | DONE | `apps/desktop/src/voicestudio/dubbing.ts`, `apps/desktop/src/voicestudio/dubbing.test.ts` | Thêm adapter HTTP/MCP-neutral cho ingest, transcribe, translate, timing-fit, TTS, preview, QC, export; poll/cancel với trạng thái pending/running/done/failed/cancelled; validate timeline, subtitle/audio/video outputs và giữ source project nguyên vẹn khi lỗi hoặc cancel. Focused tests 4/4 và strict check module pass. |
| 2026-12-20 | S11-06 | Codex worker | DONE | `packages/ai-providers/src/source-selection.ts`, `packages/ai-providers/src/source-selection.test.ts`, `packages/ai-providers/src/index.ts` | Thêm provider/source/model/cost selection rõ ràng cho VoiceStudio local, BYOK và Orbital Cloud, lọc capability catalog, loại credential fields khỏi metadata và giữ key storage qua CredentialVault/safeStorage boundary. `@orbital/ai-providers` check pass, test pass 57/57. |
| 2026-12-20 | S12-01 | Codex + screenplay subagents | DONE | `packages/screenplay/` | Tạo screenplay contract v1, Fountain parser/serializer, fixture ba scene và tests cho parse, round-trip, malformed input, unknown syntax và source ranges. `npm run check --workspace=@orbital/screenplay`, `npm run test --workspace=@orbital/screenplay` (6/6) và `git diff --check` đều pass. |
