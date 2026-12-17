// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { link, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { insertProbe } from './bundle.mjs'
import { coveredMs, processTree, stats } from './measure.mjs'
import { digest, readInput, sandbox, stageProject } from './stage.mjs'

assert.deepEqual(stats([30, 10, 40, 20]), { n: 4, median: 25, p95: 40 })
assert.deepEqual(stats([]), { n: 0, median: null, p95: null })
assert.equal(coveredMs(0, 10, [[8, 12], [1, 3], [2, 4], [-1, 2], [2, 3]]), 6)
assert.equal(insertProbe('a b', 'a', '$&'), '$& b')
assert.throws(() => insertProbe('a a', 'a', 'b'))
const tree = processTree(`
  30 20  7  1:02.03 /a/esbuild
  50 30  8  1-00:00:02.00 helper
  40 10 99  0:01.00 node
  20 10  9  0:00.12 Electron
  10  1 88  0:00.22 node
  60  1 10  0:00.00 other
`, 20, 10, { 20: 'Browser', 70: 'GPU' })
assert.deepEqual(tree.electron.map(({ pid }) => pid), [30, 50, 20])
assert.deepEqual(tree.orchestration.map(({ pid }) => pid), [40, 10])
assert.deepEqual(tree.missingPids, [70])
assert.equal(tree.electron[0].role, 'esbuild')
assert.equal(tree.electron[1].cpuSeconds, 86402)
assert.equal(tree.observedTreeRssKiB, 24)

const root = await realpath(await mkdtemp(join(tmpdir(), 'editor-r4-check-')))
try {
  const regular = join(root, 'regular')
  await writeFile(regular, 'abc')
  assert.equal(await digest(regular), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  const symbolic = join(root, 'symbolic')
  await symlink(regular, symbolic)
  await assert.rejects(digest(symbolic), /regular input file/)
  const symbolicParent = join(root, 'symbolic-parent')
  await symlink(root, symbolicParent)
  await assert.rejects(digest(join(symbolicParent, 'regular')), /regular input directory/)
  const expected = await lstat(regular, { bigint: true })
  await assert.rejects(readInput(join(symbolicParent, 'regular'), expected), { code: 'ELOOP', syscall: 'open' })
  await assert.rejects(readInput(symbolic, expected), { code: 'ELOOP', syscall: 'open' })
  await link(regular, join(root, 'linked'))
  await assert.rejects(digest(regular), /one link/)
  const episode = join(root, 'collection', 'season', 'episode')
  const fixture = join(root, 'copy')
  const kit = join(root, 'collection/whygrain-stoicism')
  const audio = 'episodes/season-01/ep-02/audio'
  await Promise.all(['assets/visual-library', `${audio}/takes`, `${audio}/music`, `${audio}/sfx`]
    .map((name) => mkdir(join(kit, name), { recursive: true })))
  await writeFile(join(kit, 'assets/visual-library/visual.png'), 'visual')
  await writeFile(join(kit, audio, 'takes/narration-mix48k.wav'), 'narration')
  await writeFile(join(kit, audio, 'takes/unrelated.wav'), 'unused')
  await writeFile(join(kit, audio, 'music/ambient-bed.wav'), 'ambient')
  await writeFile(join(kit, audio, 'sfx/effect.wav'), 'effect')
  await Promise.all(['whygrain/ep02', 'whygrain/lib/components', 'render']
    .map((name) => mkdir(join(episode, name), { recursive: true })))
  await mkdir(join(root, 'whygrain-project-lib/src'), { recursive: true })
  const imports = [
    ['whygrain/ep02/Episode.tsx', '../../../../../whygrain-project-lib/src/brand'],
    ['whygrain/ep02/Shorts.tsx', '../../../../../whygrain-project-lib/src/brand'],
    ['whygrain/lib/components/outro.tsx', '../../../../../../whygrain-project-lib/src/brand'],
  ]
  await Promise.all(imports.map(([name, path]) => writeFile(join(episode, name), `import '${path}';`)))
  await writeFile(join(root, 'whygrain-project-lib/src/brand.ts'), 'export {}')
  await writeFile(join(episode, 'index.tsx'), 'export {}')
  await writeFile(join(episode, 'whygrain/ep02/timeline.json'), JSON.stringify({ take: 'narration.wav' }))
  await writeFile(join(episode, 'whygrain/ep02/sound-cues.json'), JSON.stringify([
    { src: `.studio-kit/${audio}/music/ambient-bed.wav` },
    { src: `.studio-kit/${audio}/sfx/effect.wav` },
  ]))
  await writeFile(join(episode, 'package.json'), '{}')
  await writeFile(join(episode, 'render/ep02-alnilam-preview.mp4'), 'preview')
  await writeFile(join(episode, 'render/ep02-alnilam.mp4'), 'full')
  await symlink(regular, join(episode, '.studio-kit'))
  await symlink(regular, join(episode, 'render/other.mp4'))
  const staged = await stageProject(episode, fixture, 2160)
  assert.equal(staged.media, 'render/ep02-alnilam.mp4')
  assert(!staged.files.some(({ path }) => /unrelated|other.mp4|preview/.test(path)))
  assert.equal(await readFile(join(fixture, imports[0][0]), 'utf8'), "import '../../whygrain-project-lib/src/brand';")
  assert(staged.files.some(({ path }) => path === `.studio-kit/${audio}/takes/narration-mix48k.wav`))
  assert(staged.files.some(({ path }) => path === `.studio-kit/${audio}/sfx/effect.wav`))
  assert.equal(await staged.verify(), staged.files.length)
  const selected = join(episode, staged.media)
  await unlink(selected)
  await assert.rejects(stageProject(episode, join(root, 'missing-render'), 2160), { code: 'ENOENT' })
  await symlink(join(episode, 'render/ep02-alnilam-preview.mp4'), selected)
  await assert.rejects(stageProject(episode, join(root, 'linked-render'), 2160), /regular render file/)
  await unlink(selected)
  await writeFile(selected, 'full')
  await unlink(join(kit, audio, 'sfx/effect.wav'))
  await assert.rejects(stageProject(episode, join(root, 'missing-cue'), 2160), { code: 'ENOENT' })
  await writeFile(join(kit, audio, 'sfx/effect.wav'), 'effect')
  await writeFile(join(episode, 'index.tsx'), 'changed')
  await assert.rejects(staged.verify(), /original input changed/)
  const [, profile] = sandbox(episode, '/nonexistent-shared')
  assert.equal([...profile].reduce((depth, char) => depth + (char === '(' ? 1 : char === ')' ? -1 : 0), 0), 0)
  assert.match(profile, /deny network/)
  assert.match(profile, /deny file-write/)
  assert(profile.includes(JSON.stringify(episode)))
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log('Round 4 self-check passed')
