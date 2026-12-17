// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { arch, cpus, platform, release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import ts from 'typescript'
import { fixedWorkerAvailable, workerBinary } from './adapter-main.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const here = join(root, 'scripts/rust/m3')
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

export async function bundleRenderer() {
  const getAssetFile = 'export const getAssetFile = (asset) => asset.blob'
  return build({
    absWorkingDir: root,
    entryPoints: ['scripts/rust/m3/adapter-renderer.mjs'],
    bundle: true, format: 'iife', write: false, metafile: true,
    plugins: [{
      name: 'adapter-fixtures',
      setup(plugin) {
        const modules = {
          '@diffusionstudio/runtime': `
            export { filmstripAsset, waveformAsset, stampTimestampLabel } from './packages/runtime/src/media/transcode.ts'
            export { formatTimecode } from './packages/runtime/src/utils/time.ts'
            ${getAssetFile}`,
          '../actions/assets': getAssetFile,
          '../lib/assets': `
            export const resolveAsset = (_context, fixture) => fixture
            export function requireAssetType(asset, types) {
              if (!types.includes(asset.type)) throw new Error('wrong fixture media type')
            }`,
          '../lib/frame-triage': 'export const pickInformativeTimes = () => { throw new Error("auto selection is outside the fixture") }',
          '@diffusionstudio/encoder': `
            export { encodePng } from './packages/encoder/src/png.ts'
            export { composeSheet, planSheet, planSheetSizes, sheetTimecode } from './packages/encoder/src/contact-sheet.ts'`,
          '@diffusionstudio/dapi': "export { DapiError } from './packages/dapi/src/errors.ts'",
        }
        plugin.onResolve({ filter: /^(?:@diffusionstudio\/(runtime|dapi|encoder)|\.\.\/(actions\/assets|lib\/(assets|frame-triage)))$/ }, ({ path }) => ({
          path, namespace: 'fixture',
        }))
        plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
          contents: modules[path], resolveDir: root,
        }))
        // Load the real time formatters without initializing the runtime ECS.
        plugin.onLoad({ filter: /[/\\]runtime[/\\]src[/\\]utils[/\\]time\.ts$/ }, ({ path }) => {
          const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
          const contents = ['splitTimecode', 'formatTimecode', 'formatTimestamp'].map((name) => {
            const declaration = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name)
            assert(declaration, `Missing fixture time formatter ${name}`)
            return declaration.getText(source)
          }).join('\n')
          return { contents, loader: 'ts' }
        })
        plugin.onLoad({ filter: /[/\\]m3[/\\]fixtures\.mjs$/ }, ({ path }) => ({
          contents: "import { Buffer } from 'buffer';\n" + readFileSync(path, 'utf8'), loader: 'js', resolveDir: here,
        }))
      },
    }],
  })
}

export function writeElectronEntry(dir, main = new URL('adapter-electron.mjs', import.meta.url)) {
  writeFileSync(join(dir, 'package.json'), '{"type":"module","main":"main.mjs"}', { flag: 'wx' })
  writeFileSync(join(dir, 'main.mjs'), `
    import { app } from 'electron'

    function fail(stage) {
      console.error('Adapter ' + stage + ' failed')
      app.exit(1)
    }

    // The runner destroys its window before returning evidence.
    app.on('window-all-closed', () => {})
    try {
      const { runElectron } = await import(${JSON.stringify(main.href)})
      // Electron signals ready only after this entry finishes evaluating.
      void runElectron(new URL('./', import.meta.url)).then((evidence) => {
        process.stdout.write(JSON.stringify(evidence) + '\\n', (error) => {
          if (error) fail('output')
          else app.exit(0)
        })
      }).catch(() => fail('run'))
    } catch {
      fail('startup')
    }
  `, { flag: 'wx' })
}

async function launch() {
  const { default: electron } = await import('electron')
  assert(fixedWorkerAvailable(), 'Build the fixed release worker before running the pilot')
  const binarySha256 = hash(readFileSync(workerBinary))
  const rendered = await bundleRenderer()
  const dir = mkdtempSync(join(tmpdir(), 'orbital-m3-adapter-'))
  try {
    mkdirSync(join(dir, 'profile'), { mode: 0o700 })
    writeFileSync(join(dir, 'renderer.js'), rendered.outputFiles[0].contents, { flag: 'wx' })
    writeFileSync(join(dir, 'index.html'), `<!doctype html><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; img-src blob: data:">
      <script src="renderer.js" defer></script>`, { flag: 'wx' })
    writeElectronEntry(dir)
    const evidence = JSON.parse(execFileSync(electron, [dir], {
      env: {}, cwd: dir, timeout: 120_000, killSignal: 'SIGKILL',
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1024 * 1024,
    }))
    const sourceSha256 = Object.fromEntries([
      ...Object.keys(rendered.metafile.inputs).filter((path) => path.startsWith('apps/') || path.startsWith('packages/')),
      'rust/Cargo.lock', 'rust/rust-toolchain.toml', 'rust/crates/orbital-worker/src/main.rs',
      'rust/crates/orbital-worker/src/wav.rs', ...[
        'adapter-launch', 'adapter-electron', 'adapter-main', 'adapter-renderer', 'fixtures', 'host', 'oracle',
      ].map((name) => `scripts/rust/m3/${name}.mjs`),
    ].sort().map((path) => [path, hash(readFileSync(join(root, path)))]))
    console.log(JSON.stringify({
      platform: { os: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model },
      mediabunny: JSON.parse(readFileSync(join(root, 'node_modules/mediabunny/package.json'), 'utf8')).version,
      binarySha256, rendererSha256: hash(rendered.outputFiles[0].contents), sourceSha256, ...evidence,
    }, null, 2))
  } finally {
    rmSync(dir, { recursive: true })
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  assert.deepEqual(process.argv.slice(2), ['--benchmark'], 'Use --benchmark to run Electron and emit JSON')
  await launch()
}
