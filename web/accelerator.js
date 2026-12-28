import {listenGL} from './gl.js'
import {displayDevice} from './display.js'
import {vsockDevice} from './.lowland/machine/index.ts'
import {createGPU} from './gpu.js'

// One request per Linux AF_VSOCK stream. A little-endian byte count precedes
// JSON in each direction. The guest never supplies shaders or adapter handles.
const limit = 4 * 1024 * 1024
const permitted = new Set(['info', 'matmul', 'add', 'mandelbrot'])
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8',{fatal:true})

async function reply(stream, value) {
  const json = encoder.encode(JSON.stringify(value))
  if (json.length > limit) throw Error('Result too large')
  const message = new Uint8Array(json.length+4)
  new DataView(message.buffer).setUint32(0,json.length,true)
  message.set(json,4)
  await stream.write(message)
}

export function gpuChannel({canvas, onStatus, onRender, monitor}) {
  const device = vsockDevice()
  let active = 0
  let closed = false
  let pending
  function open() {
    if (closed) throw Error('Graphics stopped')
    return pending ??= createGPU({canvas}).then(gpu=>{
      if (closed) {gpu.close(); throw Error('Graphics stopped')}
      onStatus(gpu.info)
      return gpu
    }).catch(err=>{
      if (!closed) onStatus(null)
      throw err
    })
  }
  const listener = device.listen(4280,async stream=>{
    if (active >= 2) return stream.close()
    ++active
    const timer = setTimeout(()=>stream.close(),20000)
    try {
      const size = await stream.readExactly(4)
      if(size.byteLength !== 4)return
      const n = new DataView(size.buffer,size.byteOffset,4).getUint32(0,true)
      if(n===0||n>limit)throw Error('Invalid request length')
      const body = await stream.readExactly(n)
      if(body.length !== n)return
      const spec = JSON.parse(decoder.decode(body))
      if (!permitted.has(spec?.op))throw Error('Expected info, add, matmul or mandelbrot')
      const gpu = await open()
      const result = await gpu.execute(spec)
      if(spec.op==='mandelbrot')onRender('WebGPU · Mandelbrot')
      await reply(stream,result)
    }catch(error){
      await reply(stream,{error:String(error.message).slice(0,220)}).catch(()=>{})
    }finally{
      --active
      clearTimeout(timer)
    }
  })
  // Keep the most recent refresh if the GPU queue is occupied. Initial
  // modesetting emits a blank framebuffer, which should not open the viewer.
  let first=true, rendering=false, latest
  async function drain(){
    if(rendering||closed)return
    rendering=true
    try{
      const gpu=await open()
      while(latest&&!closed){
        const frame=latest
        latest=null
        try{
          await gpu.execute({...frame,op:'frame'})
          if(!closed)onRender(frame.title || 'Linux framebuffer')
        }catch(err){
          if(err.message!=='WebGPU is busy')throw err
          latest??=frame
          await new Promise(resolve=>setTimeout(resolve,16))
        }
      }
    }catch(err){
      if(!closed)onStatus(null)
    }finally{ rendering=false }
  }
  const gl=listenGL(device,frame=>{
    if(!closed){latest={...frame,title:'OpenGL'};void drain()}
  },monitor)
  const display=displayDevice(frame=>{
    if(closed)return
    if(first){
      first=false
      const pixels=new Uint32Array(frame.rgba.buffer)
      if(!pixels.some(pixel=>pixel!==0xff000000))return
    }
    latest=frame
    void drain()
  })
  return {
    device,display,
    close() {
      if(closed)return
      closed=true
      gl.close()
      listener.close()
      pending?.then(gpu=>gpu.close()).catch(()=>{})
    }
  }
}
