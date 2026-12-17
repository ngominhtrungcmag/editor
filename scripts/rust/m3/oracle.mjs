// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny'
import ts from 'typescript'

// Execute the existing TypeScript bodies with the app-only bindings supplied locally.
function load(path, names, declarations, bindings) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const snippets = names.map((name) => {
    const node = ast.statements.find((statement) =>
      statement.name?.text === name || statement.declarationList?.declarations.some((d) => d.name.getText() === name))
    assert(node, `Missing TypeScript oracle ${name}`)
    return node.getText().replace(/^export /, '')
  })
  const { outputText } = ts.transpileModule(snippets.join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  })
  return new Function(...Object.keys(bindings), outputText + `\nreturn {${declarations}}`)(...Object.values(bindings))
}

const { probe } = load('../../../apps/web/src/dapi/handlers/probe.ts',
  ['PROBE_SAMPLE_PACKETS', 'probe'], 'probe', {
    ALL_FORMATS, BlobSource, Input,
    resolveAsset: (_ctx, asset) => asset,
    getAssetFile: (asset) => asset.blob,
    assetName: () => 'fixture.wav',
  })

const { downsampleAudio, findSilentSpans } = load('../../../packages/runtime/src/media/transcode.ts',
  ['SILENCE_THRESHOLD', 'SILENCE_MIN_SECONDS', 'downsampleAudio', 'findSilentSpans'],
  'downsampleAudio, findSilentSpans', { AudioSampleSink })

export async function probeOracle(wav) {
  return probe({
    path: { id: 'fixture', path: 'fixture.wav', type: 'audio', mimeType: 'audio/wav', blob: new Blob([wav]) },
  })
}

export async function analysisOracle(wav, peaksPerSecond, range) {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([wav])) })
  try {
    const track = await input.getPrimaryAudioTrack()
    assert(track)
    const peaks = await downsampleAudio(track, { peaksPerSecond, range })
    return { peaks: Buffer.from(peaks), silentSpans: findSilentSpans(peaks, peaksPerSecond) }
  } finally {
    input.dispose()
  }
}
