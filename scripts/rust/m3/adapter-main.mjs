// SPDX-License-Identifier: MPL-2.0
import { createMediaHost, fixedWorkerAvailable } from './host.mjs'
import { mono } from './fixtures.mjs'

export { fixedWorkerAvailable, workerBinary } from './host.mjs'

const previewAssets = new Map([
  ['grab', 'video'], ['filmstrip', 'video'], ['waveform', 'short'], ['thumbnail', 'video'],
])
const recoverable = new Set(['invalid', 'unavailable', 'crash', 'protocol', 'timeout'])

function failure(code) {
  return Object.assign(new Error(code), { code })
}

function probeFields(format, mimeType, duration, { codec, firstTimestamp, sampleRate, channels }) {
  if (format !== 'WAVE' || mimeType !== 'audio/wav' || codec !== 'pcm-s16' ||
      ![duration, firstTimestamp, sampleRate, channels].every(Number.isFinite)) throw failure('unsafe-output')
  return { format, mimeType, duration, codec, firstTimestamp, sampleRate, channels }
}

// Trusted fixture bindings only. The request has no file, executable, environment or output arguments.
export function createDevMediaAdapter({ probe, preview, long, host }) {
  const injectedHost = host !== undefined
  if (!injectedHost) host = createMediaHost()
  const wavs = new Map([['short', mono], ['long', long]])
  let selection
  let busy = false
  let closed = false
  let native = Boolean(host)

  return {
    setProject(projectId, revision) {
      if (closed || typeof projectId !== 'string' || projectId.length < 1 || projectId.length > 64 || /[^A-Za-z0-9_-]/.test(projectId) ||
          !Number.isInteger(revision) || revision < 0 || revision > 0xffffffff) throw failure('invalid')
      if (selection?.projectId === projectId && selection.revision === revision) return
      host?.setProject(projectId, revision)
      selection = { projectId, revision }
    },
    async run(request) {
      if (!selection || closed || !request || typeof request !== 'object' || Reflect.ownKeys(request).length !== 2 ||
          !Object.hasOwn(request, 'operation') || !Object.hasOwn(request, 'assetId')) throw failure('invalid')
      const { operation, assetId } = request
      const wav = wavs.get(assetId)
      if (operation === 'probe' ? !Buffer.isBuffer(wav) : !previewAssets.has(operation) ||
          previewAssets.get(operation) !== assetId) throw failure('invalid')
      if (busy) throw failure('busy')
      const current = selection
      const checkCurrent = () => {
        if (selection !== current || closed) throw failure('stale')
      }
      busy = true
      try {
        if (operation !== 'probe') {
          const sha256 = await preview(operation)
          checkCurrent()
          if (typeof sha256 !== 'string' || sha256.length !== 64 || /[^a-f0-9]/.test(sha256)) throw failure('unsafe-output')
          return { backend: 'ts', value: sha256 }
        }

        let reason
        if (native) {
          try {
            if (injectedHost && !fixedWorkerAvailable()) throw failure('unavailable')
            const result = await host.run({ operation: 'probe', wav })
            checkCurrent()
            return { backend: 'native', value: probeFields(result.format, result.mimeType, result.duration, result) }
          } catch (error) {
            checkCurrent()
            if (!recoverable.has(error.code)) throw error
            reason = error.code
            native = false
          }
        }
        const result = await probe(wav)
        checkCurrent()
        return {
          backend: 'ts', ...(reason && { reason }),
          value: probeFields(result.format, result.mimeType, result.duration, result.tracks[0] ?? {}),
        }
      } catch (error) {
        checkCurrent()
        throw error
      } finally {
        busy = false
      }
    },
    async close() {
      if (closed) return
      closed = true
      await host?.close()
    },
  }
}
