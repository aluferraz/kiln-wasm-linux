import {monitorShader} from './monitor-shader.js'
import {virtualMonitor} from './mutter.js'
import { listenVideo } from './gl-video.js'
import { listenVulkan } from './gl-vulkan.js'
import { api } from './gl-api.js'

const methods = Object.keys(api)
const maxBytes = 8 * 1024 * 1024
const encoder = new TextEncoder(),
  decoder = new TextDecoder()
const bytes = (view) => new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
const ints = (values) => bytes(Int32Array.from(values))
const floats = (values) => bytes(Float32Array.from(values))
const adapted = {
  getFloat: 'getParameter',
  getTexFloat: 'getTexParameter',
  getUniformFloat: 'getUniform',
  getVertexAttribFloat: 'getVertexAttrib',
}
function glsl(source, desktop) {
  if (!desktop) return source
  // Desktop core shaders using ES-compatible language features.
  return source.replace(
    /^\s*#version\s+(?:3[3-9]0|4[0-6]0)(?:\s+core)?[^\n]*/,
    '#version 300 es\nprecision highp float;\nprecision highp int;',
  )
}

export function context(present,monitor) {
  let monitorCommand,mirSwap,readback=false,wayland=false,draws=0
  let gl,
    desktop,
    serial = 0,
    error = 0
  const objects = new Map(),
    ids = new WeakMap()
  const locations = new Map()
  function register(obj) {
    if (!obj) return 0
    if (objects.size >= 8192) throw Error('Too many objects')
    ids.set(obj, ++serial)
    objects.set(serial, obj)
    return serial
  }
  function argument(id) {
    if (!id || id === 0xffffffff) return null
    if (!objects.has(id)) throw Error('Invalid object')
    return objects.get(id)
  }
  function run(header, data) {
    const u = new Uint32Array(header.buffer, header.byteOffset, 12),
      f = new Float32Array(header.buffer, header.byteOffset, 12)
    const method = methods[u[1]]
    if (!method) throw Error('Invalid operation')
    const a = Array.from(api[method], (type, k) => {
      const i = k + 2
      switch (type) {
        case 'o':
          return argument(u[i])
        case 'u':
          return u[i]
        case 'i':
          return u[i] | 0
        case 'f':
          return f[i]
        case 'S':
          return decoder.decode(data)
        case 'F':
          return new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)
        case 'U':
          return new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4)
        case 'I':
          return new Int32Array(data.buffer, data.byteOffset, data.byteLength / 4)
      }
    })
    if (method === 'initialize') {
      const [width, height, mode] = a
      if (wayland && gl && u[5]===2 && width>0 && height>0 && width<=1920 && height<=1080){
        gl.canvas.width=width
        gl.canvas.height=height
        return 1
      }
      if (gl || !width || !height || width > 1920 || height > 1080) return 0
      desktop = mode
      wayland=u[5]===2
      const mir=u[5]===3
      if(mir && (!monitor?.touch || width!==monitor.canvas.width || height!==monitor.canvas.height))return 0
      const virtual=monitor && !monitor.touch && u[5]===1
      const target=virtual ? new OffscreenCanvas(monitor.canvas.width,monitor.canvas.height) : new OffscreenCanvas(width,height)
      gl = target.getContext('webgl2', {
        alpha:wayland,
        failIfMajorPerformanceCaveat:!!virtual||wayland||mir,
        preserveDrawingBuffer: true,
        antialias: false,
        stencil: true,
        powerPreference: 'high-performance',
      })
      if(wayland && gl){
        const ext=gl.getExtension('WEBGL_debug_renderer_info')
        const renderer=ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER)
        if(/swiftshader|llvmpipe|software/i.test(renderer))return 0
        monitor?.event('GTK context',renderer)
      }
      if((virtual||mir) && !gl)monitor.event('context failed','Hardware WebGL 2 unavailable')
      if((virtual||mir) && gl){
        const ext=gl.getExtension('WEBGL_debug_renderer_info')
        const renderer=ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER)
        if(/swiftshader|llvmpipe|software/i.test(renderer)){
          monitor.event('context failed',renderer)
          return 0
        }
        // Some Android GPU processes lose the context while copying an
        // OffscreenCanvas into a 2D canvas. Present completed WebGL frames
        // through the bounded readback path there, keeping Qt on the GPU.
        readback=mir && /Android/i.test(globalThis.navigator?.userAgent||'')
        const output=monitor.canvas.getContext('2d',{alpha:false,willReadFrequently:readback})
        if(mir){
          mirSwap=rgba=>{
            if(gl.isContextLost()){
              monitor.event('context failed','Lost the Mir graphics context')
              return 0
            }
            if(rgba)output.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer),width,height),0,0)
            else output.drawImage(target,0,0)
            monitor.frame({draws,renderer})
            return 1
          }
        }else monitorCommand=virtualMonitor(gl,stats=>{
          output.drawImage(target,0,0)
          monitor.frame({...stats,renderer})
        })
        monitor.event('context',renderer)
      }
      return gl ? 1 : 0
    }
    if (!gl) throw Error('Missing context')
    if (method === 'swap') {
      if(mirSwap&&!readback)return mirSwap()
      const width = gl.drawingBufferWidth,
        height = gl.drawingBufferHeight
      const readStart=globalThis.__kilnTrace?performance.now():0
      const rgba = new Uint8Array(width * height * 4)
      const fb = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)
      const pbo = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING)
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
      const alignment = gl.getParameter(gl.PACK_ALIGNMENT)
      gl.pixelStorei(gl.PACK_ALIGNMENT, 4)
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
      globalThis.__kilnTrace?.('gpu-readback',{width,height,bytes:rgba.length,durationMs:performance.now()-readStart})
      gl.pixelStorei(gl.PACK_ALIGNMENT, alignment)
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo)
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb)
      const stride = width * 4,
        line = new Uint8Array(stride)
      for (let y = 0; y < Math.floor(height / 2); y++) {
        const top = y * stride,
          bottom = (height - y - 1) * stride
        line.set(rgba.subarray(top, top + stride))
        rgba.copyWithin(top, bottom, bottom + stride)
        rgba.set(line, bottom)
      }
      if(mirSwap)return mirSwap(rgba)
      if(wayland){
        for(let i=0;i<rgba.length;i+=4){
          const red=rgba[i];rgba[i]=rgba[i+2];rgba[i+2]=red
        }
        monitor?.event('GTK frame',{width,height,draws})
        return rgba
      }
      present({ width, height, rgba, title: 'Linux OpenGL · WebGL 2' })
      return 1
    }
    if (method === 'getError' && error) {
      const e = error
      error = 0
      return e
    }
    if (method === 'getString') {
      if (a[0] === gl.VERSION)
        return encoder.encode(
          desktop ? '3.3 Kiln (WebGL 2 subset)' : 'OpenGL ES 3.0 Kiln (WebGL 2 subset)',
        )
      if (a[0] === gl.SHADING_LANGUAGE_VERSION)
        return encoder.encode(desktop ? '3.30 Kiln (ES compatible subset)' : 'OpenGL ES GLSL ES 3.00')
      if (a[0] === 0x1f03) return new Uint8Array()
      return encoder.encode(String(gl.getParameter(a[0]) ?? ''))
    }
    if (method === 'pixelStorei' && ![gl.PACK_ALIGNMENT, gl.UNPACK_ALIGNMENT].includes(a[0]))
      throw Error('Unsupported pixel storage')
    if (method === 'shaderSource') {
      if (data.length > 1024 * 1024) throw Error('Shader too large')
      a[1] = glsl(a[1], desktop)
      if(monitorCommand||mirSwap||(wayland&&monitor?.touch))a[1]=monitorShader(a[1],gl.getShaderParameter(a[0],gl.SHADER_TYPE)===gl.FRAGMENT_SHADER)
    }
    if (method === 'getUniformLocation') {
      const key = u[2] + '-' + a[1]
      if (locations.has(key)) return locations.get(key)
      const id = register(gl.getUniformLocation(...a)) || -1
      if (id !== -1) locations.set(key, id)
      return id
    }
    if (method === 'linkProgram' || method === 'deleteProgram') {
      for (const [key, id] of locations)
        if (key.startsWith(u[2] + '-')) {
          locations.delete(key)
          objects.delete(id)
        }
    }
    if (method === 'getShaderParameter' || method === 'getProgramParameter') {
      if (a[1] === 0x8b84)
        return (
          (method === 'getShaderParameter' ? gl.getShaderInfoLog(a[0]) : gl.getProgramInfoLog(a[0]))
            ?.length + 1 || 0
        )
      if (a[1] === 0x8b88) return gl.getShaderSource(a[0])?.length + 1 || 0
    }
    if (method === 'bufferData') {
      if (a[1] > maxBytes) throw Error('Buffer too large')
      if (data.length) a[1] = data
    }
    if (method === 'bufferSubData') a.push(data)
    if (method === 'readPixels') {
      const size = a.pop()
      if (size > maxBytes) throw Error('Read too large')
      const out = new Uint8Array(size)
      gl.readPixels(...a, out)
      return out
    }
    if (method === 'texImage2D' || method === 'texSubImage2D') {
      if(mirSwap && a[6]===0x80e1){
        if(a[7]!==gl.UNSIGNED_BYTE || data.length%4)throw Error('Invalid Mir BGRA pixels')
        // Mir's Wayland buffers arrive as BGRA bytes. Keep the caller's
        // input untouched, including shared views used by vsock.
        const pixels=new Uint8Array(data)
        for(let i=0;i<pixels.length;i+=4){
          const b=pixels[i];pixels[i]=pixels[i+2];pixels[i+2]=b
        }
        a[6]=gl.RGBA
        if(method==='texImage2D' && a[2]===0x80e1)a[2]=gl.RGBA
        a.push(pixels.length?pixels:null)
      }else a.push(data.length?data:null)
    }
    if (method === 'texStorage3D' && a[3] * a[4] * a[5] > 4194304) throw Error('Texture too large')
    if (method === 'texStorage2D' && a[3] * a[4] > 4194304) throw Error('Texture too large')
    if (
      ['texImage2D', 'copyTexImage2D', 'renderbufferStorage', 'renderbufferStorageMultisample'].includes(
        method,
      )
    ) {
      const i = {
        texImage2D: 3,
        copyTexImage2D: 5,
        renderbufferStorage: 2,
        renderbufferStorageMultisample: 3,
      }[method]
      if (a[i] * a[i + 1] > 4194304) throw Error('Image too large')
    }
    // WebGL 2 lacks clamp-to-border. GTK uses it for edge sampling.
    if(wayland && method==="samplerParameteri" && a[2]===0x812d)a[2]=gl.CLAMP_TO_EDGE
    if(method==='waitSync')a.push(-1)
    const result = gl[adapted[method] || method](...a)
    if((wayland||mirSwap) && /^(drawArrays|drawElements|drawRangeElements)/.test(method))draws++
    if(monitorCommand||wayland||mirSwap){
      monitorCommand?.(method,a)
      if(method==='getParameter'&&a[0]===gl.MAX_TEXTURE_SIZE)monitor?.event('texture limit',result)
      if(method==='compileShader'&&!gl.getShaderParameter(a[0],gl.COMPILE_STATUS))
        monitor?.event('shader',gl.getShaderInfoLog(a[0])?.slice(0,300))
      if(method==='linkProgram'&&!gl.getProgramParameter(a[0],gl.LINK_STATUS))
        monitor?.event('program',gl.getProgramInfoLog(a[0])?.slice(0,300))
    }
    if (method==='fenceSync'||method.startsWith('create')) return register(result)
    if (method.startsWith('delete')) objects.delete(u[2])
    if (method === 'getShaderPrecisionFormat')
      return ints([result.rangeMin, result.rangeMax, result.precision])
    if (method === 'getAttachedShaders') return ints(result.map((s) => ids.get(s)))
    if (method === 'getActiveUniform' || method === 'getActiveAttrib') {
      if (!result) return new Uint8Array()
      const name = encoder.encode(result.name),
        info = new Uint8Array(8 + name.length)
      info.set(ints([result.size, result.type]))
      info.set(name, 8)
      return info
    }
    if (typeof result === 'string') {
      if (method === 'getShaderSource' || method.endsWith('InfoLog')) return encoder.encode(result)
      throw Error('Expected numeric parameter')
    }
    if (ArrayBuffer.isView(result) || Array.isArray(result))
      return (adapted[method] ? floats : ints)(result)
    if (adapted[method]) return floats([ids.get(result) ?? result])
    return Number(ids.get(result) ?? result) || 0
  }
  return {
    execute(header, data) {
      try {
        return run(header, data)
      } catch (exception) {
        if(monitor && header.byteLength>=48){
          const request=new DataView(header.buffer,header.byteOffset,48)
          if(methods[request.getUint32(4,true)]==='initialize' && request.getUint32(20,true)===1)
            monitor.event('context failed',exception.message)
        }
        if(wayland||mirSwap)monitor?.event('GL error',exception.message)
        error ||= 0x0502
        return 0
      }
    },
    close() {
      gl?.getExtension('WEBGL_lose_context')?.loseContext()
    },
  }
}

// One stream per context. Each little-endian request has a payload length,
// method number and ten 32-bit argument slots. Replies contain a scalar
// and the byte length of optional data. No pointers cross the boundary.
export function listenGL(device, present, monitor) {
  const clients = new Set()
  const vk = listenVulkan(device)
  const video = listenVideo(device)
  const listener = device.listen(4281, async (stream) => {
    if (clients.size >= 4) return stream.close()
    clients.add(stream)
    const session = context(present,monitor)
    const trace=globalThis.__kilnTrace
    let client='pbuffer',start=0,commands=0,upload=0,download=0,executeMs=0,sendMs=0
    try {
      for (;;) {
        const header = await stream.readExactly(48)
        if (header.length !== 48) return
        const size = new DataView(header.buffer, header.byteOffset, 12).getUint32(0, true)
        if (size > maxBytes) return
        const data = await stream.readExactly(size)
        if (data.length !== size) return
        const t=trace?performance.now():0
        if(trace&&!start)start=t
        const reply = session.execute(header, data)
        const executed=trace?performance.now():0
        const n = reply.byteLength || 0
        if (n > maxBytes) return
        const packet = new Uint8Array(8 + n)
        new Uint32Array(packet.buffer, 0, 2).set([typeof reply === 'number' ? reply : 0, n])
        if (n) packet.set(reply, 8)
        await stream.write(packet)
        if(trace){
          const h=new Uint32Array(header.buffer,header.byteOffset,12)
          const method=methods[h[1]]
          if(method==='initialize')client=['pbuffer','mutter','gtk','mir'][h[5]]||'unknown'
          const end=performance.now()
          commands++; upload+=48+size; download+=packet.length
          executeMs+=executed-t;sendMs+=end-executed
          if(method==='swap'||method==='flush'||method==='finish'||end-start>500){
            trace('gl-stream',{client,commands,upload,download,executeMs,sendMs,durationMs:end-start,barrier:method})
            start=commands=upload=download=executeMs=sendMs=0
          }
        }
      }
    } finally {
      session.close()
      clients.delete(stream)
    }
  })
  return {
    close() {
      listener.close()
      vk.close()
      video.close()
      for (const client of clients) client.close()
    },
  }
}
