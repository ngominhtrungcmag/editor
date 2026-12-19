// SPDX-License-Identifier: MPL-2.0
import { encodePaintScene, paintFloats } from './paint-scene.mjs'
import { UnsupportedScene } from './scene.mjs'

const shader = `
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) paint: u32,
  @location(1) @interpolate(linear, sample) sampleXY: vec2f,
}

@group(0) @binding(0) var<uniform> surface: vec2f;
@group(0) @binding(1) var<storage, read> paints: array<vec4f>;
@group(0) @binding(2) var<storage, read> images: array<u32>;

@vertex fn vs(@location(0) xy: vec2f, @location(1) marker: f32) -> Vertex {
  return Vertex(vec4f(xy / surface * vec2f(2, -2) + vec2f(-1, 1), 0, 1), u32(marker * 256) - 1u, xy);
}

fn mapped(row: u32, xy: vec2f) -> vec2f {
  let p = vec3f(xy, 1);
  return vec2f(dot(paints[row].xyz, p), dot(paints[row + 1u].xyz, p));
}

fn offset(base: u32, i: u32) -> f32 {
  return paints[base + 12u + i / 4u][i % 4u];
}

@fragment fn fs(fragment: Vertex) -> @location(0) vec4f {
  let base = fragment.paint * ${paintFloats / 4}u;
  let settings = paints[base];
  for (var i = 0u; i < u32(settings.w); i++) {
    let row = base + 14u + i * 2u;
    let xy = mapped(row, fragment.sampleXY);
    if (any(xy < vec2f(0)) || xy.x >= paints[row].w || xy.y >= paints[row + 1u].w) { discard; }
  }
  let kind = u32(settings.x);
  var color = paints[base + 4u];
  let xy = mapped(base + 1u, floor(fragment.position.xy) + vec2f(0.5));
  if (kind == 4u) {
    let size = vec2f(paints[base + 1u].w, paints[base + 2u].w);
    let texel = vec2u(clamp(xy, vec2f(0), size - vec2f(1)));
    let index = u32(paints[base + 3u].x) + texel.y * u32(size.x) + texel.x;
    color = unpack4x8unorm(images[index]);
  } else if (kind != 0u) {
    var t = xy.x;
    if (kind == 2u) { t = length(xy); }
    if (kind == 3u) {
      t = 0.0;
      if (any(xy != vec2f(0))) { t = fract(atan2(xy.y, xy.x) / 6.28318530718); }
    }
    var previous = offset(base, 0u);
    for (var i = 1u; i < u32(settings.z); i++) {
      let next = offset(base, i);
      let right = paints[base + 4u + i];
      color = mix(color, right, clamp((t - previous) / (next - previous), 0, 1));
      if (t <= next) { break; }
      previous = next;
    }
  }
  let alpha = color.a * settings.y;
  return vec4f(color.rgb * alpha, alpha);
}
`

export function createPaintPilot({ loadWasm, openGpu, fallback }) {
  let wasm
  let gpu
  let disabled
  let busy = false
  const canvas = async (scene, reason) => ({ arm: 'canvas', reason, pixels: await fallback(scene) })
  return async (scene) => {
    if (disabled || busy) return canvas(scene, disabled ?? 'busy')
    busy = true
    try {
      let frame
      try {
        frame = encodePaintScene(scene)
      } catch (error) {
        if (!(error instanceof UnsupportedScene)) throw error
        return canvas(scene, 'unsupported')
      }

      let vertices
      try {
        if (!wasm) {
          const binding = await loadWasm()
          if (binding.abi_version() !== 1 || typeof binding.tessellate !== 'function') throw new Error('ABI')
          wasm = binding
        }
        vertices = wasm.tessellate(frame.input)
      } catch (error) {
        if (wasm && typeof error === 'string') return canvas(scene, 'unsupported')
        disabled = wasm ? 'render-failed' : 'wasm-unavailable'
        return canvas(scene, disabled)
      }

      if (!gpu) {
        try {
          gpu = await openGpu()
          const onLoss = () => { disabled = 'device-lost' }
          gpu.lost.then(onLoss, onLoss)
        } catch {
          disabled = 'gpu-unavailable'
          return canvas(scene, disabled)
        }
      }
      try {
        const pixels = await gpu.draw(frame, vertices)
        if (!disabled) return { arm: 'gpu', pixels }
      } catch {
        disabled ??= 'render-failed'
      }
      return canvas(scene, disabled)
    } finally {
      busy = false
    }
  }
}

export async function openPaintGpu(gpu = globalThis.navigator?.gpu) {
  const adapter = await gpu?.requestAdapter()
  if (!adapter) throw new Error('WebGPU adapter unavailable')
  const device = await adapter.requestDevice()
  let pipelines
  let bindings
  const over = { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
  try {
    const module = device.createShaderModule({ code: shader })
    const errors = (await module.getCompilationInfo()).messages.filter(({ type }) => type === 'error')
    if (errors.length) throw new Error(errors.map(({ message }) => message).join('\n'))
    bindings = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
    ] })
    const layout = device.createPipelineLayout({ bindGroupLayouts: [bindings] })
    pipelines = await Promise.all([over, { ...over, dstFactor: 'one-minus-src' }].map((color) =>
      device.createRenderPipelineAsync({
        layout,
        vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: 24, attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x2' },
          { shaderLocation: 1, offset: 8, format: 'float32' },
        ] }] },
        fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm', blend: { color, alpha: over } }] },
        primitive: { topology: 'triangle-list' },
        multisample: { count: 4 },
      }),
    ))
  } catch (error) {
    device.destroy()
    throw error
  }

  async function draw({ width, height, table, images, blends }, vertices) {
    const size = [width, height]
    const stride = Math.ceil(width * 4 / 256) * 256
    const resources = []
    const buffer = (size, usage) => {
      const result = device.createBuffer({ size, usage })
      resources.push(result)
      return result
    }
    const upload = (data, usage) => {
      const result = buffer(Math.max(24, data.byteLength), usage | GPUBufferUsage.COPY_DST)
      if (data.length) device.queue.writeBuffer(result, 0, data)
      return result
    }
    const texture = (usage, sampleCount) => {
      const result = device.createTexture({ size, usage, sampleCount, format: 'rgba8unorm' })
      resources.push(result)
      return result
    }
    for (const filter of ['internal', 'out-of-memory', 'validation']) device.pushErrorScope(filter)
    try {
      const msaa = texture(GPUTextureUsage.RENDER_ATTACHMENT, 4)
      const target = texture(GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC, 1)
      const readback = buffer(stride * height, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ)
      const vertex = upload(vertices, GPUBufferUsage.VERTEX)
      const uniform = upload(new Float32Array(size), GPUBufferUsage.UNIFORM)
      const paint = upload(table, GPUBufferUsage.STORAGE)
      const image = upload(images, GPUBufferUsage.STORAGE)
      const bindGroup = device.createBindGroup({
        layout: bindings,
        entries: [uniform, paint, image].map((buffer, binding) => ({ binding, resource: { buffer } })),
      })
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginRenderPass({ colorAttachments: [{
        view: msaa.createView(), resolveTarget: target.createView(),
        clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'discard',
      }] })
      pass.setBindGroup(0, bindGroup)
      pass.setVertexBuffer(0, vertex)
      // Preserve sibling order. Common source-over frames use a single draw.
      let first = 0
      const count = vertices.length / 6
      const blendAt = (index) => blends[vertices[index * 6 + 2] * 256 - 1]
      let blend = blendAt(0)
      for (let i = 3; i <= count; i += 3) {
        const next = blendAt(i)
        if (i < count && blend === next) continue
        pass.setPipeline(pipelines[Number(blend)])
        pass.draw(i - first, 1, first)
        first = i
        blend = next
      }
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

  return {
    draw, lost: device.lost, destroy: () => device.destroy(),
    info: { vendor: adapter.info?.vendor, architecture: adapter.info?.architecture, fallback: adapter.info?.isFallbackAdapter },
  }
}
