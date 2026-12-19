// SPDX-License-Identifier: MPL-2.0

// One instance per atlas band. Integer positioning and textureLoad preserve
// the coverage already baked by Canvas, including color emoji.
const shader = `
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) offset: i32,
}
@group(0) @binding(0) var atlas: texture_2d<f32>;

@vertex fn vs(@builtin(vertex_index) index: u32, @location(0) band: vec3f) -> Vertex {
  let x = f32(index & 1u);
  let y = band.x + f32(index >> 1u) * band.z;
  let height = f32(textureDimensions(atlas).y);
  return Vertex(vec4f(x * 2.0 - 1.0, 1.0 - y / height * 2.0, 0.0, 1.0), i32(band.y - band.x));
}

@fragment fn fs(input: Vertex) -> @location(0) vec4f {
  return textureLoad(atlas, vec2i(input.position.xy) + vec2i(0, input.offset), 0);
}
`

export function createTextPilot(openGpu) {
  let ready
  let disabled
  return async (fixture, fontsReady) => {
    async function fallback(reason) {
      const start = performance.now()
      const pixels = fixture.canvas()
      return { arm: 'canvas', reason, pixels, stages: { canvasMs: performance.now() - start } }
    }
    if (disabled) return fallback(disabled)
    if (!fontsReady) return fallback('font-loading')
    if (!fixture.supported) return fallback('unsupported')
    ready ??= Promise.resolve().then(openGpu).then((gpu) => {
      const onLoss = () => { disabled = 'device-lost' }
      gpu.lost.then(onLoss, onLoss)
      return gpu
    }).catch(() => { disabled = 'gpu-unavailable' })
    const gpu = await ready
    if (disabled) return fallback(disabled)
    try {
      const start = performance.now()
      const atlas = fixture.rasterize()
      const rasterMs = performance.now() - start
      const result = await gpu.draw(fixture, atlas)
      if (!disabled) return { arm: 'atlas', pixels: result.pixels, stages: { rasterMs, ...result.stages } }
    } catch {
      disabled ??= 'render-failed'
    }
    return fallback(disabled)
  }
}

export async function openTextGpu(gpu = globalThis.navigator?.gpu) {
  const adapter = await gpu?.requestAdapter()
  if (!adapter) throw new Error('WebGPU adapter unavailable')
  const device = await adapter.requestDevice()
  let pipeline
  try {
    const module = device.createShaderModule({ code: shader })
    pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs', buffers: [{
        arrayStride: 12, stepMode: 'instance', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
      }] },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-strip' },
    })
  } catch (error) {
    device.destroy()
    throw error
  }

  async function draw({ width, height, tiles }, atlas) {
    const stride = Math.ceil(width * 4 / 256) * 256
    const size = [width, height]
    const resources = []
    const texture = (usage) => {
      const value = device.createTexture({ size, format: 'rgba8unorm', usage })
      resources.push(value)
      return value
    }
    const buffer = (size, usage) => {
      const value = device.createBuffer({ size, usage })
      resources.push(value)
      return value
    }
    for (const filter of ['internal', 'out-of-memory', 'validation']) device.pushErrorScope(filter)
    try {
      const start = performance.now()
      const source = texture(GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING)
      const target = texture(GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC)
      const readback = buffer(stride * height, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ)
      const bands = new Float32Array(tiles.flatMap(({ y, sourceY, height }) => [y, sourceY, height]))
      const vertices = buffer(bands.byteLength, GPUBufferUsage.COPY_DST | GPUBufferUsage.VERTEX)
      device.queue.writeTexture({ texture: source }, atlas, { bytesPerRow: width * 4 }, size)
      device.queue.writeBuffer(vertices, 0, bands)
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: source.createView() }],
      })
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginRenderPass({ colorAttachments: [{
        view: target.createView(), clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store',
      }] })
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, bindGroup)
      pass.setVertexBuffer(0, vertices)
      pass.draw(4, tiles.length)
      pass.end()
      encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: stride }, size)
      device.queue.submit([encoder.finish()])
      const submitted = performance.now()
      await readback.mapAsync(GPUMapMode.READ)
      const mapped = new Uint8Array(readback.getMappedRange())
      const pixels = new Uint8Array(width * height * 4)
      for (let row = 0; row < height; row++) {
        pixels.set(mapped.subarray(row * stride, row * stride + width * 4), row * width * 4)
      }
      readback.unmap()
      return { pixels, stages: { encodeSubmitMs: submitted - start, readbackWaitAndCopyMs: performance.now() - submitted } }
    } finally {
      for (const value of resources) value.destroy()
      const errors = await Promise.all([device.popErrorScope(), device.popErrorScope(), device.popErrorScope()])
      const error = errors.find(Boolean)
      if (error) throw new Error(error.message)
    }
  }

  // The harness awaits each frame. Serialize error scopes and per-frame GPU
  // allocations even if a caller issues overlapping requests.
  let pending = Promise.resolve()
  return {
    info: { vendor: adapter.info?.vendor, architecture: adapter.info?.architecture, fallback: adapter.info?.isFallbackAdapter },
    lost: device.lost,
    destroy: () => device.destroy(),
    draw(fixture, atlas) {
      const result = pending.then(() => draw(fixture, atlas))
      pending = result.catch(() => {})
      return result
    },
  }
}
