// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants, createWriteStream } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, parse, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'

const mediaByHeight = { 720: 'render/ep02-alnilam-preview.mp4', 2160: 'render/ep02-alnilam.mp4' }
// macOS-only open flag from sys/fcntl.h. Node does not expose it.
const O_NOFOLLOW_ANY = 0x20000000

export async function regularDirectory(path) {
  const base = parse(path).root
  let parent = base
  for (const part of path.slice(base.length).split(sep).filter(Boolean)) {
    parent = join(parent, part)
    assert((await lstat(parent)).isDirectory(), 'Expected a regular input directory')
  }
}

export async function readInput(path, expected, destination) {
  assert.equal(process.platform, 'darwin', 'Round 4 input reads require macOS O_NOFOLLOW_ANY')
  assert(expected.isFile() && expected.nlink === 1n, 'Expected a regular input file with one link')
  // A replacement FIFO must fail the descriptor check without blocking open.
  const file = await open(path, constants.O_RDONLY | O_NOFOLLOW_ANY | constants.O_NONBLOCK)
  try {
    const stat = await file.stat({ bigint: true })
    await regularDirectory(dirname(path))
    const current = await lstat(path, { bigint: true })
    assert(stat.isFile() && stat.nlink === 1n && stat.dev === expected.dev && stat.ino === expected.ino
      && current.isFile() && current.nlink === 1n && current.dev === stat.dev && current.ino === stat.ino,
      'Input file identity changed before reading')
    const hash = createHash('sha256')
    const stream = file.createReadStream({ autoClose: false })
    if (destination) {
      await pipeline(stream, async function* (chunks) {
        for await (const chunk of chunks) {
          hash.update(chunk)
          yield chunk
        }
      }, createWriteStream(destination, { flags: 'wx', mode: 0o600 }))
    } else {
      for await (const chunk of stream) hash.update(chunk)
    }
    return hash.digest('hex')
  } finally {
    await file.close()
  }
}

export async function digest(path) {
  await regularDirectory(dirname(path))
  return readInput(path, await lstat(path, { bigint: true }))
}

export async function stageProject(episode, fixture, height) {
  const kit = resolve(episode, '../../whygrain-stoicism')
  const kitAudio = 'episodes/season-01/ep-02/audio'
  const shared = resolve(episode, '../../../whygrain-project-lib')
  await regularDirectory(episode)
  await regularDirectory(join(episode, 'render'))
  await regularDirectory(join(shared, 'src'))
  await regularDirectory(join(kit, 'assets/visual-library'))
  const originals = []
  const files = []
  const media = mediaByHeight[height]
  assert(media, 'Unsupported staging resolution')
  const start = performance.now()
  await mkdir(fixture)
  await mkdir(join(fixture, 'render'))
  await mkdir(join(fixture, 'whygrain-project-lib'))

  async function stage(source, relative) {
    await regularDirectory(dirname(source))
    const info = await lstat(source, { bigint: true })
    const destination = join(fixture, relative)
    if (relative === media) assert(info.isFile(), 'Expected a regular render file')
    if (info.isDirectory()) {
      await mkdir(destination)
      await regularDirectory(source)
      for (const name of (await readdir(source)).sort()) {
        await stage(join(source, name), join(relative, name))
      }
      return
    }
    const hash = await readInput(source, info, destination)
    assert.equal(await digest(destination), hash, 'Staged bytes differ from the original')
    originals.push({ source, relative, hash })
    files.push({ path: relative, size: Number(info.size), mtime: Number(info.mtimeNs / 1_000_000n) })
  }

  for (const name of ['index.tsx', 'package.json', 'whygrain']) {
    await stage(join(episode, name), name)
  }
  await stage(join(shared, 'src'), 'whygrain-project-lib/src')
  await stage(join(episode, media), media)

  await mkdir(join(fixture, '.studio-kit/assets'), { recursive: true })
  await stage(join(kit, 'assets/visual-library'), '.studio-kit/assets/visual-library')
  const { take } = JSON.parse(await readFile(join(fixture, 'whygrain/ep02/timeline.json'), 'utf8'))
  assert(typeof take === 'string' && /^[^/\\]+\.wav$/.test(take), 'Expected a single EP02 timeline WAV filename')
  const cues = JSON.parse(await readFile(join(fixture, 'whygrain/ep02/sound-cues.json'), 'utf8'))
  assert(Array.isArray(cues), 'Expected EP02 sound cues')
  const prefix = `.studio-kit/${kitAudio}/`
  const audioCues = new Set()
  for (const { src } of cues) {
    if (typeof src !== 'string' || !src.startsWith(prefix)) continue
    const path = src.slice(prefix.length)
    assert(/^(?:music\/[^/\\]*ambient-bed|sfx\/[^/\\]+)\.wav$/.test(path), 'Unexpected EP02 audio cue path')
    audioCues.add(path)
  }
  assert([...audioCues].some((path) => path.startsWith('music/')), 'Expected a staged EP02 ambient cue')
  for (const name of ['takes/' + take.replace(/\.wav$/, '-mix48k.wav'), ...audioCues]) {
    const source = join(kit, kitAudio, name)
    const relative = join('.studio-kit', kitAudio, name)
    await mkdir(dirname(join(fixture, relative)), { recursive: true })
    await stage(source, relative)
  }

  // The production Solid loader transforms JSX inside the project root.
  for (const name of ['ep02/Episode.tsx', 'ep02/Shorts.tsx', 'lib/components/outro.tsx']) {
    const file = join(fixture, 'whygrain', name)
    const source = await readFile(file, 'utf8')
    const target = '../'.repeat(name.split('/').length) + 'whygrain-project-lib/src/brand'
    const from = '../../../' + target
    assert(source.includes(from), 'Expected the EP02 shared brand import')
    await writeFile(file, source.replaceAll(from, target))
  }

  const inventory = createHash('sha256')
  for (const { relative, hash } of originals) inventory.update(JSON.stringify([relative, hash]))
  const input = { ms: performance.now() - start, originalInventorySha256: inventory.digest('hex'),
    files: originals.length, bytes: files.reduce((sum, file) => sum + file.size, 0) }
  return { shared, kit, files, media, input, renderSha256: originals.find((entry) => entry.relative === media).hash,
    async verify() {
      for (const { source, hash } of originals) {
        assert.equal(await digest(source), hash, 'An original input changed during the benchmark')
      }
      return originals.length
    } }
}

export function sandbox(...originals) {
  const paths = originals.map((path) => `(subpath ${JSON.stringify(path)})`).join(' ')
  return ['-p', `(version 1) (allow default) (deny network-outbound (remote ip)) (deny network-inbound (local ip))
    (deny file-read* ${paths})
    (deny file-write* ${paths})`]
}
