// SPDX-License-Identifier: MPL-2.0
const mode = process.argv[2]
const os = { darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform]
const arch = { arm64: 'aarch64', x64: 'x86_64' }[process.arch]

function send(body, split = false) {
  const prefix = Buffer.alloc(4)
  prefix.writeUInt32LE(body.length)
  if (!split) {
    process.stdout.write(Buffer.concat([prefix, body]))
    return
  }
  process.stdout.write(prefix.subarray(0, 2))
  setImmediate(() => process.stdout.write(Buffer.concat([prefix.subarray(2), body])))
}

if (mode === 'silent') {
  process.stdin.resume()
} else {
  const identity = Buffer.from(`orbital-worker/0.1.0\0${mode === 'platform' ? 'other' : os}\0${arch}`)
  send(Buffer.concat([Buffer.from([0, mode === 'version' ? 2 : 1, 7]), identity]), true)
  let buffer = Buffer.alloc(0)
  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    if (buffer.length < 4 || buffer.length < 4 + buffer.readUInt32LE()) return
    if (mode === 'crash') process.exit(23)
    const reply = Buffer.alloc(16)
    reply[0] = 1
    reply.writeUInt32LE(buffer.readUInt32LE(5) + Number(mode === 'wrong-id'), 1)
    reply.writeUInt32LE(8000, 6)
    reply.writeUInt16LE(mode === 'invalid-shape' ? 3 : 1, 10)
    reply.writeUInt32LE(12001, 12)
    buffer = Buffer.alloc(0)
    if (mode === 'oversize') {
      const prefix = Buffer.alloc(4, 0xff)
      process.stdout.write(prefix)
    } else if (mode === 'hold') {
      process.once('message', () => send(reply, true))
      process.send('received')
    } else {
      send(reply, true)
    }
  })
}
