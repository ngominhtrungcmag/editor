// SPDX-License-Identifier: MPL-2.0
import { app, BrowserWindow } from 'electron'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { serveCatalog } from '../../apps/desktop/src/dapi/tools-session'
import {
  resolveProject,
  compileProject,
  writeProject,
} from '../../apps/desktop/src/projects'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import os from 'node:os'
import assert from 'node:assert/strict'
import { profileMount } from './mount-profile'

app.setPath('userData', __dirname)
app
  .whenReady()
  .then(async () => {
    if (process.argv.includes('--mount-profile')) {
      const baseline = JSON.parse(readFileSync('docs/rust-migration/m15-baseline.json'))
      const fixtures = JSON.parse(readFileSync(__dirname + '/input.json'))
      const output = JSON.stringify(await profileMount(baseline, fixtures))
      await new Promise((resolve, reject) => {
        process.stdout.write(output + '\n', (error) => error ? reject(error) : resolve())
      })
      app.quit()
      return
    }
    const makeWindow = () => new BrowserWindow({
      show: false,
      webPreferences: { backgroundThrottling: false },
    })
    const gate = process.argv.includes('--mount-gate')
    const candidateReload = process.argv.includes('--mount-reload')
    const scale = process.argv.includes('--mount-scale')
    const release = gate || candidateReload || scale
    const win = makeWindow()
    await win.loadFile(__dirname + '/index.html')
    const baselineWin = gate ? makeWindow() : undefined
    if (baselineWin) await baselineWin.loadFile(__dirname + '/baseline.html')
    const rendererPids = gate ? {
      baseline: baselineWin.webContents.getOSProcessId(),
      candidate: win.webContents.getOSProcessId(),
    } : undefined
    if (gate) {
      assert(rendererPids.baseline > 0 && rendererPids.candidate > 0)
      assert.notEqual(rendererPids.baseline, rendererPids.candidate)
    }
    const info = { name: 'replay', version: '1' }
    const server = new McpServer(info),
      client = new Client(info)
    serveCatalog(server, async () => {
      throw Error('unexpected tool')
    })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(a), client.connect(b)])
    const expanded = process.argv.includes('--mount-baseline')
    const runs = []
    const reloads = []
    const fixtures = JSON.parse(readFileSync(__dirname + '/input.json'))
    const readEvidence = (name) => JSON.parse(readFileSync('docs/rust-migration/' + name + '.json'))
    const m0 = expanded || gate ? readEvidence('replay') : undefined
    const reference = gate || candidateReload ? readEvidence('m15-baseline') : undefined
    const provenance = release ? JSON.parse(readFileSync(__dirname + '/provenance.json')) : undefined
    const firstHashes = (rows) => new Map(rows.filter((run) => run.phase === 'first').map(({ id, hash }) => [id, hash]))
    const oracle = gate ? firstHashes(reference.runs) : expanded ? firstHashes(m0.runs) : undefined
    const reloadOracle = candidateReload ? firstHashes(reference.reloads) : undefined
    const hashSource = (source) => createHash('sha256').update(source).digest('hex')
    const environment = { node: process.versions.node, os: os.release(), arch: os.arch(),
      cpu: os.cpus()[0].model, ramBytes: os.totalmem() }
    if (reference) {
      assert.equal(provenance.baselineSha, reference.baselineSha)
      assert.equal(reference.electron, process.versions.electron)
      assert.equal(reference.chrome, process.versions.chrome)
      assert.deepEqual(reference.environment, environment)
      assert.deepEqual(fixtures.map(({ manifest }) => manifest), reference.fixtures.map(({ sha256, ...manifest }) => ({
        ...manifest, sha256: { 'index.tsx': sha256['index.tsx'], 'dot.svg': sha256['dot.svg'] },
      })))
    }
    if (gate) {
      assert.equal(oracle.size, 6)
      for (const [id, hash] of firstHashes(m0.runs)) assert.equal(oracle.get(id), hash)
    }
    const render = (window, method, ...args) => window.webContents.executeJavaScript(
      method + '(' + args.map((arg) => JSON.stringify(arg)).join(',') + ').catch(e=>{throw Error(e.stack)})',
    )
    const phase = (i) => i === 0 ? 'first' : i < 4 ? 'warmup' : 'measured'
    const rssKiB = () => app.getAppMetrics().map((p) => [
      p.type, p.memory.workingSetSize, ...(release ? [p.pid] : []),
    ])
    for (const { source, asset, manifest: { count, layout, sha256 } } of candidateReload ? [] : fixtures) {
      const name = layout ? layout + '-' + count : String(count)
      const dir = __dirname + '/' + name
      if (release) {
        assert.equal(hashSource(source), sha256['index.tsx'])
        assert.equal(hashSource(asset), sha256['dot.svg'])
        if (gate) assert(oracle.has(name + '-0'), name)
      }
      mkdirSync(dir)
      writeFileSync(dir + '/dot.svg', asset)
      let golden
      const cycle = async (i, arm, window) => {
        const id = name + '-' + i,
          spans = {}
        async function time(name, fn) {
          const start = performance.now()
          const value = await fn()
          spans[name] = performance.now() - start
          return value
        }
        const start = performance.now()
        writeFileSync(dir + '/index.tsx', source)
        assert(await time('project.open', () => resolveProject(dir)))
        const result = await time('source.compile', () => compileProject(dir))
        assert(result.ok, result.error)
        const { hash, timing } = await render(window, 'replay', result.code, asset, count)
        Object.assign(spans, timing)
        golden ??= oracle?.get(name + '-0') ?? hash
        assert.equal(hash, golden)
        assert(
          (await time('mcp.dispatch', () => client.listTools())).tools.length,
        )
        const edit = await time('source.write', () =>
          writeProject(dir, [
            { kind: 'set', source: 'index.tsx:title', props: { x: 55 } },
          ]),
        )
        assert.deepEqual(edit.skipped, [])
        const text = readFileSync(dir + '/index.tsx', 'utf8')
        assert(
          text.includes('x={55}') &&
            text.includes('preserve this comment') &&
            text.includes('40 + 20') &&
            text.includes('id="title"'),
        )
        console.error(gate ? arm + ' ' + id : id, Math.round(performance.now() - start))
        const total = performance.now() - start
        runs.push({
          id,
          ...(release && { arm, rendererPid: window.webContents.getOSProcessId() }),
          phase: phase(i),
          hash,
          spans,
          total,
          rssKiB: rssKiB(),
        })
      }
      for (let i = 0; i < (gate ? 24 : scale || count === 1000 ? 7 : 14); i++) {
        if (gate && i % 2 === 0) await cycle(i, 'baseline', baselineWin)
        await cycle(i, 'candidate', win)
        if (gate && i % 2 !== 0) await cycle(i, 'baseline', baselineWin)
      }
    }
    if (expanded || candidateReload) {
      for (const { source, asset, manifest } of fixtures) {
        const { count, layout } = manifest
        const name = layout ? layout + '-' + count : String(count)
        const dir = __dirname + '/' + name
        if (candidateReload) {
          assert.equal(hashSource(source), manifest.sha256['index.tsx'])
          assert.equal(hashSource(asset), manifest.sha256['dot.svg'])
          mkdirSync(dir)
          writeFileSync(dir + '/dot.svg', asset)
        }
        const path = dir + '/index.tsx'
        const changed = source.replace('id="title" x={10}', 'id="title" x={55}')
        assert.notEqual(changed, source)
        manifest.sha256['changed index.tsx'] = hashSource(changed)
        if (candidateReload) {
          const expected = reference.fixtures.find((fixture) => fixture.count === count && fixture.layout === layout)
          assert.equal(manifest.sha256['changed index.tsx'], expected.sha256['changed index.tsx'])
        }
        writeFileSync(path, source)
        const original = await compileProject(dir)
        assert(original.ok, original.error)
        const originalHash = (candidateReload ? reference.runs : runs).find((run) => run.id === name + '-0').hash
        let golden = reloadOracle?.get(name + '-0')
        if (candidateReload) assert(golden, name)
        for (let i = 0; i < (count === 1000 ? 7 : 14); i++) {
          const id = name + '-' + i
          writeFileSync(path, source)
          const start = performance.now()
          writeFileSync(path, changed)
          const compileStart = performance.now()
          const result = await compileProject(dir)
          const compileMs = performance.now() - compileStart
          assert(result.ok, result.error)
          assert.notEqual(result.code, original.code)
          const { hash, timing } = await render(win, 'reload', original.code, result.code, asset, count)
          golden ??= hash
          assert.equal(hash, golden)
          assert.notEqual(hash, originalHash)
          const wallMs = performance.now() - start
          reloads.push({ id, phase: phase(i), hash, compileMs, wallMs, timing, rssKiB: rssKiB(),
            ...(candidateReload && { rendererPid: win.webContents.getOSProcessId() }),
          })
          console.error('reload', id, Math.round(wallMs))
        }
      }
    }
    await client.close()
    await server.close()
    const output = JSON.stringify({
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        runs,
        ...(expanded && {
          baselineSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
          build: { bundle: true, minify: true, keepNames: true },
          fixtures: fixtures.map(({ manifest }) => manifest),
          environment,
          reloads,
        }),
        ...(release && {
          provenance, environment, fixtures: fixtures.map(({ manifest }) => manifest), reloads,
          ...(gate && { rendererPids }),
        }),
      })
    await new Promise((resolve, reject) => {
      process.stdout.write(output + '\n', (error) => error ? reject(error) : resolve())
    })
    app.quit()
  })
  .catch((e) => {
    console.error(e.message.slice(0, 300), e.stack?.slice(-450))
    app.exit(1)
  })
