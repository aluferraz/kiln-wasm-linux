// Closed operation set. Programs in the guest supply data, never shader code.
const computeShader = `
@group(0) @binding(0) var<storage, read> a: array<f32>;
@group(0) @binding(1) var<storage, read> b: array<f32>;
@group(0) @binding(2) var<storage, read_write> output: array<f32>;
@group(0) @binding(3) var<uniform> dims: vec4<u32>;

@compute @workgroup_size(64)
fn run(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= dims.x) { return; }
  let n = dims.y;
  let k = dims.z;
  if (k == 0u) {
    output[i] = a[i] + b[i];
    return;
  }
  let row = i / n;
  let col = i % n;
  var sum = 0.0;
  for (var j = 0u; j < k; j++) {
    sum += a[row * k + j] * b[j * n + col];
  }
  output[i] = sum;
}
`

const fractalShader = `
struct View {
  center: vec2<f32>,
  scale: f32,
  iterations: u32,
  size: vec2<f32>,
}
@group(0) @binding(0) var<uniform> view: View;

// One oversized triangle covers the viewport without a seam.
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  return vec4<f32>(select(-1.0, 3.0, i == 1u), select(-1.0, 3.0, i == 2u), 0.0, 1.0);
}
@fragment fn pixel(@builtin(position) p: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = (p.xy - view.size * 0.5) / view.size.x;
  let c = view.center + uv * vec2<f32>(view.scale, -view.scale);
  var z = vec2<f32>(0.0);
  for (var i = 0u; i < view.iterations; i++) {
    z = vec2<f32>(z.x*z.x - z.y*z.y, 2.0*z.x*z.y) + c;
    let r2 = dot(z,z);
    if (r2 > 256.0) {
      let smoothCount = f32(i) + 2.0 - log2(log2(r2) * 0.5);
      let t = 1.8 * log2(1.0 + max(0.0, smoothCount));
      let glow = 0.5 + 0.5 * cos(vec3<f32>(t) + vec3<f32>(0.35, 1.6, 3.15));
      return vec4<f32>(vec3<f32>(0.035,0.065,0.12) + glow * smoothstep(-1.0, 7.0, t), 1.0);
    }
  }
  return vec4<f32>(0.012, 0.02, 0.045, 1.0);
}
`

function range(name, value, min, max, integer = false) {
  if (!Number.isFinite(value) || (integer && !Number.isInteger(value)) || value < min || value > max) {
    throw RangeError(name + ' must be ' + (integer ? 'an integer ' : '') + 'between ' + min + ' and ' + max)
  }
  return value
}

function floats(values, count) {
  if (!(Array.isArray(values) || values instanceof Float32Array) || values.length !== count) {
    throw TypeError('Expected ' + count + ' elements in each corresponding input')
  }
  const result = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    if (!Number.isFinite(values[i]) || !Number.isFinite(result[i] = values[i])) {
      throw TypeError('Expected finite float32 values')
    }
  }
  return result
}

const format = 'rgba8unorm'

export async function createGPU({canvas} = {}) {
  if (!navigator.gpu) throw Error('WebGPU is unavailable. Use a supported browser over HTTPS or localhost.')
  const adapter = await navigator.gpu.requestAdapter({powerPreference:'high-performance'})
  if (!adapter) throw Error('No WebGPU adapter available. Check browser hardware acceleration.')
  const {vendor, architecture, device: model, description, isFallbackAdapter} = adapter.info
  const info = Object.freeze({vendor, architecture, device:model, description, isFallbackAdapter})
  const context = canvas?.getContext('webgpu')
  if (canvas && !context) throw Error('Canvas cannot acquire a WebGPU context')
  const device = await adapter.requestDevice()
  let lost, closed = false
  device.lost.then(reason => { lost = reason })
  let compute, render
  try {
    compute = await device.createComputePipelineAsync({
      layout:'auto',
      compute:{module:device.createShaderModule({code:computeShader}), entryPoint:'run'},
    })
    if (context) {
      const module = device.createShaderModule({code:fractalShader})
      render = await device.createRenderPipelineAsync({
        layout:'auto',
        vertex:{module, entryPoint:'vertex'},
        fragment:{module, entryPoint:'pixel', targets:[{format}]},
      })
      context.configure({device, format, alphaMode:'opaque',
        usage:GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT})
    }
  } catch (error) {
    device.destroy()
    throw error
  }

  let image
  function buffer(data, usage) {
    const value = device.createBuffer({size:data.byteLength, usage:usage | GPUBufferUsage.COPY_DST})
    device.queue.writeBuffer(value, 0, data)
    return value
  }

  async function calculate({op, a, b, m, k, n}) {
    if (op === 'matmul') {
      for (const [key, value] of Object.entries({m,k,n})) range(key,value,1,256,true)
    } else {
      m = range('length',a?.length,1,65536,true)
      k = 0
      n = 1
    }
    const size = m*n*4
    const left = floats(a, k ? m*k : m)
    const right = floats(b, k ? k*n : m)
    const inputs = [
      buffer(left, GPUBufferUsage.STORAGE),
      buffer(right, GPUBufferUsage.STORAGE),
      device.createBuffer({size, usage:GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC}),
      buffer(new Uint32Array([m*n,n,k,0]), GPUBufferUsage.UNIFORM),
    ]
    const staging = device.createBuffer({size, usage:GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST})
    try {
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginComputePass()
      pass.setPipeline(compute)
      pass.setBindGroup(0, device.createBindGroup({
        layout:compute.getBindGroupLayout(0),
        entries:inputs.map((value, binding) => ({binding, resource:{buffer:value}})),
      }))
      pass.dispatchWorkgroups(Math.ceil(m*n/64))
      pass.end()
      encoder.copyBufferToBuffer(inputs[2], 0, staging, 0, size)
      device.queue.submit([encoder.finish()])
      await staging.mapAsync(GPUMapMode.READ)
      const result = Array.from(new Float32Array(staging.getMappedRange()))
      if (!result.every(Number.isFinite)) throw RangeError('Non-finite float32 output')
      return {result}
    } finally {
      for (const item of [...inputs, staging]) item.destroy()
    }
  }

  async function display({op, width=800, height=500, rgba, iterations=128, centerX=-0.6, centerY=0, scale=3.4}) {
    range('width',width,1,1920,true)
    range('height',height,1,1080,true)
    const size = {width,height}
    let params
    if (op === 'mandelbrot') {
      range('iterations',iterations,1,512,true)
      range('centerX',centerX,-4,4)
      range('centerY',centerY,-4,4)
      range('scale',scale,0.00001,16)
      const view = new Float32Array([centerX,centerY,scale,0,width,height,0,0])
      new Uint32Array(view.buffer)[3] = iterations
      params = buffer(view, GPUBufferUsage.UNIFORM)
    } else if (!(rgba instanceof Uint8Array) || rgba.length !== width*height*4) {
      throw TypeError('Expected a packed RGBA8 Uint8Array matching the frame dimensions')
    }
    try {
      if (!image || image.width !== width || image.height !== height) {
        image?.destroy()
        canvas.width = width
        canvas.height = height
        image = device.createTexture({size, format, usage:GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST})
      }
      const encoder = device.createCommandEncoder()
      if (params) {
        const pass = encoder.beginRenderPass({colorAttachments:[
          {view:image.createView(), loadOp:'clear', clearValue:[0,0,0,1], storeOp:'store'},
        ]})
        pass.setPipeline(render)
        pass.setBindGroup(0, device.createBindGroup({
          layout:render.getBindGroupLayout(0), entries:[{binding:0, resource:{buffer:params}}],
        }))
        pass.draw(3)
        pass.end()
      } else {
        device.queue.writeTexture({texture:image}, rgba, {bytesPerRow:width*4}, size)
      }
      encoder.copyTextureToTexture({texture:image}, {texture:context.getCurrentTexture()}, size)
      device.queue.submit([encoder.finish()])
      await device.queue.onSubmittedWorkDone()
      return params ? {width,height,iterations,centerX,centerY,scale} : size
    } finally { params?.destroy() }
  }

  async function readback() {
    if (!image) throw Error('No frame has been rendered')
    const {width,height} = image
    const bytesPerRow = Math.ceil(width*4 / 256) * 256
    const staging = device.createBuffer({
      size:bytesPerRow*height, usage:GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    })
    try {
      const encoder = device.createCommandEncoder()
      encoder.copyTextureToBuffer({texture:image}, {buffer:staging,bytesPerRow}, {width,height})
      device.queue.submit([encoder.finish()])
      await staging.mapAsync(GPUMapMode.READ)
      const mapped = new Uint8Array(staging.getMappedRange())
      const rgba = new Uint8Array(width*height*4)
      for (let i = 0; i < height; i++) {
        rgba.set(mapped.subarray(i*bytesPerRow,i*bytesPerRow+width*4), i*width*4)
      }
      return {width,height,rgba}
    } finally { staging.destroy() }
  }

  let busy = false
  async function execute(request) {
    if (closed) throw Error('WebGPU device closed')
    if (lost) throw Error('WebGPU device lost. ' + lost.message)
    if (request.op === 'info') return info
    if (busy) throw Error('WebGPU is busy')
    busy = true
    device.pushErrorScope('validation')
    device.pushErrorScope('out-of-memory')
    try {
      if (['add','matmul'].includes(request.op)) return await calculate(request)
      if (!context) throw Error('Display operations require a WebGPU canvas')
      if (request.op === 'readback') return await readback()
      if (['mandelbrot','frame'].includes(request.op)) return await display(request)
      throw Error('Unsupported WebGPU operation')
    } finally {
      const problem = await device.popErrorScope()
      const validation = await device.popErrorScope()
      busy = false
      if (problem || validation) throw Error((problem || validation).message)
    }
  }
  function close() {
    if (closed) return
    closed = true
    context?.unconfigure()
    image?.destroy()
    device.destroy()
  }
  return {info, execute, close}
}
