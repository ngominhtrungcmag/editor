<!-- Bản sao từ whygrain-studio/.agents/skills/whygrain-film/SKILL.md — sửa ở đó rồi chép lại đây. -->

# WhyGrain film — dựng tập như một bộ phim

Kỹ năng này ghi lại cách SILO EP04 được làm lại từ "49 diorama + infographic dán tường" thành film (pilot S01, chủ kênh duyệt 2026-12-21). Dùng kèm skill `editor` (Orbital Studio): đọc [editor.md](editor.md) trước, rồi theo các bước dưới.

Repo Studio: `<whygrain-studio>`. Mọi đường dẫn dưới đây tính từ gốc repo này. Bản canonical của skill: `<whygrain-studio>/.agents/skills/whygrain-film/` (Claude đọc qua `.claude/skills`, Codex qua `.agents/skills`, AGY qua `~/.gemini/antigravity/skills`; bản sao trong app docs là `skills/whygrain-film.md`). Sửa ở đây rồi đồng bộ bản sao.

**Bản mẫu tham chiếu** (đọc code thật, đừng đoán):
`sources/whygrain-the-silo-universe/whygrain-the-silo-universe/episodes/season-01/ep-04/`
- `film-treatment.md` — chẩn đoán + ngữ pháp film + shot list 49 beat
- `FILM-RECIPE.md` — công thức đã duyệt + hàng đợi nhóm cảnh
- `whygrain/ep04/build/film-kit.mjs` — world, camera rig, đèn, cast
- `whygrain/ep04/build/generate-scenes.mjs` — `filmBeat(1..4)` là chuẩn chất lượng
- Scene id: `silo-ep04-main` (`<scene id=…>` trong `whygrain/ep04/Episode.tsx`)

## Bất biến (không bao giờ đổi)

- Kịch bản, WAV lời đọc, `storyboard.md` (số beat theo §8 production-standard, mốc giây), mix audio, tên file scene, `Episode.tsx`.
- Kit dùng chung của series (vd. `brand/WHYGRAIN-SILO-Style-Kit-V1/generator/silo-v4.mjs`) chỉ đọc; helper mới để trong module EP-local.
- Không sửa tay `scenes/*.tsx` — sửa generator rồi sinh lại.
- 0 credit: không `diffusion generate`, không export/render khi chưa được yêu cầu. Xem bằng `check` + `capture`.
- Orbital không mở thư mục Documents (iCloud): làm trên bản review ở `/tmp/whygrain-<ep>-review` và rsync sang.
- Snapshot trước mỗi bước lớn: `tar czf cache/v1-backup/<ep>-<nhãn>-<ngày>.tgz whygrain …` (file episode thường untracked, git không giữ hộ).

## Audio workflow (bắt buộc trước khi nghiệm thu)

- Kiểm tra audio thật trước khi sửa JSX. Dùng `ffprobe` cho WAV/MP3 để xác nhận file có audio track, thời lượng, sample rate và channels. File có trong `audio/` hoặc `audio/LICENSES.csv` chưa có nghĩa là file đã được gắn vào timeline.
- Đếm và đọc tất cả `<audio>` trong `whygrain/<ep>/Episode.tsx`. Lời đọc, nhạc nền và SFX phải có node riêng, `src` tương đối với thư mục project và `muted={false}`. `volume={0}` là 0 dB (unity), không phải tắt tiếng. Dùng giá trị âm để hạ gain.
- SFX phải được gắn tại các mốc storyboard hoặc điểm chuyển cảnh có lý do dựng phim. Có thể dùng `room_texture` cho nền không gian theo từng nhóm cảnh, `soft_whoosh` cho cut/match cut và `quiet_release` cho nhịp kết. Không ghi “SFX đã có” trong production log nếu source không có node `<audio>` tương ứng.
- Khi lặp nhạc nền, độ dài source là giới hạn thực tế. Không đặt đoạn timeline dài hơn source tự nhiên rồi chờ nó tự lặp. Dùng các đoạn liên tiếp có biên trùng nhau (`0→64`, `64→128`, …) hoặc tạo một asset dài hơn. Giữ volume nhất quán giữa các đoạn, chỉ đổi mức khi có chủ ý và ghi rõ lý do.
- Không sửa tay `scenes/*.tsx` được sinh bởi generator chỉ để thêm audio. Audio master nên nằm trong `Episode.tsx` hoặc module audio EP-local, để lần sinh scene sau không làm mất lớp âm thanh.
- Nghiệm thu audio gồm ba lớp. Kiểm tra source bằng `ffprobe`, kiểm tra cấu trúc bằng `diffusion check`, rồi nghe hoặc capture tại đầu tập, một điểm giữa, các điểm chuyển cảnh và đoạn kết. Nếu Orbital chưa chạy, ghi rõ `APP_NOT_RUNNING` và giữ gate audio ở trạng thái HOLD.

## Quy trình

### 0. Điều kiện trước khi dựng (dừng nếu không đạt)
- **Mật độ cảnh §8**: đối chiếu căn cứ kịch bản ghi trong `storyboard.md` với kịch bản hiện hành (`sources/whygrain-project-lib/docs/production-standard/README.md` §8). Lệch → không dựng; ghi vào `docs/scene-density-queue.md` và báo người điều phối.
- **Có generator chưa**: tập phải có `whygrain/<ep>/build/generate-scenes.mjs` sinh ra `scenes/*.tsx`. Chưa có (scene viết tay, series khác) → bước đầu tiên là dựng generator giữ nguyên tên file scene và mốc storyboard, để chủ kênh duyệt; không sửa tay scene thay cho generator. Không chắc → dừng và hỏi.
- **Kit series**: SILO dùng `brand/WHYGRAIN-SILO-Style-Kit-V1/generator/silo-v4.mjs`. Series khác: tìm kit tương ứng trong `brand/`; không có thì helper để trong module EP-local, không tự tạo kit dùng chung.
- **Bản review cho Orbital** (lần đầu mỗi tập):
  ```sh
  rsync -a --delete --exclude cache/ <ep-dir>/ /tmp/whygrain-<ep>-review/
  diffusion open --background /tmp/whygrain-<ep>-review --json   # project phải đang mở thì check/capture mới chạy
  diffusion context --json                                       # xác nhận folder đang mở đúng bản review
  grep -o '<scene id="[^"]*"' <ep-dir>/whygrain/<ep>/Episode.tsx # scene id cho check/capture
  ```
  Các lần sau chỉ rsync thư mục `whygrain/`. Orbital chỉ mở một project một lúc: trước khi capture luôn `diffusion context --json` để chắc đang mở đúng bản review.

### 1. Chẩn đoán bằng capture
`diffusion capture <scene> --times <~35 mốc trải đều> --resolution 540 --per-sheet 9` rồi xem từng sheet. Dấu hiệu "chưa ra film":
1. Mọi beat cùng một khung hộp sân khấu (viền dày, tường hậu, sàn phối cảnh) → slideshow.
2. Không cảm được bối cảnh/thế giới của series (quy mô, địa lý, ánh sáng đặc trưng).
3. Ý tưởng là bar/node/nhãn dán tường thay vì người làm việc trong không gian; chữ thừa, chữ chồng.
4. Camera đứng yên / chỉ drift chung; mỗi beat cắt sang phòng không liên quan.

### 2. Viết treatment (bản thiết kế, trước khi code)
Tạo `film-treatment.md` trong episode theo [treatment-template.md](../guides/whygrain-film/treatment-template.md): chẩn đoán, 8 luật ngữ pháp film, bảng địa điểm cố định trong thế giới, shot list 2–3 shot/beat theo mốc storyboard. Đây là phần của kiến trúc sư/đạo diễn — không giao cho worker tự nghĩ.

### 3. Dựng film kit EP-local
Một module `whygrain/<ep>/build/film-kit.mjs` gồm 5 khối (xem EP04):

| Khối | Hàm mẫu EP04 | Vai trò |
|---|---|---|
| Thế giới | `buildWorld(rig,{stencils,rooms})`, room builders (`roomA`, `roomB`, `ROOMS`) | Một không gian liên tục trong toạ độ composition; mọi địa điểm ở vị trí cố định; màu theo vùng (EP04: dải tầng trên xám-xanh, giữa vàng ấm, dưới hổ phách, đáy đỏ sẫm). |
| Camera | `makeRig(d, shots)`, `follow(actor,…)`, `EZ` + `bezier` | Shot = hàm `u → {fx, fy, s}` (điểm nhìn + độ phóng) trên world; 2–3 shot/beat; cắt cứng = camera nhảy, fade 8 ms (fade dài để lại khung tối nửa vời). |
| Chiều sâu | `nearRect(rig,…,blur)`, `rig.only(i,…)` | Tiền cảnh tối mờ trôi nhanh hơn chủ thể (parallax), riêng cho từng shot; sương xa trong world. |
| Ánh sáng | `lampFixture`, `cone`, `dust`, `flicker`, keyframe ON/OFF | Đèn có quầng + bụi, chập chờn ở vùng tối; chu kỳ sáng của thế giới (bật đầu tập, tắt cuối tập). Grain: `texture()` (từ kit series `silo-v4.mjs`); dải tối dưới phụ đề: `captionShade()` (hàm cục bộ trong `generate-scenes.mjs`). |
| Nhân vật | `createCast(humanFrames)` → `actor({segs})` | Cast cố định, nhận ra được (EP04: A áo sáng, B băng tay đỏ, thợ máy, quản lý, trẻ). `segs` theo giây `t:[từ, đến]`: `morph` (ngồi→đứng), `walk{to,cycles}`, `reach`, `pose`, `flip`. Nhân vật làm đúng động từ của lời đọc. |

Beat được ghép bằng `filmBeat(n, d => composeBeat(rig, world, {actors, lights, near, after}))`, trả `{caption, mid, fore}`.

### 4. Pilot 3–4 beat đầu → chủ kênh duyệt → đóng băng công thức
- Dựng hook (≈1 phút), capture ≥ 1 ảnh/2 s, tự review, rồi trình chủ kênh kèm điểm yếu thật.
- Khi duyệt: viết `FILM-RECIPE.md` (dây chuyền, 5 khối với ví dụ beat đã duyệt, luật hình, lệnh, nghiệm thu, bảng hàng đợi) và snapshot bản đã duyệt.

### 5. Triển khai theo nhóm biên tập
- Mỗi lần **một** worker sửa, **một** nhóm (4–7 beat): chung một generator và Orbital chỉ capture một project cùng lúc.
- Spec worker theo [worker-spec-template.md](../guides/whygrain-film/worker-spec-template.md).
- Sau mỗi nhóm, người điều phối tự kiểm: xem diff thật (không tin tóm tắt), mở capture của nhóm, capture lại 2 khung beat mẫu để chắc chuẩn không bị đổi, rồi mới chạy nhóm kế. Cập nhật hàng đợi trong `FILM-RECIPE.md` và `production-log.md`.

## Luật hình (nghiệm thu mỗi beat)

1. Đọc ra ngay đang ở đâu trong thế giới; khoảng cách trên màn hình là khoảng cách thật.
2. 2–3 shot/beat, cắt theo chuyển động hoặc match cut; ít nhất 1 cận cảnh chi tiết (tay, chân trên bậc, kim đồng hồ, tờ giấy).
3. Hai capture liền nhau khác nhau rõ do camera; không đứng yên quá ~2 s; easing có chủ đích (chậm-vào-chậm-ra, nặng cho cú cẩu dài).
4. Người đọc rõ trên nền; không đen-trên-đen; tối nhưng kiến trúc vẫn đọc được.
5. Chữ chỉ gồm: phụ đề dưới (cột Nhãn storyboard), mốc vị trí trong cảnh (số tầng…), chữ diegetic (tờ thông báo, màn hình, phấn). Số liệu lời đọc nhắc tới hiện bằng vật thể (đồng hồ, vạch phấn, màn hình).
6. Ý trừu tượng diễn bằng vật thật trong thế giới (cáp sáng = mạng lưới; màn hình điều khiển = bản đồ lớp; cân treo = cân nhắc; bản vẽ trên bàn match cut sang không gian thật).
7. `diffusion check` PASS; ghi tổng node (EP04: ~3.700 sau pilot, ~4.300 sau nhóm 2; giữ toàn tập < ~12.000).

**Loại ngay nếu thấy:** một khung chung cho nhiều beat; mô tả shot in lên hình ("lamp pullback"…); khung hộp sân khấu; infographic dán tường; worker báo PASS mà chưa rsync bản review hoặc capture chỉ ra 1 khung.

## Giao việc cho worker (Codex, AGY qua Orca)

Người điều phối (Claude) giữ treatment, review và quyết định; worker chỉ dựng **một nhóm** theo spec.

| Vai trò | Lệnh Orca |
|---|---|
| Dựng nhóm (mặc định) | `--agent codex --model gpt-6-luna --effort xhigh` |
| Dựng nhóm (AGY) | `--agent antigravity --model gemini-3.8-flash-high` |
| Review / soi chéo nhóm (chỉ đọc) | `--agent antigravity --model claude-sonnet-5-5-low` hoặc `--agent claude` |

```sh
orca orchestration worker-start --run <run> --spec-file <spec> --worktree current --agent <agent> --model <model> [--effort <level>] --json
orca orchestration check --wait --types "worker_done,escalation,question" --timeout-ms 900000 --json
```

- `--effort` chỉ đi kèm `--model`. Không dùng effort thấp cho việc dựng: EP04 `gpt-6.3-astra` effort low trả về stub 22 dòng và bị loại; `gpt-6.2-sol` xhigh làm đạt nhóm S02 (dùng khi chủ kênh gọi tên); worker Sonnet (`coder`) làm đạt pilot. AGY: dùng `--agent antigravity`, không phải `agy` (lỗi `agent_unconfigured`); không khởi động được thì báo lỗi, không tự đổi agent.
- Spec theo [worker-spec-template.md](../guides/whygrain-film/worker-spec-template.md). Dòng đầu spec luôn bắt worker đọc file skill này bằng đường dẫn tuyệt đối — không trông vào việc agent tự phát hiện skill.
- Spec luôn có đường dẫn tuyệt đối (worker từng rsync sai thư mục), mốc capture truyền từng đối số, và yêu cầu worker mở xem từng sheet.
- Worker chỉ trả: trạng thái, file đổi, check + node, đường dẫn capture, điểm yếu thật, quyết định chính. Không dán source.
- Không commit/push nếu chủ kênh chưa yêu cầu.
