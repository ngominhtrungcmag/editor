// SPDX-License-Identifier: MPL-2.0
import { DEFAULT_SILENCE_OPTIONS, Envelope, findSilences } from '../../apps/web/src/engine/silence/detect'
import { digest, check } from './m2-values.js'

// One 16×16 VP8 frame in a WebM container with no audio track.
const videoOnly = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIG7TbuMU6uEElTDZ1OsggEI7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmlSrXsYMPQkBNgIRMYXZmV0GETGF2ZhZUrmvIrgEAAAAAAAA/14EBc8WIAAAAAAAAAAGcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4Q7msoA4JCwgRC6gRCagQJVsIRVuYEBElTDZ6xzc6ljwItjxYgAAAAAAAAAAWfImEWjh0VOQ09ERVJEh4tMYXZjIGxpYnZweB9DtnWo54EAo6OBAACAEAIAnQEqEAAQAABHCIWFiJmEiAICAAwNYAD+/6tQgA=='

export async function prepareAudio({ seconds, rate, channels }) {
  if (seconds === 0) {
    const bytes = Uint8Array.from(atob(videoOnly), (byte) => byte.charCodeAt(0))
    return { file: new Blob([bytes], { type: 'video/webm' }), input: [await digest(bytes), bytes.length] }
  }
  const frames = seconds * rate
  const chunkFrames = 4 * rate
  const bytes = new ArrayBuffer(chunkFrames * channels * 2)
  const pcm = new DataView(bytes)
  for (let frame = 0; frame < chunkFrames; frame++) {
    const phase = frame / rate
    const sound = (phase >= 0.18 && phase < 0.7) || (phase >= 0.96 && phase < 1.4) ||
      (phase >= 1.64 && phase < 1.68) || (phase >= 3.0 && phase < 3.8)
    for (let ch = 0; ch < channels; ch++) {
      const wave = ((frame * (ch + 5) + 1729) % 193) / 96 - 1
      pcm.setInt16((frame * channels + ch) * 2, sound ? wave * (12000 - ch * 2300) : 0, true)
    }
  }
  const header = new DataView(new ArrayBuffer(44))
  function label(offset, value) {
    for (let i = 0; i < value.length; i++) header.setUint8(offset + i, value.charCodeAt(i))
  }
  label(0, 'RIFF')
  header.setUint32(4, 36 + frames * channels * 2, true)
  label(8, 'WAVEfmt ')
  header.setUint32(16, 16, true)
  header.setUint16(20, 1, true)
  header.setUint16(22, channels, true)
  header.setUint32(24, rate, true)
  header.setUint32(28, rate * channels * 2, true)
  header.setUint16(32, channels * 2, true)
  header.setUint16(34, 16, true)
  label(36, 'data')
  header.setUint32(40, frames * channels * 2, true)
  const repeats = frames / chunkFrames
  check(Number.isInteger(repeats), 'PCM must contain whole chunks')
  const block = new Blob([bytes])
  const file = new Blob([header, ...Array(repeats).fill(block)], { type: 'audio/wav' })
  return { file, input: [await digest(header.buffer), await digest(bytes), repeats, file.size] }
}

function derive(arm, kind, request) {
  return new Promise((resolve, reject) => {
    const start = performance.now()
    const worker = new Worker(arm + '-' + kind + '.js')
    const timer = setTimeout(() => finish(reject, Error(kind + ' worker timed out')), 180000)
    let ready
    function finish(callback, value) {
      clearTimeout(timer)
      worker.terminate()
      callback(value)
    }
    worker.onerror = (event) => finish(reject, Error(event.message))
    worker.onmessageerror = () => finish(reject, Error(kind + ' worker response could not be decoded'))
    worker.onmessage = ({ data }) => {
      if (data.ready === true) {
        ready = performance.now()
        worker.postMessage(request)
        return
      }
      if (data.error) {
        finish(reject, Error(data.error))
        return
      }
      const end = performance.now()
      finish(resolve, { ...data, wallMs: end - start, startupMs: ready - start, replyMs: end - ready })
    }
  })
}

export async function runAudio(arm, spec, { file, input }) {
  const { seconds } = spec
  const wave = await derive(arm, 'waveform', { file, peaksPerSecond: 100 })
  const silence = await derive(arm, 'silence', { file, start: 0, end: seconds, options: DEFAULT_SILENCE_OPTIONS })
  const noAudio = seconds === 0
  check(noAudio ? wave.peaks === null && silence.silences === null :
    wave.peaks instanceof Uint8ClampedArray && wave.peaks.length === seconds * 100 &&
    wave.peaks.some((peak) => peak > 0) && silence.silences.length > 0, 'unexpected PCM result')
  const workerMetrics = ({ wallMs, startupMs, replyMs, workerMs, counts }) =>
    ({ wallMs, startupMs, replyMs, workerMs, counts })
  return {
    metrics: { workflowMs: wave.wallMs + silence.wallMs, waveformMs: wave.wallMs, silenceMs: silence.wallMs,
      worker: { waveform: workerMetrics(wave), silence: workerMetrics(silence) } },
    golden: { input, peaks: noAudio ? null : await digest(wave.peaks), peakCount: wave.peaks?.length ?? 0,
      silences: silence.silences, envelope: await envelopeEdges() },
  }
}

async function envelopeEdges() {
  const rate = 11025
  const envelope = new Envelope(0.125, 1.725, DEFAULT_SILENCE_OPTIONS)
  const audio = Float32Array.from({ length: 4423 }, (_, i) => (i % 21 - 10) / 16)
  envelope.push(audio.subarray(0, 127), 1, rate, 0.1)
  envelope.push(audio.subarray(127), 1, rate, 0.1 + 127 / rate)
  envelope.push(audio, 1, rate, 1.17)
  envelope.flush()
  return [await digest(new Uint8Array(envelope.levels.buffer)), findSilences(envelope)]
}
