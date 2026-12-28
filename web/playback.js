import {media,controls} from './remote.js'

// Sample the decoder surface directly. No CPU readback or guest RGBA copy.
export async function videoSurface(canvas, fail) {
  const adapter=await navigator.gpu?.requestAdapter({powerPreference:'high-performance'})
  if(!adapter || adapter.info.isFallbackAdapter) throw Error('A hardware WebGPU adapter is required')
  const device=await adapter.requestDevice()
  let closed=false
  device.lost.then(()=>{if(!closed)fail(Error('WebGPU device lost'))})
  device.onuncapturederror=e=>fail(e.error)
  const context=canvas.getContext('webgpu')
  const format=navigator.gpu.getPreferredCanvasFormat()
  context.configure({device,format,alphaMode:'opaque'})
  const module=device.createShaderModule({code:`
    @group(0) @binding(0) var image: texture_external;
    @group(0) @binding(1) var linearSampler: sampler;
    struct Vertex { @builtin(position) pos:vec4f, @location(0) uv:vec2f }
    @vertex fn vs(@builtin(vertex_index) i:u32) -> Vertex {
      let uv=vec2f(f32((i<<1u)&2u),f32(i&2u));
      return Vertex(vec4f(uv*vec2f(2,-2)+vec2f(-1,1),0,1),uv);
    }
    @fragment fn fs(v:Vertex) -> @location(0) vec4f {
      return textureSampleBaseClampToEdge(image,linearSampler,v.uv);
    }`})
  const pipeline=await device.createRenderPipelineAsync({layout:'auto',
    vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[{format}]}})
  const sampler=device.createSampler({minFilter:'linear',magFilter:'linear'})
  let queued=0, dropped=0, pending=null
  const surface={
    vendor:adapter.info.vendor,
    get dropped(){return dropped},
    present(frame,drawn){
      // A short burst can arrive as the hardware decoder starts. Keep the
      // freshest pending frame and avoid building an unbounded render queue.
      if(queued>=4){
        if(pending){pending.close();dropped++}
        pending=frame.clone()
        return
      }
      const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
        {binding:0,resource:device.importExternalTexture({source:frame})},
        {binding:1,resource:sampler}
      ]})
      const encoder=device.createCommandEncoder()
      const pass=encoder.beginRenderPass({colorAttachments:[{
        view:context.getCurrentTexture().createView(),loadOp:'clear',storeOp:'store'
      }]})
      pass.setPipeline(pipeline)
      pass.setBindGroup(0,group)
      pass.draw(3)
      pass.end()
      device.queue.submit([encoder.finish()])
      queued++
      drawn()
      device.queue.onSubmittedWorkDone().then(()=>{
        queued--
        if(!closed && pending){
          const next=pending
          pending=null
          try { this.present(next,drawn) } finally { next.close() }
        }
      }).catch(fail)
    },
    close(){closed=true;pending?.close();context.unconfigure();device.destroy()}
  }
  // Compile external-texture conversion and allocate the swapchain before
  // telling the session to send video. This frame is never shown to the user.
  const black=new VideoFrame(Uint8Array.of(16,16,16,16,128,128),
    {format:'NV12',codedWidth:2,codedHeight:2,timestamp:0})
  try {
    surface.present(black,()=>{})
    await device.queue.onSubmittedWorkDone()
  } finally { black.close() }
  return surface
}

export function listenPlayback(device,canvas,notify){
  let active
  const listener=device.listen(4295,async stream=>{
    if(active)return stream.close()
    active=stream
    let sink,gpu,detach,failed=false,frames=0,start
    const fail=e=>{
      if(failed || active!==stream)return
      failed=true
      notify(e.message,false)
      stream.close()
    }
    try{
      if(navigator.gpu)gpu=await videoSurface(canvas,fail)
      const renderer=gpu?'WebGPU · '+gpu.vendor:'WebCodecs · Canvas'
      if(active!==stream)return
      sink=media(canvas,fail,()=>{
        if(!frames++){
          start=performance.now()
          notify(renderer,true)
          canvas.focus()
          detach=controls(stream,fail,canvas)
        }
        if(frames%60===0){
          const fps=Math.round((frames-1)*1000/(performance.now()-start))
          notify(renderer+' · '+fps+' fps'+(gpu?' · '+gpu.dropped+' dropped':''),true)
        }
      },gpu,60)
      await stream.write(Uint8Array.of(1))
      for(;;){
        const h=await stream.readExactly(5)
        if(!h.length)break
        if(h.length!==5)throw Error('Truncated media header')
        const n=new DataView(h.buffer,h.byteOffset).getUint32(1,true)
        if(!n || n>4194304 || ![65,86].includes(h[0]))throw Error('Invalid media record')
        const data=await stream.readExactly(n)
        if(data.length!==n)throw Error('Truncated media packet')
        if(h[0]===86)sink.video(data)
        else sink.audio(data)
      }
    }catch(e){ fail(e) }
    finally{
      detach?.()
      sink?.close()
      gpu?.close()
      stream.close()
      if(active===stream){
        active=null
        if(!failed)notify('Debian · X11',false)
      }
    }
  })
  return ()=>{listener.close();active?.close();active=null}
}
