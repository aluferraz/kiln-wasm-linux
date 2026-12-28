// One persistent BGRX texture per X window. Each instance draws a rectangle
// of its bounding shape. The viewport clips windows crossing the screen edge.
const width=1024, height=640, maxWindows=256, maxRects=65536
const code=`
  @group(0) @binding(0) var image: texture_2d<f32>;
  struct Vertex { @builtin(position) position: vec4f, @location(0) pixel: vec2f }
  @vertex fn vs(@builtin(vertex_index) i:u32, @location(0) rect:vec4f,
                @location(1) origin:vec2f) -> Vertex {
    let corner=vec2f(f32(i&1u),f32(i>>1u));
    let pixel=rect.xy+corner*rect.zw;
    let clip=(origin+pixel)*vec2f(2.0/${width},-2.0/${height})+vec2f(-1,1);
    return Vertex(vec4f(clip,0,1),pixel);
  }
  @fragment fn fs(v:Vertex) -> @location(0) vec4f {
    return vec4f(textureLoad(image,vec2i(v.pixel),0).rgb,1);
  }`

export function windowGPU(device,canvas,onFrame,onError){
  let peer,closed=false
  const listener=device.listen(4292,async stream=>{
    if(closed||peer)return stream.close()
    peer=stream
    let gpu,context,failed=false
    const fail=err=>{
      if(!closed&&!failed&&peer===stream){
        failed=true
        stream.close()
        onError(err)
      }
    }
    async function read(n){
      const bytes=await stream.readExactly(n)
      if(closed||failed||bytes.length!==n)throw Error('X11 compositor disconnected')
      return bytes
    }
    async function words(n){
      const bytes=await read(n*4)
      const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length)
      return Array.from({length:n},(_,i)=>view.getUint32(i*4,true))
    }
    try{
      const adapter=await navigator.gpu?.requestAdapter({powerPreference:'high-performance'})
      if(!adapter||adapter.info.isFallbackAdapter||adapter.isFallbackAdapter||
        /swiftshader|llvmpipe|software|warp/i.test(adapter.info.description))
        throw Error('X11 compositor requires hardware WebGPU')
      const {vendor,architecture}=adapter.info
      if(closed)return
      gpu=await adapter.requestDevice()
      if(closed)return
      gpu.lost.then(info=>fail(Error('WebGPU device lost: '+info.message)))
      gpu.onuncapturederror=e=>fail(Error(e.error.message))
      const format=navigator.gpu.getPreferredCanvasFormat()
      const module=gpu.createShaderModule({code})
      const pipeline=await gpu.createRenderPipelineAsync({
        layout:'auto',primitive:{topology:'triangle-strip'},
        vertex:{module,entryPoint:'vs',buffers:[{arrayStride:24,stepMode:'instance',attributes:[
          {shaderLocation:0,offset:0,format:'float32x4'},
          {shaderLocation:1,offset:16,format:'float32x2'}
        ]}]},
        fragment:{module,entryPoint:'fs',targets:[{format}]}
      })
      if(closed||failed)return
      canvas.width=width
      canvas.height=height
      context=canvas.getContext('webgpu')
      if(!context)throw Error('WebGPU canvas unavailable')
      context.configure({device:gpu,format,alphaMode:'opaque'})
      const instances=new Float32Array(maxRects*6)
      const buffer=gpu.createBuffer({size:instances.byteLength,usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST})
      const layout=pipeline.getBindGroupLayout(0)
      const windows=new Map()
      let pixels=0,frames=0,uploadedBytes=0

      async function present(stack){
        const draws=[]
        let count=0
        for(let i=0;i<stack.length;i+=3){
          const layer=windows.get(stack[i])
          if(!layer)throw Error('Unknown X11 window in stack')
          const x=stack[i+1]|0,y=stack[i+2]|0
          if(x>=width||y>=height||x+layer.w<=0||y+layer.h<=0)continue
          const start=count
          for(const rect of layer.shape){
            if(count>=maxRects)throw Error('Too many X11 shape rectangles')
            instances.set(rect,count*6)
            instances[count*6+4]=x
            instances[count*6+5]=y
            count++
          }
          if(count>start)draws.push({group:layer.group,start,length:count-start})
        }
        if(count)gpu.queue.writeBuffer(buffer,0,instances,0,count*6)
        const encoder=gpu.createCommandEncoder()
        const pass=encoder.beginRenderPass({colorAttachments:[{
          view:context.getCurrentTexture().createView(),loadOp:'clear',storeOp:'store'
        }]})
        pass.setPipeline(pipeline)
        pass.setVertexBuffer(0,buffer)
        for(const {group,start,length} of draws){
          pass.setBindGroup(0,group)
          pass.draw(4,length,0,start)
        }
        pass.end()
        gpu.queue.submit([encoder.finish()])
        // Report while the canvas texture is current, then pace the guest.
        onFrame(width,height,{vendor,architecture,windows:draws.length,frames:++frames,uploadedBytes})
        await gpu.queue.onSubmittedWorkDone()
      }

      // Let the guest choose its alternate viewer if hardware setup fails.
      await stream.write(Uint8Array.of(1))
      while(!closed&&!failed){
        const [op,id,left,top,w,h]=await words(6)
        const x=left|0,y=top|0
        const layer=windows.get(id)
        if(op===1){
          if(!layer||!w||!h||x<0||y<0||x+w>layer.w||y+h>layer.h)throw Error('Invalid X11 damage region')
          const data=await read(w*h*4)
          gpu.queue.writeTexture({texture:layer.texture,origin:[x,y]},data,{bytesPerRow:w*4},[w,h])
          uploadedBytes+=data.length
        }else if(op===2){
          pixels+=w*h-(layer?layer.w*layer.h:0)
          if(!w||!h||w>4096||h>4096||pixels>64*1024*1024||(!layer&&windows.size>=maxWindows))
            throw Error('Invalid X11 texture allocation')
          layer?.texture.destroy()
          const texture=gpu.createTexture({size:[w,h],format:'bgra8unorm',
            usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST})
          const group=gpu.createBindGroup({layout,entries:[{binding:0,resource:texture.createView()}]})
          windows.set(id,{w,h,texture,group,shape:[[0,0,w,h]]})
        }else if(op===3){
          if(layer){
            pixels-=layer.w*layer.h
            layer.texture.destroy()
            windows.delete(id)
          }
        }else if(op===4){
          if(w>maxWindows)throw Error('Invalid X11 stack size')
          await present(await words(w*3))
        }else if(op===5){
          // XShape rectangles may extend past the drawable (e.g. borders).
          if(!layer)throw Error('Unknown X11 shape window')
          if(w===0xffffffff){layer.shape=[[0,0,layer.w,layer.h]];continue}
          if(w>4096)throw Error('Invalid X11 shape size')
          const rects=await words(w*4)
          layer.shape=[]
          for(let i=0;i<rects.length;i+=4){
            const sx=rects[i]|0,sy=rects[i+1]|0
            const l=Math.max(0,sx),t=Math.max(0,sy)
            const r=Math.min(layer.w,sx+rects[i+2]),b=Math.min(layer.h,sy+rects[i+3])
            if(r>l&&b>t)layer.shape.push([l,t,r-l,b-t])
          }
        }else throw Error('Unknown X11 compositor command')
      }
    }catch(err){fail(err)}
    finally{
      peer=null
      stream.close()
      context?.unconfigure()
      gpu?.destroy()
    }
  })
  return ()=>{
    if(closed)return
    closed=true
    peer?.close()
    listener.close()
  }
}
