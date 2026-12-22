# Worker spec template — một nhóm biên tập

Thay `<…>`. Ghi ra file rồi `--spec-file` (Orca) hoặc dùng làm prompt Agent.

```text
Rebuild <SERIES> <EP> group "<Nhóm>" (beats S<a>–S<b>, <t0>–<t1> s) as cinematic film, exactly in the approved style of beats <beat mẫu>.

First read the skill: <whygrain-studio>/.agents/skills/whygrain-film/SKILL.md (method, invariants, acceptance rules). Then the Orbital docs page skills/editor.md.

Episode folder (edit only here): <đường dẫn tuyệt đối>
Review copy Orbital opens: /tmp/whygrain-<ep>-review   Scene id: <scene-id>
Read first, in order:
1. FILM-RECIPE.md — the approved method. Follow it to the letter.
2. film-treatment.md — the shot list for your beats.
3. whygrain/<ep>/build/generate-scenes.mjs — study filmBeat(<beat mẫu>) as the reference; then whygrain/<ep>/build/film-kit.mjs.
4. storyboard.md rows for your beats (timing; do not edit).

Do:
- Replace beat(<a>)…beat(<b>) with filmBeat(<a>)…filmBeat(<b>) per the treatment, reusing the film kit.
- New locations go into film-kit.mjs as reusable builders at their fixed place in the same world. Do not change how already-approved beats look; re-capture 2 frames of the reference beats to prove it.
- Shared kit, storyboard, script, audio, Episode.tsx untouched. Never hand-edit scenes/*.tsx. No on-screen text beyond the recipe's text rule.
- Before capturing: diffusion context --json must show /tmp/whygrain-<ep>-review open; if not, diffusion open --background /tmp/whygrain-<ep>-review --json.
- cd <đường dẫn tuyệt đối> && node whygrain/<ep>/build/generate-scenes.mjs
- rsync -a --delete <đường dẫn tuyệt đối>/whygrain/ /tmp/whygrain-<ep>-review/whygrain/
- diffusion check <scene-id> --json (PASS, record node count)
- diffusion capture <scene-id> --times <mỗi 2 s, từng đối số riêng> --resolution 540 --per-sheet 9 -o /tmp/<ep>-<a>-<b> --json
- View every sheet image; iterate until the recipe's acceptance list holds. Never export/render, never diffusion generate.
- Append a production-log.md section; set this group to "dựng xong, chờ review" in FILM-RECIPE.md. Do not commit.

Rejected before: one generic frame for many beats; shot descriptions printed on screen; PASS reported without syncing the review copy.

Return only: status, files changed, check result + node count, capture sheet paths, candid weak points, key decisions. No source dumps.
```
