// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { processTree } from './measure.mjs'
import { bundle } from './bundle.mjs'
import { digest, regularDirectory, sandbox, stageProject } from './stage.mjs'

const report = (event, data) => process.stdout.write(JSON.stringify({ event, ...data }) + '\n')
const here = fileURLToPath(new URL('.', import.meta.url))
const sandboxExec = '/usr/bin/sandbox-exec'
const ps = promisify(execFile)
const now = () => performance.timeOrigin + performance.now()
const mime = { '.mp4': 'video/mp4', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' }
let phase = 'arguments'

async function launch(electron, dir, env, privatePaths) {
  const child = spawn(electron, [join(dir, 'main.cjs')], {
    cwd: dir, env, stdio: ['pipe', 'pipe', env.R4_DIAGNOSTICS ? 'pipe' : 'ignore'], detached: true,
  })
  child.stdin.on('error', () => {})
  let state = { stage: 'electron-spawn', labels: {} }
  let inFlight
  let baselineRss = null
  let checkpoints = Promise.resolve()
  const snapshot = async (checkpoint) => {
    const started = now()
    const { stage, labels } = state
    let tree
    try {
      const { stdout } = await ps('/bin/ps', ['-axww', '-o', 'pid=,ppid=,rss=,time=,comm='],
        { maxBuffer: 4 * 1024 * 1024, timeout: 5000 })
      tree = processTree(stdout, child.pid, process.pid, labels)
    } catch {
      tree = { electron: [], orchestration: [], missingPids: Object.keys(labels).map(Number),
        observedTreeRssKiB: null, error: 'OS process snapshot failed' }
    }
    report('process', { started, ended: now(), stage, endStage: state.stage, ...tree })
    if (checkpoint) {
      if (checkpoint.stage === 'pre-cycle-idle') baselineRss = tree.observedTreeRssKiB
      report('process-checkpoint', { stage: checkpoint.stage, rendererSampleAt: checkpoint.at, osSampleStartedAt: started,
        observedRssKiB: tree.observedTreeRssKiB, missingPids: tree.missingPids,
        observedRssDeltaKiB: baselineRss === null || tree.observedTreeRssKiB === null ? null : tree.observedTreeRssKiB - baselineRss })
    }
  }
  const sample = () => {
    if (!inFlight) inFlight = snapshot().finally(() => { inFlight = undefined })
  }
  sample()
  const sampling = setInterval(sample, 100)
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    if (!line.startsWith('R4 ')) return
    const record = JSON.parse(line.slice(3))
    if (record.event === 'process-state') state = record
    else process.stdout.write(line.slice(3) + '\n')
    if (record.event === 'checkpoint') checkpoints = checkpoints.then(async () => {
      await snapshot(record)
      if (child.stdin.writable) child.stdin.write(record.stage + '\n')
    })
  })
  if (child.stderr) {
    createInterface({ input: child.stderr }).on('line', (line) => {
      for (const path of privatePaths) line = line.replaceAll(path, '[local path]')
      process.stderr.write(line.replace(/(?:https?|file):\/\/\S+/g, '[URL]').slice(0, 500) + '\n')
    })
  }
  const stop = () => {
    if (!child.pid) return
    try { process.kill(-child.pid, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
  const timeout = setTimeout(stop, 15 * 60_000)
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    const result = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => resolve({ code, signal }))
    })
    if (result.code !== 0) report('electron-exit', result)
    assert.equal(result.code, 0, 'Electron replay exited unsuccessfully')
  } finally {
    clearTimeout(timeout)
    clearInterval(sampling)
    await Promise.all([inFlight, checkpoints])
    stop()
    lines.close()
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

async function run() {
  const [, , rootArg, episodeArg, resolution, ...extra] = process.argv
  assert(rootArg && episodeArg && ['720', '2160'].includes(resolution) && !extra.length,
    'Usage: node scripts/benchmarks/r4/run.mjs <root> <episode> <720|2160>')
  assert.equal(process.platform, 'darwin', 'Round 4 requires macOS sandbox-exec')
  const root = await realpath(rootArg)
  const episode = resolve(episodeArg)
  await regularDirectory(episode)
  assert(root !== episode && !root.startsWith(episode + sep), 'Repository cannot be inside the fixture')
  const height = Number(resolution)
  const require = createRequire(join(root, 'package.json'))
  const { build } = require('esbuild')
  const electron = require('electron')
  const ffprobe = execFileSync('/usr/bin/which', ['ffprobe'], { encoding: 'utf8' }).trim()
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'editor-r4-')))
  const fixture = join(dir, 'fixture')
  let staged
  try {
    phase = 'stage'
    staged = await stageProject(episode, fixture, height)
    const profile = sandbox(episode, staged.shared, staged.kit)
    for (const folder of ['home', 'profile', 'temp']) await mkdir(join(dir, folder))
    const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: join(dir, 'home'), TMPDIR: join(dir, 'temp'),
      NODE_PATH: join(root, 'node_modules'), ...(process.env.R4_DIAGNOSTICS === '1' && { R4_DIAGNOSTICS: '1' }) }
    phase = 'media-probe'
    const probeStart = performance.now()
    const { media } = staged
    const output = execFileSync(sandboxExec, [...profile, ffprobe, '-v', 'error', '-protocol_whitelist', 'file',
      '-show_entries', 'format=duration,size:stream=codec_type,codec_name,width,height,avg_frame_rate,sample_rate,channels',
      '-of', 'json', join(fixture, media)], { cwd: dir, env, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] })
    const probe = JSON.parse(output)
    assert(probe.streams.some((s) => s.codec_type === 'video' && s.width === height * 16 / 9 && s.height === height)
      && probe.streams.some((s) => s.codec_type === 'audio'), 'Expected the selected EP02 dimensions and audio')
    const probeMs = performance.now() - probeStart
    const head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    const sources = Object.fromEntries(await Promise.all(Object.entries({
      projects: 'apps/desktop/src/projects.ts', reconciler: 'packages/reconciler/src/mount.ts',
      filmstrip: 'apps/web/src/dapi/handlers/filmstrip.ts', waveform: 'apps/web/src/dapi/handlers/waveform.ts',
      png: 'apps/web/src/dapi/lib/png.ts', transcode: 'packages/runtime/src/media/transcode.ts',
    }).map(async ([name, path]) => [name, await digest(join(root, path))])))
    phase = 'bundle'
    const buildStart = performance.now()
    await bundle(build, root, here, dir)
    await copyFile(join(here, 'preload.cjs'), join(dir, 'preload.cjs'))
    report('launch', { schema: 1, height, head, sources, fixture: staged.input, probeMs, probe,
      renderSha256: staged.renderSha256, bundleMs: performance.now() - buildStart,
      rendererBundleSha256: await digest(join(dir, 'renderer.js')), mainBundleSha256: await digest(join(dir, 'main.cjs')), compilerBundleSha256: await digest(join(dir, 'compile.cjs')), node: process.versions.node,
      cold: 'fresh Electron process and profile; disk cache uncontrolled',
      gaps: ['No GPU VRAM or native player decoder allocation counters', 'Renderer memory exposes JS heap only',
        'Process snapshots can miss short-lived descendants and peaks; RSS is summed without deduplicating shared pages',
        'Listener counters count calls; worker and native internals and GC reclamation are unobserved',
        'Runtime process shares compiled input, production font caches and Electron services across cycles',
        'Realtime decoder seek may complete after render; native seek verifies presented video',
        'Runtime audio/video track maps are cleared after each cycle. Internal demux/cache lifetime outside these maps is unobserved',
        'Handler measures IPC through a benchmark bridge with main PNG hashing; no editor UI, DAPI transport or file export',
        'Timings include probe overhead; stage times can overlap. Handler unattributed time excludes the union of observed spans'] })
    const files = staged.files.map((file, id) => ({ ...file, id, type: mime[extname(file.path).toLowerCase()] ?? '' }))
    phase = 'electron'
    await writeFile(join(dir, 'compiler.sb'), profile[1], { mode: 0o600 })
    await writeFile(join(dir, 'config.json'), JSON.stringify({ files, media, height,
      launchAt: now(), node: process.execPath }))
    await launch(electron, dir, env, [episode, staged.shared, staged.kit, dir, root])
    phase = 'verify-originals'
  } finally {
    try {
      if (staged) report('originals', { unchanged: true, verifiedFiles: await staged.verify() })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  report('complete', { ok: true })
}

run().catch((error) => {
  const usage = phase === 'arguments' && !process.argv[2] ? 'node scripts/benchmarks/r4/run.mjs <root> <episode> <720|2160>' : undefined
  const details = error.code === 'ERR_ASSERTION' && !['bundle', 'electron'].includes(phase)
    ? error.message.split('\n')[0] : undefined
  report('failure', { phase, kind: error.name, usage, details })
  process.exitCode = 1
})
