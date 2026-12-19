// SPDX-License-Identifier: MPL-2.0

const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1

const shader = `
struct VertexOut {
  @builtin(position) position: vec4f,
  @location(0) color: vec4f,
}
@group(0) @binding(0) var<uniform> viewport: vec2f;
@vertex fn vs(@location(0) xy: vec2f, @location(1) color: vec4f) -> VertexOut {
  return VertexOut(vec4f(xy / viewport * vec2f(2, -2) + vec2f(-1, 1), 0, 1), color);
}
@fragment fn fs(input: VertexOut) -> @location(0) vec4f { return input.color; }
`

export async function openGpu(width, height) {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('webgpu')
  const adapter = await navigator.gpu?.requestAdapter()
  if (!context || !adapter) throw new Error('WebGPU canvas or adapter unavailable')
  const timestamps = adapter.features.has('timestamp-query')
  const device = await adapter.requestDevice({ requiredFeatures: timestamps ? ['timestamp-query'] : [] })
  const queue = device.queue
  const format = navigator.gpu.getPreferredCanvasFormat()
  let failure
  const lost = device.lost.then((info) => { failure = 'device-lost'; return info })
  device.addEventListener('uncapturederror', ({ error }) => { failure ??= error.message })
  let msaa, uniform, vertex, readback, bindGroup, pipeline
  let msaaView, stride
  const blend = { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }

  function dispose() {
    context.unconfigure()
    msaa?.destroy()
    uniform?.destroy()
    vertex?.destroy()
    readback?.destroy()
    device.destroy()
    canvas.remove()
    canvas.width = canvas.height = 0
  }

  function resize(w, h) {
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > 1024 || h > 1024) {
      throw new Error('GPU surface exceeds SceneIR v1 dimensions')
    }
    msaa?.destroy()
    readback?.destroy()
    readback = undefined
    canvas.width = w
    canvas.height = h
    stride = Math.ceil(w * 4 / 256) * 256
    context.configure({
      device, format, alphaMode: 'premultiplied',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    })
    msaa = device.createTexture({ size: [w, h], sampleCount: 4, format, usage: GPUTextureUsage.RENDER_ATTACHMENT })
    msaaView = msaa.createView()
    queue.writeBuffer(uniform, 0, new Float32Array([w, h]))
  }

  try {
    const module = device.createShaderModule({ code: shader })
    pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: 24, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x2' },
        { shaderLocation: 1, offset: 8, format: 'float32x4' },
      ] }] },
      fragment: { module, entryPoint: 'fs', targets: [{ format, blend: { color: blend, alpha: blend } }] },
      primitive: { topology: 'triangle-list' },
      multisample: { count: 4 },
    })
    uniform = device.createBuffer({ size: 8, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }],
    })
    resize(width, height)
  } catch (error) {
    dispose()
    throw error
  }

  async function draw(vertices, clearValue, { capture = false, timestamp = false } = {}) {
    if (failure) throw new Error(failure)
    const stats = {}
    const start = performance.now()
    const size = Math.max(vertices.byteLength, 24)
    if (!vertex || vertex.size < size) {
      vertex?.destroy()
      vertex = device.createBuffer({ size, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST })
    }
    if (vertices.length) queue.writeBuffer(vertex, 0, vertices)
    const { width, height } = canvas
    if (capture && !readback) {
      readback = device.createBuffer({ size: stride * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    }
    let queries, resolve, timing
    try {
      if (timestamp && timestamps) {
        queries = device.createQuerySet({ type: 'timestamp', count: 2 })
        resolve = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
        timing = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
      }
      const target = context.getCurrentTexture()
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: msaaView, resolveTarget: target.createView(), clearValue, loadOp: 'clear', storeOp: 'discard',
        }],
        ...(queries && { timestampWrites: { querySet: queries, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } }),
      })
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, bindGroup)
      pass.setVertexBuffer(0, vertex)
      pass.draw(vertices.length / 6)
      pass.end()
      if (capture) encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: stride }, [width, height])
      if (queries) {
        encoder.resolveQuerySet(queries, 0, 2, resolve, 0)
        encoder.copyBufferToBuffer(resolve, 0, timing, 0, 16)
      }
      queue.submit([encoder.finish()])
      const submitted = performance.now()
      stats.submitMs = submitted - start
      let pixels
      if (capture) {
        await readback.mapAsync(GPUMapMode.READ)
        const mapped = performance.now()
        stats.readbackWaitMs = mapped - submitted
        try {
          const range = readback.getMappedRange()
          const rowBytes = width * 4
          if (format === 'bgra8unorm') {
            const source = new Uint32Array(range)
            const rgba = new Uint32Array(width * height)
            // Swap byte lanes 0 and 2 on little-endian hosts and 1 and 3 on big-endian hosts.
            const redBlueMask = littleEndian ? 0x00ff00ff : 0xff00ff00
            let dest = 0
            for (let y = 0; y < height; y++) {
              const row = y * (stride / 4)
              for (let x = 0; x < width; x++) {
                const pixel = source[row + x]
                const swap = pixel & redBlueMask
                rgba[dest++] = (pixel & ~redBlueMask) | (swap << 16) | (swap >>> 16)
              }
            }
            pixels = new Uint8Array(rgba.buffer)
          } else {
            const source = new Uint8Array(range)
            pixels = new Uint8Array(rowBytes * height)
            if (stride === rowBytes) {
              pixels.set(source)
            } else {
              for (let y = 0; y < height; y++) {
                pixels.set(source.subarray(y * stride, y * stride + rowBytes), y * rowBytes)
              }
            }
          }
        } finally {
          readback.unmap()
        }
        stats.unpackMs = performance.now() - mapped
      } else {
        await queue.onSubmittedWorkDone()
        stats.queueWaitMs = performance.now() - submitted
      }
      if (timing) {
        await timing.mapAsync(GPUMapMode.READ)
        const [begin, end] = new BigUint64Array(timing.getMappedRange())
        stats.gpuPassNs = Number(end - begin)
      }
      if (failure) throw new Error(failure)
      return { stats, pixels }
    } finally {
      queries?.destroy()
      resolve?.destroy()
      timing?.destroy()
    }
  }

  return {
    canvas, draw, resize, dispose, lost, lose: () => device.destroy(),
    failure: () => failure,
    info: {
      vendor: adapter.info?.vendor, architecture: adapter.info?.architecture,
      fallback: adapter.info?.isFallbackAdapter, timestamps, format,
    },
  }
}
