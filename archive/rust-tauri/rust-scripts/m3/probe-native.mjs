// SPDX-License-Identifier: MPL-2.0
import { spawnSync } from 'node:child_process'
import { run, tools } from './probe-corpus.mjs'

export const packetTarget = 200
const packetLimit = 1024
const nativeArgs = ['-v', 'error', '-protocol_whitelist', 'file', '-max_alloc', '67108864', '-probesize', '5000000', '-of', 'json']
const formats = {
  wav: ['WAVE', 'audio/wav'], mp3: ['MP3', 'audio/mpeg'], aac: ['ADTS', 'audio/aac'],
  flac: ['FLAC', 'audio/flac'], mov: ['MP4', 'video/mp4'], matroska: ['WebM', 'video/webm'],
}
const codecs = {
  pcm_s16le: 'pcm-s16', pcm_s24le: 'pcm-s24', h264: 'avc', hevc: 'hevc', aac: 'aac',
  mp3: 'mp3', flac: 'flac', vp9: 'vp9', av1: 'av1',
}

function query(file, args, packetData = false) {
  const argv = [...nativeArgs, ...args, file]
  if (packetData) {
    const result = spawnSync(tools.ffprobe, argv, {
      env: { LC_ALL: 'C' }, encoding: 'utf8', input: '', timeout: 1500, maxBuffer: 64 * 1024, killSignal: 'SIGKILL',
    })
    return !result.error && result.status === 0 ? JSON.parse(result.stdout) : null
  }
  // Spawn FFprobe directly so the deadline and output cap kill and reap it.
  const result = run(tools.ffprobe, argv)
  if (result.error) throw result.error
  if (result.signal || (result.status !== 0 && result.status !== 1)) {
    throw new Error(`ffprobe exited with ${result.signal ?? result.status}`)
  }
  if (result.status === 1) return null
  return JSON.parse(result.stdout)
}

function number(value) {
  return Number.isFinite(value) || (typeof value === 'string' && value.trim() && Number.isFinite(Number(value)))
    ? Number(value)
    : undefined
}

function ratio(value, separator) {
  const [numerator, denominator] = (value ?? '').split(separator).map(Number)
  return numerator > 0 && denominator > 0 ? numerator / denominator : undefined
}

export function packetStats(packets, complete) {
  let first = Infinity
  let end = -Infinity
  let count = 0
  let bytes = 0
  for (const { pts, duration, size } of packets) {
    if (!Number.isFinite(pts)) return {}
    if (count >= packetTarget && pts >= end) {
      complete = true
      break
    }
    if (!Number.isFinite(duration) || duration < 0 || !Number.isSafeInteger(size) || size < 0) return {}
    first = Math.min(first, pts)
    end = Math.max(end, pts + duration)
    count++
    bytes += size
  }
  // A truncated prefix without a presentation-order stopping point cannot establish the sample.
  if (!complete || !(end > first)) return {}
  const seconds = end - first
  return { packetCount: count, averagePacketRate: Number((count / seconds).toPrecision(16)),
    averageBitrate: Number((8 * bytes / seconds).toPrecision(16)) }
}

function codecConfig(stream) {
  // ffprobe prints offset, hex and ASCII columns. Only the configuration header is needed.
  const hex = stream.extradata?.match(/^00000000: ([0-9a-f ]{39})/m)?.[1].replaceAll(' ', '')
  return Buffer.from(hex ?? '', 'hex')
}

function mp4Codec(stream) {
  const data = codecConfig(stream)
  if (stream.codec_name === 'h264' && data.length >= 4 && data[0] === 1) {
    const tag = stream.codec_tag_string
    if (tag !== 'avc1' && tag !== 'avc3') return
    return `${tag}.${data.subarray(1, 4).toString('hex')}`
  }
  if (stream.codec_name === 'hevc' && data.length >= 13 && data[0] === 1) {
    const tag = stream.codec_tag_string
    if (tag !== 'hvc1' && tag !== 'hev1') return
    const profile = data[1]
    const flags = data.readUInt32BE(2).toString(2).padStart(32, '0')
    const compatibility = parseInt([...flags].reverse().join(''), 2).toString(16).toUpperCase()
    const constraints = [...data.subarray(6, 12)]
    while (constraints.at(-1) === 0) constraints.pop()
    return [`${tag}.${['', 'A', 'B', 'C'][profile >> 6]}${profile & 31}`, compatibility,
      `${profile & 32 ? 'H' : 'L'}${data[12]}`, ...constraints.map((byte) => byte.toString(16).toUpperCase())].join('.')
  }
  if (stream.codec_name === 'aac' && data.length >= 2) {
    const objectType = data[0] >> 3
    return objectType > 0 ? `mp4a.40.${objectType === 31 ? 32 + ((data[0] & 7) << 3 | data[1] >> 5) : objectType}` : undefined
  }
}

const twoDigits = (value) => String(value).padStart(2, '0')

function av1SequenceHeader(packet) {
  const { data, size } = packet ?? {}
  const packetSize = number(size)
  if (typeof data !== 'string' || !Number.isSafeInteger(packetSize) || packetSize < 3) return
  const bytes = []
  let start = data.startsWith('\n') ? 1 : 0
  let endOfHeader = 2
  while (bytes.length < endOfHeader) {
    const offset = bytes.length
    const end = data.indexOf('\n', start)
    const row = data.slice(start, end < 0 ? undefined : end).match(/^([0-9a-f]{8}): ([0-9a-f ]{39})  ([ -~]{1,16})$/)
    if (!row || parseInt(row[1], 16) !== offset) return
    const hex = row[2].trimEnd()
    if (!/^(?:[0-9a-f]{4} )*[0-9a-f]{2}(?:[0-9a-f]{2})?$/.test(hex)) return
    const chunk = Buffer.from(hex.replaceAll(' ', ''), 'hex')
    if (chunk.length !== Math.min(16, packetSize - offset) || row[3].length !== chunk.length) return
    bytes.push(...chunk)
    if (offset === 0) {
      // shortcut: a leading sequence header with a one-byte OBU size, extend OBU walking when other layouts have parity evidence.
      if (bytes[0] !== 0x0a || !bytes[1] || bytes[1] > 127) return
      endOfHeader = 2 + bytes[1]
      if (endOfHeader > packetSize) return
    }
    if (bytes.length < endOfHeader && end < 0) return
    start = end + 1
  }
  return bytes.slice(2, endOfHeader)
}

function av1CompatibilityCodec(file, stream) {
  // shortcut: only the default DAPI color suffix, handle other CICP values when there is parity evidence.
  if (!/^yuv420p(?:10le)?$/.test(stream.pix_fmt ?? '') || stream.color_range !== 'tv'
    || [stream.color_primaries, stream.color_transfer, stream.color_space]
      .some((value) => value && value !== 'unknown' && value !== 'bt709')) return
  const result = query(file, ['-select_streams', String(stream.index),
    '-read_intervals', '%+#1', '-show_entries', 'packet=data,size', '-show_data'], true)
  const packets = result?.packets
  if (packets?.length !== 1) return
  const header = av1SequenceHeader(packets[0])
  if (!header) return
  const bits = header.map((byte) => byte.toString(2).padStart(8, '0')).join('')
  let pos = 0
  const read = (length) => {
    const value = bits.slice(pos, pos + length).padEnd(length, '0')
    pos += length
    return parseInt(value, 2)
  }
  // Mediabunny reads the display-delay flag as decoder-model presence when timing info is absent.
  if (read(6) !== 0 || read(1) !== 1) return
  const delayBits = read(5) + 1
  pos += 42
  const remainingOperatingPoints = read(5)
  pos += 12
  const level = read(5)
  const tier = level > 7 && read(1) ? 'H' : 'M'
  if (read(1)) pos += 2 * delayBits + 1
  if (read(1)) pos += 4
  if (!remainingOperatingPoints || pos > bits.length) return
  for (let i = 0; i < remainingOperatingPoints && pos < bits.length; i++) {
    pos += 12
    if (read(5) > 7) pos++
    if (read(1)) pos += 2 * delayBits + 1
    if (read(1)) pos += 4
  }
  // Mediabunny zero-fills beyond the OBU. Only use the default fields when the operating points consume all bits.
  if (pos < bits.length) return
  return `av01.0.${twoDigits(level)}${tier}.08`
}

function webmCodec(stream) {
  if (stream.codec_name === 'av1') {
    // Mediabunny reads the first packet's sequence header. The AV1 configuration record only establishes the native codec string.
    const data = codecConfig(stream)
    if (data.length < 4 || data[0] !== 0x81) return
    const profile = data[1] >> 5
    const level = data[1] & 31
    const tier = data[2] & 0x80 ? 'H' : 'M'
    const depth = data[2] & 0x20 ? 12 : data[2] & 0x40 ? 10 : 8
    return `av01.${profile}.${twoDigits(level)}${tier}.${twoDigits(depth)}`
  }
  const base = stream.mime_codec_string
  if (stream.codec_name === 'vp9' && /^vp09(?:\.\d{2}){3}$/.test(base ?? '')
    && /^yuv420p(?:10le|12le)?$/.test(stream.pix_fmt ?? '')
    && stream.color_range === 'tv'
    && [stream.color_primaries, stream.color_transfer, stream.color_space].every((value) => !value || value === 'unknown')) {
    // VP9 4:2:0 colocated, unspecified CICP values, limited range.
    return `${base}.01.02.02.02.00`
  }
}

export function probeNative(file) {
  const rejected = { value: { format: null, tracks: [] }, raw: null, peakChildRssBytes: null }
  const raw = query(file, ['-show_format', '-show_streams', '-show_data'])
  if (!raw) return rejected
  if (!Array.isArray(raw.streams) || raw.streams.length > 8) throw new Error('Invalid ffprobe stream count')
  const [format, baseMimeType] = formats[raw.format?.format_name?.split(',')[0]] ?? []
  const nativeTags = Object.fromEntries(Object.entries(raw.format?.tags ?? {}).map(([key, value]) => [key.toLowerCase(), value]))
  const tags = {}
  for (const key of ['title', 'description', 'artist', 'album', 'genre', 'comment', 'lyrics']) {
    const value = nativeTags[key]
    if (value !== undefined) tags[key] = value
  }
  if (nativeTags.album_artist !== undefined) tags.albumArtist = nativeTags.album_artist
  const attachedImages = raw.streams.filter((stream) => stream.disposition?.attached_pic).length
  if (attachedImages) tags.attachedImages = attachedImages
  const tracks = []
  const codecStrings = []
  const compatibilityCodecs = new Map()
  for (const stream of raw.streams) {
    const type = stream.codec_type
    if (stream.disposition?.attached_pic || !['audio', 'video'].includes(type)) continue
    const prefix = query(file, [
      '-select_streams', String(stream.index), '-read_intervals', `%+#${packetLimit}`,
      '-show_entries', 'packet=pts,duration,size',
    ])
    if (!prefix) return rejected
    const [numerator, denominator] = (stream.time_base ?? '').split('/').map(Number)
    const seconds = (value) => numerator > 0 && denominator > 0 && number(value) !== undefined
      ? Number(value) * numerator / denominator
      : undefined
    const sampleRate = number(stream.sample_rate)
    const resolution = format === 'ADTS' || format === 'MP3' ? sampleRate : denominator / numerator
    const frames = number(stream.duration_ts)
    let packets = (prefix.packets ?? []).map(({ pts, duration, size }) => ({
      pts: seconds(pts), duration: seconds(duration), size: number(size),
    }))
    let complete = packets.length < packetLimit
    let duration = seconds(frames) ?? number(stream.duration)
    if (format === 'WAVE' && sampleRate > 0 && stream.channels > 0 && numerator === 1
      && denominator === sampleRate && Number.isSafeInteger(frames) && frames > 0 && packets.length
      && ['pcm_s16le', 'pcm_s24le'].includes(stream.codec_name)) {
      // The probe's WAVE track groups interleaved PCM into 2048-frame packets.
      const blockBytes = stream.channels * (stream.codec_name === 'pcm_s16le' ? 2 : 3)
      const observedFrames = packets.reduce((sum, packet) => sum + packet.size / blockBytes, 0)
      const availableFrames = Math.min(frames, observedFrames)
      const packetCount = Math.min(packetLimit, Math.floor(availableFrames / 2048)
        + Number(availableFrames === frames && frames % 2048 !== 0))
      complete = availableFrames === frames && Math.ceil(frames / 2048) <= packetLimit
      packets = Array.from({ length: packetCount }, (_, index) => {
        const start = index * 2048
        const length = Math.min(2048, frames - start)
        return { pts: start / sampleRate, duration: length / sampleRate, size: length * blockBytes }
      })
      if (availableFrames < frames && packetCount <= packetTarget) packets = []
    } else if (format === 'WebM' && ['vp9', 'av1'].includes(stream.codec_name)
      && complete && raw.streams.length === 1 && packets.length > 0 && packets.length <= packetTarget && resolution > 0) {
      const frameRate = ratio(stream.avg_frame_rate, '/')
      const defaultDuration = Math.trunc(1e9 / frameRate) / 1e9
      // shortcut: complete CFR prefixes only, read cluster and block duration fields for other WebM streams.
      if (frameRate && packets.every(({ pts, duration }, index) =>
        Math.abs(pts - packets[0].pts - index / frameRate) <= 1 / resolution
        && Math.abs(duration - defaultDuration) < 1 / resolution)) {
        const last = packets.at(-1)
        packets = packets.map((packet, index) => ({ ...packet,
          duration: packets[index + 1] ? packets[index + 1].pts - packet.pts : defaultDuration,
        }))
        duration = Math.round((last.pts + defaultDuration) * resolution) / resolution
      }
    } else if (complete && packets.length > 0 && resolution > 0
      && ['MP3', 'ADTS', 'MP4', 'FLAC'].includes(format)
      && packets.every(({ pts, duration }) => Number.isFinite(pts) && Number.isFinite(duration))) {
      const last = packets.reduce((a, b) => a.pts > b.pts ? a : b)
      duration = Math.round((last.pts + last.duration) * resolution) / resolution
    }
    if (format === 'MP4') {
      const codec = mp4Codec(stream)
      if (codec?.startsWith('hvc1.')) compatibilityCodecs.set(codecStrings.length, codec.replace(/^hvc1/, 'hev1'))
      codecStrings.push(codec)
    }
    if (format === 'WebM') {
      const codec = webmCodec(stream)
      if (stream.codec_name === 'av1') {
        const compatibility = codec && av1CompatibilityCodec(file, stream)
        if (!compatibility) return rejected
        compatibilityCodecs.set(codecStrings.length, compatibility)
      }
      codecStrings.push(codec)
    }
    const track = {
      id: /^0x[\da-f]+$/i.test(stream.id ?? '') ? Number(stream.id) : stream.index + 1,
      type, codec: codecs[stream.codec_name], language: stream.tags?.language ?? 'und',
      ...packetStats(packets, complete),
      firstTimestamp: packets[0]?.pts ?? number(stream.start_time),
      duration,
    }
    if (type === 'audio') Object.assign(track, { sampleRate, channels: stream.channels })
    if (type === 'video') {
      const rotation = ((-(number(stream.side_data_list?.find((data) => data.rotation !== undefined)?.rotation)
        ?? number(stream.tags?.rotate) ?? 0) % 360) + 360) % 360
      const width = Math.round(stream.width * (ratio(stream.sample_aspect_ratio, ':') ?? 1))
      const swapped = rotation === 90 || rotation === 270
      Object.assign(track, {
        codedWidth: stream.width, codedHeight: stream.height,
        displayWidth: swapped ? stream.height : width, displayHeight: swapped ? width : stream.height, rotation,
      })
    }
    tracks.push(track)
  }
  const mime = (codecs) => codecs.length && codecs.every(Boolean)
    ? `${tracks.some(({ type }) => type === 'video') ? 'video' : 'audio'}/${format.toLowerCase()}; codecs="${[...new Set(codecs)].join(', ')}"`
    : baseMimeType
  const nativeMimeType = mime(codecStrings)
  const dapiCompatibilityMimeType = compatibilityCodecs.size
    ? mime(codecStrings.map((codec, index) => compatibilityCodecs.get(index) ?? codec))
    : undefined
  const duration = tracks.length && tracks.every((track) => Number.isFinite(track.duration))
    ? Math.max(...tracks.map((track) => track.duration))
    : number(raw.format?.duration)
  return { value: { format, mimeType: dapiCompatibilityMimeType ?? nativeMimeType, duration, tags, tracks }, raw,
    nativeMimeType, dapiCompatibilityMimeType,
    peakChildRssBytes: null }
}
