# Treatment template — `film-treatment.md`

```markdown
# <EP> — Film treatment v<N> · "<tên tập>"

Status: director's brief (<ngày>). Replaces <mô tả bản cũ>.
Unchanged: script, narration WAV, storyboard.md timing (<số> beats, §8), captions column, audio mix, scene file names.
Style: <chuẩn mỹ thuật series>; original concept art, not canon.

## Why the current picture does not read as film (capture review <mốc>)
1. … (khung lặp lại / slideshow)
2. … (thiếu thế giới của series)
3. … (infographic thay cho hành động; lỗi chữ)
4. … (camera đứng; cắt không địa lý)

## Film grammar (rules for every shot)
1. One world, one geography — <không gian chính> + bảng địa điểm cố định:
   - <vùng 1> (<chất liệu, ánh sáng>): <địa điểm @ vị trí>, …
   - <vùng 2> …
2. The camera is a real camera — <các kiểu move>, easing chậm-vào-chậm-ra; không giữ > ~2 s.
3. Coverage — 2–3 shot/beat (≈5–8 s), cắt theo hành động/match cut, đổi cỡ cảnh EWS/WS/MS/CU/ECU, ≥ 1 cận chi tiết.
4. Depth and light — 4 lớp (tiền cảnh tối mờ / chủ thể / trung cảnh / sương xa); quầng đèn, bụi, chập chờn; chu kỳ sáng của thế giới.
5. People, not icons — cast cố định: <tên · dấu nhận diện> …
6. Text budget — chỉ phụ đề dưới, mốc vị trí, chữ diegetic; số liệu lời đọc hiện bằng vật thể; ghi chú concept một lần.
7. Transitions — cắt cứng theo chuyển động; các match cut liệt kê dưới; không crossfade giữa nơi không liên quan.
8. Abstract ideas live inside the world — <ý trừu tượng → vật thật> …

## Shot list (times from storyboard.md)
### <Nhóm biên tập 1> (S01–S0x)
- **S01** <shot 1: cỡ cảnh + camera + hành động> → <cắt/match> → <shot 2> …
- **S02** …

## Implementation constraints
- Edit the generator, not generated files; keep storyboard parsing, groups, output names.
- Shared kit read-only; new helpers in an EP-local module.
- Node budget; zero credit; verify with check + capture on the /tmp review copy.
```
