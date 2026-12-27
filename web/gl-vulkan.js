// Vulkan compute queue. A dispatch contains only SPIR-V, workgroup counts
// and snapshots of the bound host-visible buffers in descriptor set zero.
import nagaUrl from 'naga-wasm/naga_bg.wasm?url'

let compiler
async function openDevice() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) throw Error('No WebGPU adapter')
  const device = await adapter.requestDevice()
  return { device, info: adapter.info }
}

async function dispatch(device, header, read) {
  const [size, x, y, z] = header
  if (size > 1024 * 1024 || size < 20 || size % 4 || x * y * z > 65536 || !x || !y || !z)
    throw Error('Invalid dispatch')
  const lengths = header.slice(4)
  const total = lengths.reduce((n, l) => n + (l & 0x7fffffff), 0)
  if (total > 8 * 1024 * 1024 || lengths.some((l) => l % 4)) throw Error('Invalid descriptor ranges')
  const spirv = await read(size)
  const input = await read(total)
  compiler ??= import('naga-wasm').then(async (m) => {
    await m.init({ module_or_path: nagaUrl })
    return m
  })
  const { translate } = await compiler
  const code = translate({ from: 'spirv', to: 'wgsl', source: spirv })
  if (code.length > 4 * 1024 * 1024) throw Error('Shader too large')
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code }), entryPoint: 'main' },
  })
  const buffers = []
  const entries = []
  let offset = 0
  device.pushErrorScope('validation')
  device.pushErrorScope('out-of-memory')
  try {
    for (const [binding, bits] of lengths.entries()) {
      const size = bits & 0x7fffffff
      if (!size) continue
      const type = bits >>> 31 ? GPUBufferUsage.UNIFORM : GPUBufferUsage.STORAGE
      const buffer = device.createBuffer({
        size,
        usage: type | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
      })
      buffers.push(buffer)
      device.queue.writeBuffer(buffer, 0, input, offset, size)
      entries.push({ binding, resource: { buffer } })
      offset += size
    }
    const commands = device.createCommandEncoder()
    const pass = commands.beginComputePass()
    pass.setPipeline(pipeline)
    if (entries.length)
      pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }))
    pass.dispatchWorkgroups(x, y, z)
    pass.end()
    const staging = device.createBuffer({
      size: total || 4,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    })
    buffers.push(staging)
    offset = 0
    for (const {
      resource: { buffer },
    } of entries) {
      commands.copyBufferToBuffer(buffer, 0, staging, offset, buffer.size)
      offset += buffer.size
    }
    device.queue.submit([commands.finish()])
    await staging.mapAsync(GPUMapMode.READ)
    const result = new Uint8Array(staging.getMappedRange()).slice(0, total)
    staging.unmap()
    return result
  } finally {
    for (const b of buffers) b.destroy()
    const allocation = await device.popErrorScope()
    const invalid = await device.popErrorScope()
    if (allocation || invalid) throw Error((allocation || invalid).message)
  }
}

export function listenVulkan(vsock) {
  let gpu,
    active = 0,
    tail = Promise.resolve(),
    closed = false
  const listener = vsock.listen(4282, async (stream) => {
    if (closed || active >= 4) return stream.close()
    active++
    const timeout = setTimeout(() => stream.close(), 30000)
    const read = async (n) => {
      const data = await stream.readExactly(n)
      if (data.length !== n) throw Error('Incomplete dispatch')
      return data
    }
    try {
      const data = await read(48)
      const header = new Uint32Array(data.buffer, data.byteOffset, 12)
      const { device, info } = await (gpu ??= openDevice())
      let output
      if (!header[0]) {
        output = new Uint8Array(128)
        const name = [
          'Kiln WebGPU',
          info.vendor,
          info.architecture,
          info.isFallbackAdapter ? 'software' : '',
        ]
          .join(' ')
          .trim()
        new TextEncoder().encodeInto(name, output.subarray(0, 127))
      } else {
        // Serialize error scopes on this queue.
        const job = tail.then(() => dispatch(device, header, read))
        tail = job.catch(() => {})
        output = await job
      }
      const reply = new Uint8Array(4 + output.length)
      reply.set(output, 4)
      await stream.write(reply)
    } catch (e) {
      console.warn('Vulkan compute:', String(e.message).slice(0, 256))
      await stream.write(Uint8Array.of(1, 0, 0, 0)).catch(() => {})
    } finally {
      active--
      clearTimeout(timeout)
    }
  })
  return {
    close() {
      closed = true
      listener.close()
      gpu?.then(({ device }) => device.destroy()).catch(() => {})
    },
  }
}
