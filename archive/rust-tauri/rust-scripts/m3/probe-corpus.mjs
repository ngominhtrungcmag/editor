// SPDX-License-Identifier: MPL-2.0
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const tools = process.platform === 'darwin'
  ? { ffmpeg: '/opt/homebrew/bin/ffmpeg', ffprobe: '/opt/homebrew/bin/ffprobe' }
  : { ffmpeg: '/usr/bin/ffmpeg', ffprobe: '/usr/bin/ffprobe' }

export function run(executable, args, timeout = 5000) {
  return spawnSync(executable, args, {
    env: { LC_ALL: 'C' }, encoding: 'utf8', input: '',
    timeout, maxBuffer: 1024 * 1024, killSignal: 'SIGKILL',
  })
}

export function generate(dir, benchmark) {
  const audio = (seconds) => ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`]
  const picture = ['-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=24:duration=1']
  const avc = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']
  const recipes = [
    ['pcm16.wav', [...audio(1), '-c:a', 'pcm_s16le']],
    ['pcm24.wav', [...audio(1), '-c:a', 'pcm_s24le']],
    ['audio.mp3', [...audio(1), '-c:a', 'libmp3lame', '-metadata', 'title=Probe tone']],
    ['audio.aac', [...audio(1), '-c:a', 'aac', '-f', 'adts']],
    ['audio.flac', [...audio(1), '-c:a', 'flac']],
    ['h264.mp4', [...picture, ...avc]],
    ['hevc.mp4', [...picture, '-c:v', 'libx265', '-preset', 'ultrafast', '-tag:v', 'hvc1']],
    ['vp9.webm', [...picture, '-c:v', 'libvpx-vp9', '-deadline', 'realtime']],
    ['av1.webm', [...picture, '-c:v', 'libsvtav1', '-preset', '12', '-svtav1-params', 'lp=1']],
    ['vfr.mp4', [...picture, '-vf', "select=not(mod(n\\,3))+eq(mod(n\\,7)\\,1)", '-fps_mode', 'vfr', ...avc]],
    ['rotated.mp4', ['-protocol_whitelist', 'file', '-display_rotation', '90', '-i', join(dir, 'h264.mp4'), '-c', 'copy']],
    ['av.mp4', [...picture, ...audio(1), ...avc, '-c:a', 'aac', '-metadata:s:a:0', 'language=eng',
      '-vf', 'setsar=4/3', '-colorspace', 'bt709', '-color_trc', 'bt709', '-color_primaries', 'bt709']],
    ...(benchmark ? [['long.wav', [...audio(90), '-c:a', 'pcm_s16le']]] : []),
  ]
  const files = []
  const unavailable = []
  for (const [name, options] of recipes) {
    const result = run(tools.ffmpeg, [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-max_alloc', '67108864',
      '-filter_threads', '1', ...options, '-threads', '1', join(dir, name),
    ], 30_000)
    if (result.status === 0) files.push(name)
    else unavailable.push({ name, reason: result.error?.code ?? (result.stderr.trim().slice(-600) || result.signal) })
  }
  if (files.includes('pcm16.wav')) {
    writeFileSync(join(dir, 'truncated.wav'), readFileSync(join(dir, 'pcm16.wav')).subarray(0, 30))
    files.push('truncated.wav')
  }
  writeFileSync(join(dir, 'malformed.bin'), Buffer.from('not a media file\0'))
  files.push('malformed.bin')
  return { files, unavailable }
}
