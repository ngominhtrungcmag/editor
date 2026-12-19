// SPDX-License-Identifier: MPL-2.0
import { encodeScene, UnsupportedScene } from './scene.mjs'

const shader = `
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) color: vec4f,
}

@group(0) @binding(0) var<uniform> surface: vec2f;

@vertex fn vs(@location(0) xy: vec2f, @location(1) color: vec4f) -> Vertex {
  return Vertex(vec4f(xy / surface * vec2f(2, -2) + vec2f(-1, 1), 0, 1), color);
}

@fragment fn fs(fragment: Vertex) -> @location(0) vec4f {
  return fragment.color;
}
`

// Every fallback callback produces the entire frame. GPU state is local to
// this session and permanently disabled by the first runtime failure or loss.
export function createPilot({ loadWasm, openGpu, fallback }) {
  let ready
  let disabled
  const useFallback = async (scene, reason) => ({ arm: 'canvas', reason, pixels: await fallback(scene) })

  return async (scene) => {
    if (disabled) return useFallback(scene, disabled)
    let encoded
    try {
      encoded = encodeScene(scene)
    } catch (error) {
      if (!(error instanceof UnsupportedScene)) throw error
      return useFallback(scene, 'unsupported')
    }
    ready ??= (async () => {
      let wasm
      try {
        wasm = await loadWasm()
        if (wasm.abi_version() !== 1 || typeof wasm.tessellate !== 'function') throw new Error('ABI')
      } catch {
        disabled = 'wasm-unavailable'
        return
      }
      try {
        const gpu = await openGpu()
        // Render calls are serialized by the GPU backend. Rejecting this
        // promise also counts as loss so an injected backend fails closed.
        const onLoss = () => { disabled = 'device-lost' }
        gpu.lost.then(onLoss, onLoss)
        return { wasm, gpu }
      } catch {
        disabled = 'gpu-unavailable'
      }
    })()
    const state = await ready
    if (disabled) return useFallback(scene, disabled)
    let vertices
    try {
      vertices = state.wasm.tessellate(encoded.input)
    } catch (error) {
      // Rust returns a string for a rejected shape via wasm-bindgen.
      if (typeof error === 'string') return useFallback(scene, 'unsupported')
      disabled = 'render-failed'
      return useFallback(scene, disabled)
    }
    let pixels
    try {
      pixels = await state.gpu.draw(encoded.width, encoded.height, vertices, () => !disabled)
    } catch {
      disabled ??= 'render-failed'
    }
    if (disabled) return useFallback(scene, disabled)
    return { arm: 'gpu', pixels }
  }
}

export async function openBrowserGpu(gpu = globalThis.navigator?.gpu) {
  const adapter = await gpu?.requestAdapter()
  if (!adapter) throw new Error('WebGPU adapter unavailable')
  const device = await adapter.requestDevice()
  let pipeline
  const blend = { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
  try {
    const module = device.createShaderModule({ code: shader })
    pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: {
        module, entryPoint: 'vs',
        buffers: [{ arrayStride: 24, attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x2' },
          { shaderLocation: 1, offset: 8, format: 'float32x4' },
        ] }],
      },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm', blend: { color: blend, alpha: blend } }] },
      primitive: { topology: 'triangle-list' },
      multisample: { count: 4 },
    })
  } catch (error) {
    device.destroy()
    throw error
  }

  async function draw(width, height, vertices) {
    const size = [width, height]
    const stride = Math.ceil(width * 4 / 256) * 256
    const resources = []
    const buffer = (descriptor) => {
      const value = device.createBuffer(descriptor)
      resources.push(value)
      return value
    }
    const texture = (descriptor) => {
      const value = device.createTexture({ size, format: 'rgba8unorm', ...descriptor })
      resources.push(value)
      return value
    }
    for (const filter of ['internal', 'out-of-memory', 'validation']) device.pushErrorScope(filter)
    try {
      const msaa = texture({ sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT })
      const target = texture({ usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC })
      const readback = buffer({ size: stride * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
      const vertex = buffer({ size: Math.max(24, vertices.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST })
      const uniform = buffer({ size: 8, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
      if (vertices.length) device.queue.writeBuffer(vertex, 0, vertices)
      device.queue.writeBuffer(uniform, 0, new Float32Array(size))
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: uniform } }],
      })
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginRenderPass({ colorAttachments: [{
        view: msaa.createView(), resolveTarget: target.createView(),
        clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'discard',
      }] })
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, bindGroup)
      pass.setVertexBuffer(0, vertex)
      pass.draw(vertices.length / 6)
      pass.end()
      encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: stride }, size)
      device.queue.submit([encoder.finish()])
      await readback.mapAsync(GPUMapMode.READ)
      const mapped = new Uint8Array(readback.getMappedRange())
      const pixels = new Uint8Array(width * height * 4)
      for (let row = 0; row < height; row++) {
        pixels.set(mapped.subarray(row * stride, row * stride + width * 4), row * width * 4)
      }
      readback.unmap()
      return pixels
    } finally {
      for (const resource of resources) resource.destroy()
      const errors = await Promise.all([device.popErrorScope(), device.popErrorScope(), device.popErrorScope()])
      const error = errors.find(Boolean)
      if (error) throw new Error(error.message)
    }
  }

  let pending = Promise.resolve()
  return {
    info: { vendor: adapter.info?.vendor, architecture: adapter.info?.architecture, fallback: adapter.info?.isFallbackAdapter },
    lost: device.lost,
    destroy: () => device.destroy(),
    draw(width, height, vertices, enabled = () => true) {
      const result = pending.then(() => {
        if (!enabled()) throw new Error('renderer disabled')
        return draw(width, height, vertices)
      })
      pending = result.catch(() => {})
      return result
    },
  }
}
