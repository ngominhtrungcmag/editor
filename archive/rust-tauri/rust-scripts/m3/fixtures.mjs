// SPDX-License-Identifier: MPL-2.0

export function makeWav({ channels, sampleRate, frames, sample, paddedChunk = false }) {
  const dataOffset = paddedChunk ? 54 : 44
  const audioBytes = frames * channels * 2
  const buffer = Buffer.alloc(dataOffset + audioBytes)
  buffer.write('RIFF')
  buffer.writeUInt32LE(buffer.length - 8, 4)
  buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(channels, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * channels * 2, 28)
  buffer.writeUInt16LE(channels * 2, 32)
  buffer.writeUInt16LE(16, 34)
  if (paddedChunk) {
    buffer.write('JUNK', 36)
    buffer.writeUInt32LE(1, 40)
    buffer[44] = 7
  }
  buffer.write('data', dataOffset - 8)
  buffer.writeUInt32LE(audioBytes, dataOffset - 4)
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      buffer.writeInt16LE(sample(frame, channel), dataOffset + (frame * channels + channel) * 2)
    }
  }
  return buffer
}

export const mono = makeWav({
  channels: 1,
  sampleRate: 8000,
  frames: 12001,
  sample: (i) => i < 4000 ? 73 : i < 8000 ? -32768 : 0,
})

export const stereo = makeWav({
  channels: 2,
  sampleRate: 44100,
  frames: 50200,
  paddedChunk: true,
  sample: (i, channel) => i < 20000 || i >= 30000 ? 0 : channel ? -(i % 19000) : i % 123,
})

export function longWav() {
  return makeWav({
    channels: 2,
    sampleRate: 48000,
    frames: 4_000_000,
    sample: (i, channel) => i % 96000 < 48000 ? 0 : channel ? i % 32768 : -(i % 32769),
  })
}
