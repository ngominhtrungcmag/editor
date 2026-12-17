// SPDX-License-Identifier: MPL-2.0
import { grab } from '../../../apps/web/src/dapi/handlers/grab.ts'
import { filmstrip } from '../../../apps/web/src/dapi/handlers/filmstrip.ts'
import { waveform } from '../../../apps/web/src/dapi/handlers/waveform.ts'
import { deriveThumbnail } from '../../../packages/assets/src/derive/thumbnail.ts'
import { mono } from './fixtures.mjs'

// Generated 32×24 VP8 fixture, two frames at 2 fps.
const webm = Uint8Array.from(atob('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIG7TbuMU6uEElTDZ1OsggEI7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmlSrXsYMPQkBNgIRMYXZmV0GETGF2ZhZUrmvIrgEAAAAAAAA/14EBc8WIAAAAAAAAAAGcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QdzWUA4JCwgSC6gRiagQJVsIRVuYEBElTDZ6xzc6ljwItjxYgAAAAAAAAAAWfImEWjh0VOQ09ERVJEh4tMYXZjIGxpYnZweB9DtnXZ54EAo72BAACA0AIAnQEqIAAYAABHCIWFiIWEiAICAnWqA/gCCCEIPQD+/00S//xYV/FhX8WFf/FhX/z8zu3F/OYAo5WBAfQAsQEABRCsABgAGFgv9AAIcAA='), (c) => c.charCodeAt(0))
const video = {
  id: 'video', type: 'VIDEO', frameRate: 2, duration: 1, width: 32, height: 24,
  blob: new Blob([webm], { type: 'video/webm' }),
}
const audio = {
  id: 'short', type: 'AUDIO', duration: 12001 / 8000,
  blob: new Blob([mono], { type: 'audio/wav' }),
}

async function digest(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > 16 * 1024 * 1024) {
    throw new Error('invalid preview')
  }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

globalThis.adapterPreviews = Object.freeze({
  grab: async () => digest((await grab({ path: video, times: [0], separate: true }))[0].png),
  filmstrip: async () => digest((await filmstrip({ path: video, start: 0, end: 1, scale: 1 })).png),
  waveform: async () => digest((await waveform({ path: audio, start: 0, end: 1, scale: 1 })).png),
  thumbnail: async () => {
    const blob = await deriveThumbnail(video.blob, video.blob.type, 32)
    return digest(new Uint8Array(await blob.arrayBuffer()))
  },
  videoInput: () => digest(webm),
})
