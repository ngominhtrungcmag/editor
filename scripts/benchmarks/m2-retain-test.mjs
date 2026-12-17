// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpus, release, totalmem } from 'node:os'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { blob, hash } from './m2-contract.mjs'
import { heapGraph } from './m2-retain-heap.mjs'

const { values } = parseArgs({ options: {
  output: { type: 'string' }, 'source-head': { type: 'string' }, 'build-only': { type: 'boolean' },
  'self-test': { type: 'boolean' }, smoke: { type: 'boolean' },
} })
const limit = 512 * 1024
const arms = ['baseline', 'candidate']
const lengths = [35, 50, 100, 200]
const pointer = 'apps/web/src/engine/timeline/pointer.ts'
const reconciler = 'packages/reconciler/src/document.ts'
const mountSource = 'packages/reconciler/src/mount.ts'
const pin = '0287cdb2672a01c1d14d9ef9e0236ec543c78cac'
const archive = 'docs/rust-migration'
const root = fileURLToPath(new URL('../../', import.meta.url))
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const git = (...args) => execFileSync('git', args, { maxBuffer: 8 * 1024 ** 2 })
const id = bytes => ({ blob: blob(bytes), sha256: hash(bytes) })
const percentile = (sorted, p) => sorted[Math.ceil(p * sorted.length) - 1]
const summary = values => {
  const sorted = [...values].sort((a, b) => a - b)
  return { n: sorted.length, median: (sorted[Math.floor((sorted.length - 1) / 2)] +
    sorted[Math.floor(sorted.length / 2)]) / 2, p95: percentile(sorted, 0.95), p99: percentile(sorted, 0.99) }
}

function* schedule(smoke = false) {
  if (smoke) {
    for (const arm of arms) yield { kind: 'cold', cycles: 1, pair: 0, arm, control: 'full' }
    for (const arm of arms) yield { kind: 'diagnostic', cycles: 1, arm, control: 'full', probe: 'allocation' }
    return
  }
  for (const [kind, cycles, count] of [
    ['cold', 1, 1], ['warmup', 35, 3], ['short', 35, 20], ...lengths.slice(1).map(n => ['long', n, 3]),
  ]) {
    for (let pair = 0; pair < count; pair++) {
      const order = pair % 2 === 0 ? arms : [...arms].reverse()
      for (const arm of order) yield { kind, cycles, pair, arm, control: 'full' }
    }
  }
  for (const cycles of lengths) {
    for (const arm of arms) yield { kind: 'diagnostic', cycles, arm, control: 'full', probe: 'heap' }
  }
  for (const arm of arms) yield { kind: 'diagnostic', cycles: 35, arm, control: 'full', probe: 'allocation' }
  for (const control of ['idle', 'evaluate', 'mount']) {
    for (const arm of arms) yield { kind: 'control', cycles: 35, arm, control, probe: 'heap' }
  }
}

function splitMount(source) {
  const original = 'export function mount(code: string, world: World): Mount {\n\tconst { result: component, entries } = collectInspect(() => evaluate(code));'
  assert.equal(source.split(original).length, 2, 'reconciler mount boundary changed')
  return source.replace(original, `export function mount(code: string, world: World): Mount {
  return mountPrepared(prepareMount(code), world);
}

export function prepareMount(code: string) {
  return collectInspect(() => evaluate(code));
}

export function mountPrepared({ result: component, entries }: ReturnType<typeof prepareMount>, world: World): Mount {`)
}

async function run() {
  assert(values.output, 'pass --output NEW_DIRECTORY (or --self-test)')
  const output = resolve(values.output)
  process.chdir(root)
  const relOutput = relative(realpathSync(archive), realpathSync(dirname(output)))
  assert(relOutput === '..' || relOutput.startsWith('../') || isAbsolute(relOutput), 'output must be outside migration evidence')
  mkdirSync(output, { mode: 0o700 })
  const report = { schema: 1, status: 'ERROR', gateBytes: limit, runs: [], provenance: {},
    host: { node: process.version, os: release(), platform: process.platform, arch: process.arch,
      cpu: cpus()[0]?.model, logicalCpuCount: cpus().length, memoryBytes: totalmem() },
    notes: [
      'Current source freeze. Each sample starts a fresh Electron process and profile.',
      'Cold process records the first project workflow and skips the four pre-gate warm visits.',
      'The gate uses only unprofiled renderer post-GC usedSize at disposed cycles 0 and 35.',
      'Allocation profiles estimate sampled allocations by stack, including allocations collected during the phase.',
      'Heap paths are shortest non-weak paths within one renderer, with approximate Solid shape counts and shallow size growth.',
      'Controls run controller and disposal bookkeeping alone, evaluation alone, or evaluation and mount without workflow frames.',
      'Current-freeze comparisons exercise the synthetic shape fixture with the existing TypeScript path and keep the historical evidence intact.',
    ] }
  let scratch
  try {
    const { build } = await import('esbuild')
    mkdirSync('rust/target', { recursive: true })
    scratch = mkdtempSync(resolve('rust/target/m2-retain-'))
    const repoHead = git('rev-parse', 'HEAD').toString().trim()
    const sourceHead = git('rev-parse', '--verify', '--end-of-options', (values['source-head'] ?? 'HEAD') + '^{commit}').toString().trim()
    report.provenance = { repoHead, sourceHead, mode: 'current-freeze', inputs: {}, bundles: {} }
    const referenceFile = join(archive, 'm2-baseline.json')
    const reference = json(referenceFile)
    const history = Object.fromEntries(arms.map(arm => [arm, json(join(archive, `m2-extended-${arm}.json`)).provenance]))
    const past = report.provenance.historical = {
      head: reference.provenance.head, referenceSha256: hash(readFileSync(referenceFile)),
      headMatches: sourceHead === reference.provenance.head, mismatches: [], lifecycleBundles: {},
    }
    const base = git('show', past.head + ':' + pointer)
    const candidate = readFileSync(pointer)
    const patch = readFileSync(join(archive, 'm2-second.patch'))
    assert.equal(reference.provenance.inputs[reconciler].blob, pin)
    assert.equal(blob(readFileSync(reconciler)), pin, 'post-M1.5 reconciler pin mismatch')
    assert.equal(blob(base), reference.provenance.inputs[pointer].blob, 'archived baseline pointer mismatch')
    assert.equal(blob(base), reference.provenance.inputs[pointer].head, 'archived pointer HEAD mismatch')
    assert.equal(blob(candidate), json(join(archive, 'm2-overrides.json'))[pointer], 'archived candidate pointer mismatch')
    assert.notEqual(blob(base), blob(candidate), 'pointer arms must differ')
    const patchDir = join(scratch, 'patch-check')
    mkdirSync(join(patchDir, dirname(pointer)), { recursive: true })
    writeFileSync(join(patchDir, pointer), base)
    const patchGit = { cwd: patchDir, input: patch, env: { ...process.env, GIT_CEILING_DIRECTORIES: realpathSync(scratch) } }
    execFileSync('git', ['apply', '--check', '-'], patchGit)
    execFileSync('git', ['apply', '-'], patchGit)
    assert.deepEqual(readFileSync(join(patchDir, pointer)), candidate, 'archived patch did not reproduce candidate')
    Object.assign(report.provenance, {
      pointer: { baseline: id(base), candidate: id(candidate), patchSha256: hash(patch) }, reconciler: id(readFileSync(reconciler)),
    })

    for (const [label, archived] of Object.entries({ release: reference.provenance, ...history })) {
      assert.equal(archived.head, past.head)
      for (const [file, expected] of Object.entries(archived.inputs)) {
        assert(!isAbsolute(file) && !file.split('/').includes('..'), 'invalid archived input path')
        const bytes = file === pointer && label !== 'candidate' ? base :
          file.startsWith('(disabled):') ? Buffer.from(file) : existsSync(file) ? readFileSync(file) : null
        const actual = bytes && id(bytes)
        if (actual?.blob !== (expected.blob ?? expected) || (expected.sha256 && expected.sha256 !== actual?.sha256)) {
          past.mismatches.push({ archive: label, file, expected, actual })
        }
      }
    }
    const nodeModules = realpathSync('node_modules')
    const workspaceManifests = new Set()
    function sources(arm, instrument) {
      let pointerLoads = 0
      return { get pointerLoads() { return pointerLoads }, plugin: { name: 'm2-retain-source', setup(api) {
        // The installed workspace symlinks point at the original checkout.
        api.onResolve({ filter: /^@diffusionstudio\// }, ({ path }) => {
          const [, name, ...subpath] = path.split('/')
          const dir = ['packages', 'apps'].map(group => join(group, name))
            .find(dir => existsSync(join(dir, 'package.json')))
          if (!dir) return
          const manifest = join(dir, 'package.json')
          const pkg = json(manifest)
          assert.equal(pkg.name, '@diffusionstudio/' + name)
          const entry = pkg.exports?.[subpath.length ? './' + subpath.join('/') : '.']
          assert(typeof entry === 'string' && entry.startsWith('./'), 'unsupported workspace export ' + path)
          workspaceManifests.add(manifest)
          return { path: resolve(dir, entry), sideEffects: pkg.sideEffects !== false }
        })
        api.onLoad({ filter: /[/\\](pointer|mount)\.ts$/ }, ({ path }) => {
          if (path === resolve(pointer)) {
            pointerLoads++
            if (arm === 'baseline') return { contents: base.toString('utf8'), loader: 'ts' }
          }
          if (instrument && path === resolve(mountSource)) {
            return { contents: splitMount(readFileSync(path, 'utf8')), loader: 'ts' }
          }
        })
      } } }
    }
    const common = { bundle: true, minify: true, keepNames: true, metafile: true, write: false }
    const renderer = { platform: 'browser', format: 'esm', target: 'chrome130',
      conditions: ['browser', 'production'], loader: { '.png': 'binary' },
      alias: { '@': resolve('apps/web/src'), '@desktop': resolve('apps/desktop/src') } }
    const main = { platform: 'node', format: 'cjs',
      external: ['electron', 'esbuild', '@babel/core', '@babel/preset-typescript', 'babel-preset-solid'] }
    async function bundle(entry, options, src) {
      return build({ ...common, ...options, plugins: [src.plugin], entryPoints: ['scripts/benchmarks/' + entry] })
    }
    const launcher = readFileSync('scripts/benchmarks/m2-lifecycle.mjs', 'utf8')
    const html = launcher.match(/const html = `([^$`]+)`/)?.[1]
    assert(html?.includes('src="renderer.js"'), 'lifecycle HTML boundary changed')
    const archivedMain = await bundle('m2-lifecycle-main.js', main, sources('baseline', false))
    for (const arm of arms) {
      const src = sources(arm, false)
      const original = await bundle('m2-lifecycle-renderer.js', renderer, src)
      assert.equal(src.pointerLoads, 1, 'historical pointer missing from bundle')
      const rebuilt = { 'main.cjs': hash(archivedMain.outputFiles[0].contents),
        'renderer.js': hash(original.outputFiles[0].contents), 'index.html': hash(html) }
      past.lifecycleBundles[arm] = { archived: history[arm].bundles, rebuilt,
        match: Object.entries(rebuilt).every(([file, digest]) => digest === history[arm].bundles[file]) }
    }
    past.replay = 'not run'
    past.matches = past.headMatches && !past.mismatches.length && Object.values(past.lifecycleBundles).every(arm => arm.match)

    const inputs = new Set(['package-lock.json', 'rust/rust-toolchain.toml', reconciler,
      'scripts/benchmarks/m2-retain-test.mjs', 'scripts/benchmarks/m2-retain-heap.mjs'])
    function emit(file, content) {
      report.provenance.bundles[file] = hash(content)
      writeFileSync(join(scratch, file), content)
    }
    function emitBundle(file, result) {
      for (const input of Object.keys(result.metafile.inputs)) inputs.add(input)
      emit(file, result.outputFiles[0].contents)
    }
    emitBundle('main.cjs', await bundle('m2-retain-main.js', main, sources('candidate', false)))
    let baselineInputs
    for (const arm of arms) {
      const src = sources(arm, true)
      const result = await bundle('m2-retain-renderer.js', renderer, src)
      assert.equal(src.pointerLoads, 1, 'expected one pointer module in each renderer')
      const graph = Object.keys(result.metafile.inputs).sort()
      if (baselineInputs) assert.deepEqual(graph, baselineInputs, 'pointer arms use different input graphs')
      baselineInputs = graph
      emitBundle(arm + '.js', result)
      emit(arm + '.html', html.replace('src="renderer.js"', 'src="' + arm + '.js"'))
    }
    assert.notEqual(report.provenance.bundles['baseline.js'], report.provenance.bundles['candidate.js'])
    for (const file of [...inputs, ...workspaceManifests].sort()) {
      if (file.startsWith('(disabled):')) {
        report.provenance.inputs[file] = id(Buffer.from(file))
        continue
      }
      const path = realpathSync(file)
      const name = path.startsWith(nodeModules + '/') ? 'node_modules/' + relative(nodeModules, path) : relative(root, path)
      assert(!name.startsWith('../') && !isAbsolute(name), 'bundled file outside freeze: ' + name)
      report.provenance.inputs[name] = id(readFileSync(path))
    }
    if (values['build-only']) {
      report.status = 'BUILD_ONLY'
      return
    }

    const { default: electron } = await import('electron')
    report.provenance.electronBinarySha256 = hash(readFileSync(electron))
    const measured = new Map()
    for (const config of schedule(values.smoke)) {
      const { kind, cycles, pair, arm, control, probe } = config
      const name = [kind, cycles, pair, arm, control, probe].filter(value => value !== undefined).join('-')
      const runDir = join(scratch, name)
      mkdirSync(runDir)
      const artifacts = join(output, name)
      if (probe === 'heap') mkdirSync(artifacts, { mode: 0o700 })
      writeFileSync(join(runDir, 'config.json'), JSON.stringify({ ...config, artifacts }))
      const before = performance.now()
      console.error(name)
      // esbuild emits cwd-relative module labels in the project code.
      const child = spawnSync(electron, [join(scratch, 'main.cjs'), runDir], { cwd: runDir, stdio: ['ignore', 'ignore', 'inherit'],
        timeout: 600000, killSignal: 'SIGKILL' })
      const resultFile = join(runDir, 'result.json')
      const data = existsSync(resultFile) ? json(resultFile) : {}
      const run = { ...data, ...config, name, processMs: performance.now() - before,
        exit: { status: child.status, signal: child.signal, error: child.error?.message } }
      report.runs.push(run)
      assert(child.status === 0 && data.status === 'COMPLETE',
        data.failure ? `${name} failed during ${data.failure.step}: ${data.failure.message}` :
          `${name} failed: ${child.error?.message ?? child.signal ?? 'exit ' + child.status}`)
      if (values.smoke && probe === 'allocation') {
        assert.deepEqual(data.allocations.map(({ phase }) => phase),
          ['open', 'mount', 'workflow', 'dispose', 'controller detached', 'world destroyed'],
          'missing allocation diagnostics: ' + name)
        assert.deepEqual(data.memory.map(({ phase }) => phase),
          ['disposed', 'open', 'mount', 'workflow', 'dispose', 'disposed', 'controller detached', 'world destroyed'],
          'missing memory diagnostics: ' + name)
      }
      if (probe === 'heap') {
        let anchor, prior
        for (const snapshot of data.snapshots) {
          const file = join(artifacts, snapshot.name)
          const bytes = readFileSync(file)
          snapshot.path = relative(output, file)
          snapshot.sha256 = hash(bytes)
          const graph = heapGraph(JSON.parse(bytes))
          anchor ??= graph.sizes()
          snapshot.vsDisposedAnchor = graph.compare(anchor)
          if (prior && snapshot.cycle === 1) snapshot.vsPreviousPhase = graph.compare(prior)
          if (snapshot.cycle <= 1) prior = snapshot.cycle === 0 ? anchor : graph.sizes()
        }
      }
      if (!probe || values.smoke) {
        const key = JSON.stringify([kind, cycles, pair, probe])
        const golden = { parity: data.paritySha256, edits: data.edits, fixtures: Object.fromEntries(
          Object.entries(data.fixtures).map(([name, entries]) =>
            [name, entries.map(({ sourceSha256, codeSha256 }) => ({ sourceSha256, codeSha256 }))])) }
        if (measured.has(key)) assert.deepEqual(golden, measured.get(key), 'pointer-arm parity failed: ' + name)
        else measured.set(key, golden)
      }
    }
    if (values.smoke) {
      report.status = 'SMOKE_PASS'
      return
    }
    const releaseRuns = report.runs.filter(run => run.kind === 'short' || run.kind === 'long')
    report.summary = Object.fromEntries(arms.map(arm => [arm, Object.fromEntries(lengths.map(cycles => {
      const runs = releaseRuns.filter(run => run.arm === arm && run.cycles === cycles)
      return [cycles, {
        processMs: summary(runs.map(run => run.processMs)),
        perRunWorkflowMedianMs: summary(runs.map(run =>
          summary(run.samples.flatMap(sample => sample.workflowMs === undefined ? [] : [sample.workflowMs])).median)),
        firstBlockGrowthBytes: summary(runs.map(run => run.firstBlockGrowthBytes)),
        gatePass: runs.every(run => Number.isFinite(run.firstBlockGrowthBytes) && run.firstBlockGrowthBytes <= limit),
      }]
    }))]))
    report.status = releaseRuns.every(run => Number.isFinite(run.firstBlockGrowthBytes) && run.firstBlockGrowthBytes <= limit)
      ? 'GATE_PASS' : 'HOLD'
    if (report.status === 'HOLD') process.exitCode = 1
  } catch (error) {
    report.failure = { message: error.message, stack: error.stack }
    throw error
  } finally {
    try {
      writeFileSync(join(output, 'raw.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    } finally {
      if (scratch) rmSync(scratch, { recursive: true, force: true })
    }
  }
}

function selfTest() {
  const all = [...schedule()]
  assert.deepEqual([...schedule(true)].map(({ kind, cycles, arm, probe }) => [kind, cycles, arm, probe]), [
    ['cold', 1, 'baseline', undefined], ['cold', 1, 'candidate', undefined],
    ['diagnostic', 1, 'baseline', 'allocation'], ['diagnostic', 1, 'candidate', 'allocation'],
  ])
  for (const arm of arms) {
    assert.equal(all.filter(run => run.arm === arm && run.kind === 'short').length, 20)
    assert.equal(all.filter(run => run.arm === arm && run.kind === 'warmup').length, 3)
    for (const cycles of lengths.slice(1)) {
      assert.equal(all.filter(run => run.arm === arm && run.kind === 'long' && run.cycles === cycles).length, 3)
    }
  }
  assert.deepEqual(all.filter(run => run.kind === 'short').slice(0, 4).map(run => run.arm),
    ['baseline', 'candidate', 'candidate', 'baseline'])
  assert.deepEqual(summary([1, 4, 2, 3]), { n: 4, median: 2.5, p95: 4, p99: 4 })
  const graph = heapGraph({ snapshot: { meta: {
    node_fields: ['type', 'name', 'id', 'self_size', 'edge_count'],
    node_types: [['synthetic', 'object']], edge_fields: ['type', 'name_or_index', 'to_node'],
    edge_types: [['weak', 'property']],
  } }, nodes: [0, 0, 1, 0, 2, 1, 1, 3, 32, 0, 1, 2, 5, 64, 0],
  edges: [0, 3, 10, 1, 3, 5], strings: ['root', 'Strong', 'Weak', 'ref'] })
  const result = graph.compare(new Map([[1, 0]]))
  assert.equal(result.reachableNodes, 2)
  assert.equal(result.topGrowth[0].observedGrowthBytes, 32)
  assert.deepEqual(result.topGrowth[0].shortestNonWeakPath.nodes.map(node => node.name), ['root', 'Strong'])
  assert.throws(() => splitMount('export function mount() {}'), /boundary changed/)
  console.log('M2 retain schedule, statistics and retainer path self-test passed.')
}

if (values['self-test']) selfTest()
else await run()
