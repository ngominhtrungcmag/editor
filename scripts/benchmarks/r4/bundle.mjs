// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export function insertProbe(source, anchor, replacement) {
  assert.equal(source.split(anchor).length, 2, 'Round 4 probe no longer matches its source boundary')
  return source.replace(anchor, () => replacement)
}

export function transcodeProbes(source) {
  const copy = "sample.copyTo(floats, { format: 'f32', planeIndex: 0 });"
  const reduction = `\n\t\t\tconst numChannels = sample.numberOfChannels;`
  const close = '\n\t\t} finally {\n\t\t\tsample.close();'
  let instrumented = insertProbe(source, copy, `globalThis.r4Probe.sync('audio.copySample', () => ${copy.slice(0, -1)});`)
  instrumented = insertProbe(instrumented, reduction, `\nconst r4ReduceStart = performance.now();\ntry {${reduction}`)
  instrumented = insertProbe(instrumented, close,
    `\n} finally { globalThis.r4Probe.record('audio.reduceSample', r4ReduceStart); }${close}`)
  instrumented = insertProbe(instrumented, 'return await new Promise<string>((resolve, reject) => {',
    "return await globalThis.r4Probe.sync('png.blobToDataUrl', () => new Promise<string>((resolve, reject) => {")
  return insertProbe(instrumented, 'reader.readAsDataURL(blob);\n\t});', 'reader.readAsDataURL(blob);\n\t}));')
}

export async function bundle(build, root, here, dir) {
  const web = join(root, 'apps/web/src')
  const projects = join(root, 'apps/desktop/src/projects.ts')
  const read = (path) => readFile(path, 'utf8')
  const stub = {
    name: 'r4-browser-entry',
    setup(plugin) {
      plugin.onResolve({ filter: /^r4:(filmstrip|waveform)$/ }, ({ path }) => ({
        path: join(web, 'dapi/handlers', path.slice(3) + '.ts'),
      }))
      // No UI bootstrap or project-less FS fallback in this offline renderer.
      plugin.onResolve({ filter: /^@\/(init|projects\/fs)$/ }, ({ path }) => ({ path, namespace: 'r4-seams' }))
      plugin.onLoad({ filter: /.*/, namespace: 'r4-seams' }, ({ path }) => ({ contents: path === '@/init'
        ? 'export const store = { get: () => false }'
        : 'export function createProjectFS() { throw new Error("Project-less FS disabled in Round 4") }' }))
      plugin.onLoad({ filter: /[\\/]dapi[\\/]lib[\\/]png\.ts$/ }, async ({ path }) => ({
        loader: 'ts', contents: insertProbe(await read(path), 'export function dataUrlToBytes(', 'function convert(') + `
          export function dataUrlToBytes(url: string) {
            return globalThis.r4Probe.sync('png.dataUrlToBytes', () => convert(url));
          }`,
      }))
      plugin.onLoad({ filter: /[\\/]runtime[\\/]src[\\/]media[\\/]transcode\.ts$/ }, async ({ path }) => ({
        loader: 'ts', contents: transcodeProbes(await read(path)),
      }))
      plugin.onLoad({ filter: /[\\/]runtime[\\/]src[\\/]media[\\/]video\.ts$/ }, async ({ path }) => ({
        loader: 'ts', contents: insertProbe(await read(path), 'await this.resolver?.promise;',
          "await globalThis.r4Probe.sync('decode.videoQueueWait', () => this.resolver?.promise);"),
      }))
    },
  }
  const guard = {
    name: 'r4-compile-boundary',
    setup(plugin) {
      plugin.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'r4-compiler' }))
      plugin.onLoad({ filter: /.*/, namespace: 'r4-compiler' }, () => ({ contents: `
        export const app = { isPackaged: false, getPath(name) {
          if (name === 'userData') return require('node:path').join(__dirname, 'profile');
          throw new Error('Unsupported compiler app path');
        } };
        export const dialog = undefined, shell = undefined, ipcMain = undefined;
      ` }))
      plugin.onLoad({ filter: /[\\/]desktop[\\/]src[\\/]projects\.ts$/ }, async ({ path }) => ({
        loader: 'ts', contents: insertProbe(await read(path), 'plugins: [solidLoader(root, projectPlugins)],', `
          absWorkingDir: root,
          plugins: [{ name: 'r4-copy-only', setup(build) {
            build.onLoad({ filter: /.*/ }, ({ path }) => {
              if (!path.startsWith(root + sep)) throw new Error('Project import outside staged copy');
            });
          } }, solidLoader(root, projectPlugins)],`),
      }))
    },
  }
  const options = { absWorkingDir: root, bundle: true, logLevel: 'silent', loader: { '.png': 'binary' },
    nodePaths: [join(root, 'node_modules')] }
  const result = await build({ ...options, entryPoints: [join(here, 'renderer.js')], platform: 'browser', format: 'esm',
    tsconfig: join(root, 'apps/web/tsconfig.app.json'), outfile: join(dir, 'renderer.js'), plugins: [stub], metafile: true })
  for (const file of ['apps/web/src/dapi/lib/png.ts', 'packages/runtime/src/media/transcode.ts', 'packages/runtime/src/media/video.ts']) {
    assert(Object.hasOwn(result.metafile.inputs, file), 'Expected the local Round 4 instrumented source')
  }
  await build({ ...options, entryPoints: [join(here, 'main.js')], platform: 'node', format: 'cjs',
    outfile: join(dir, 'main.cjs'), external: ['electron'] })
  await build({ ...options, entryPoints: [join(here, 'compile.js')], platform: 'node', format: 'cjs',
    outfile: join(dir, 'compile.cjs'), alias: { 'r4-projects': projects }, plugins: [guard],
    external: ['esbuild', '@babel/core', '@babel/preset-typescript', 'babel-preset-solid'] })
}
