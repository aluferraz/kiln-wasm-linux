// One persistent BGRX texture per X window. Each instance draws a rectangle
// of its bounding shape. The viewport clips windows crossing the screen edge.
const maxWindows=256, maxRects=65536
const gpuShader=(width,height)=>`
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

const software=/swiftshader|llvmpipe|softpipe|software|lavapipe|\bwarp\b|swrast|microsoft basic render/i

async function createWebGPU(canvas,fail,active,width,height){
  const adapter=await navigator.gpu?.requestAdapter({powerPreference:'high-performance'})
  const info=adapter?.info||await adapter?.requestAdapterInfo?.()
  if(!adapter||!info||info.isFallbackAdapter||adapter.isFallbackAdapter||
    software.test([info.vendor,info.architecture,info.description].join(' ')))
    throw Error('X11 compositor requires hardware WebGPU')
  if(!active())return
  const gpu=await adapter.requestDevice()
  let context
  function dispose(){
    context?.unconfigure()
    gpu.destroy()
  }
  try{
    if(!active())return dispose()
    const format=navigator.gpu.getPreferredCanvasFormat()
    const module=gpu.createShaderModule({code:gpuShader(width,height)})
    const pipeline=await gpu.createRenderPipelineAsync({
      layout:'auto',primitive:{topology:'triangle-strip'},
      vertex:{module,entryPoint:'vs',buffers:[{arrayStride:24,stepMode:'instance',attributes:[
        {shaderLocation:0,offset:0,format:'float32x4'},
        {shaderLocation:1,offset:16,format:'float32x2'}
      ]}]},
      fragment:{module,entryPoint:'fs',targets:[{format}]}
    })
    if(!active())return dispose()
    const buffer=gpu.createBuffer({size:maxRects*24,usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST})
    const layout=pipeline.getBindGroupLayout(0)
    canvas.width=width
    canvas.height=height
    context=canvas.getContext('webgpu')
    if(!context)throw Error('WebGPU canvas unavailable')
    context.configure({device:gpu,format,alphaMode:'opaque'})
    gpu.lost.then(info=>fail(Error('WebGPU device lost: '+info.message)))
    gpu.onuncapturederror=e=>fail(Error(e.error.message))
    return {
      info:{vendor:info.vendor,architecture:info.architecture},
      allocate(w,h){
        const texture=gpu.createTexture({size:[w,h],format:'bgra8unorm',
          usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST})
        const binding=gpu.createBindGroup({layout,entries:[{binding:0,resource:texture.createView()}]})
        return {texture,binding}
      },
      release({texture}){texture.destroy()},
      upload({texture},x,y,w,h,data){
        gpu.queue.writeTexture({texture,origin:[x,y]},data,{bytesPerRow:w*4},[w,h])
      },
      async draw(instances,count,draws,report){
        if(count)gpu.queue.writeBuffer(buffer,0,instances,0,count*6)
        const encoder=gpu.createCommandEncoder()
        const pass=encoder.beginRenderPass({colorAttachments:[{
          view:context.getCurrentTexture().createView(),loadOp:'clear',storeOp:'store'
        }]})
        pass.setPipeline(pipeline)
        pass.setVertexBuffer(0,buffer)
        for(const {group,start,length} of draws){
          pass.setBindGroup(0,group.binding)
          pass.draw(4,length,0,start)
        }
        pass.end()
        gpu.queue.submit([encoder.finish()])
        // Report while the canvas texture is current, then pace the guest.
        report()
        await gpu.queue.onSubmittedWorkDone()
      },
      dispose
    }
  }catch(err){dispose();throw err}
}

// XDamage updates are little-endian BGRX. Upload the bytes unchanged, then
// swizzle them in the fragment shader. Each XShape rectangle is one instance.
const vertex=(width,height)=>`#version 300 es
  layout(location=0) in vec4 rect;
  layout(location=1) in vec2 origin;
  out highp vec2 pixel;
  void main(){
    vec2 corner=vec2(gl_VertexID & 1,gl_VertexID >> 1);
    pixel=rect.xy+corner*rect.zw;
    vec2 clip=(origin+pixel)*vec2(2.0/${width}.0,-2.0/${height}.0)+vec2(-1,1);
    gl_Position=vec4(clip,0,1);
  }`
const fragment=`#version 300 es
  precision highp float;
  uniform highp sampler2D image;
  in highp vec2 pixel;
  out vec4 color;
  void main(){color=vec4(texelFetch(image,ivec2(pixel),0).bgr,1.0);}`

function createWebGL(canvas,fail,active,width,height){
  canvas.width=width
  canvas.height=height
  const gl=canvas.getContext('webgl2',{alpha:false,depth:false,antialias:false,
    powerPreference:'high-performance',failIfMajorPerformanceCaveat:true,preserveDrawingBuffer:true})
  if(!gl)throw Error('X11 compositor requires hardware WebGPU or WebGL 2')
  const ext=gl.getExtension('WEBGL_debug_renderer_info')
  const vendor=gl.getParameter(ext?.UNMASKED_VENDOR_WEBGL??gl.VENDOR)
  const architecture=gl.getParameter(ext?.UNMASKED_RENDERER_WEBGL??gl.RENDERER)
  if(!architecture||software.test(vendor+' '+architecture))
    throw Error('X11 compositor requires hardware WebGL 2')
  const maxTexture=gl.getParameter(gl.MAX_TEXTURE_SIZE)
  const lost=()=>fail(Error('WebGL 2 context lost'))
  let program,vao,buffer
  function dispose(){
    canvas.removeEventListener('webglcontextlost',lost)
    gl.bindTexture(gl.TEXTURE_2D,null)
    gl.bindVertexArray(null)
    gl.bindBuffer(gl.ARRAY_BUFFER,null)
    gl.useProgram(null)
    if(vao)gl.deleteVertexArray(vao)
    if(buffer)gl.deleteBuffer(buffer)
    if(program)gl.deleteProgram(program)
  }
  function check(){
    const code=gl.getError()
    if(code!==gl.NO_ERROR||gl.isContextLost())throw Error('X11 WebGL 2 compositor error '+code)
  }
  try{
    canvas.addEventListener('webglcontextlost',lost)
    program=gl.createProgram()
    vao=gl.createVertexArray()
    buffer=gl.createBuffer()
    if(!program||!vao||!buffer)throw Error('X11 WebGL 2 setup failed')
    for(const [type,source] of [[gl.VERTEX_SHADER,vertex(width,height)],[gl.FRAGMENT_SHADER,fragment]]){
      const shader=gl.createShader(type)
      if(!shader)throw Error('X11 WebGL 2 shader unavailable')
      try{
        gl.shaderSource(shader,source)
        gl.compileShader(shader)
        if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))
          throw Error('X11 WebGL 2 shader: '+gl.getShaderInfoLog(shader))
        gl.attachShader(program,shader)
      }finally{gl.deleteShader(shader)}
    }
    gl.linkProgram(program)
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))
      throw Error('X11 WebGL 2 program: '+gl.getProgramInfoLog(program))
    gl.useProgram(program)
    gl.viewport(0,0,width,height)
    gl.clearColor(0,0,0,1)
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer)
    gl.bufferData(gl.ARRAY_BUFFER,maxRects*24,gl.STREAM_DRAW)
    for(let i=0;i<2;i++){
      gl.enableVertexAttribArray(i)
      gl.vertexAttribDivisor(i,1)
    }
    check()
    return {
      info:{api:'WebGL2',vendor,architecture},
      allocate(w,h){
        if(w>maxTexture||h>maxTexture)throw Error('X11 texture exceeds WebGL 2 device limit')
        const texture=gl.createTexture()
        if(!texture)throw Error('X11 WebGL 2 texture unavailable')
        try{
          gl.bindTexture(gl.TEXTURE_2D,texture)
          gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,w,h)
          gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST)
          gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST)
          check()
          return texture
        }catch(err){gl.deleteTexture(texture);throw err}
      },
      release(texture){gl.deleteTexture(texture)},
      upload(texture,x,y,w,h,data){
        gl.bindTexture(gl.TEXTURE_2D,texture)
        gl.texSubImage2D(gl.TEXTURE_2D,0,x,y,w,h,gl.RGBA,gl.UNSIGNED_BYTE,data)
      },
      async draw(instances,count,draws,report){
        gl.clear(gl.COLOR_BUFFER_BIT)
        if(count)gl.bufferSubData(gl.ARRAY_BUFFER,0,instances,0,count*6)
        for(const {group,start,length} of draws){
          gl.bindTexture(gl.TEXTURE_2D,group)
          gl.vertexAttribPointer(0,4,gl.FLOAT,false,24,24*start)
          gl.vertexAttribPointer(1,2,gl.FLOAT,false,24,24*start+16)
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,length)
        }
        check()
        const fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0)
        if(!fence)throw Error('X11 WebGL 2 fence unavailable')
        try{
          gl.flush()
          report()
          // A sync object cannot signal until control returns to the browser.
          // Avoid gl.finish(), which would stall the UI on each present.
          const deadline=performance.now()+5000
          while(active()){
            await new Promise(resolve=>setTimeout(resolve,1))
            const result=gl.clientWaitSync(fence,0,0)
            if(result===gl.CONDITION_SATISFIED||result===gl.ALREADY_SIGNALED)break
            if(result!==gl.TIMEOUT_EXPIRED||performance.now()>=deadline)
              throw Error('X11 WebGL 2 GPU wait failed')
          }
        }finally{gl.deleteSync(fence)}
      },
      dispose
    }
  }catch(err){dispose();throw err}
}

export function windowGPU(device,canvas,onFrame,onError,{webgl=false,width=1024,height=640}={}){
  if(![width,height].every(n=>Number.isInteger(n)&&n>=1&&n<=4096))
    throw RangeError('Invalid X11 viewport size')
  let peer,closed=false
  const listener=device.listen(4292,async stream=>{
    if(closed||peer)return stream.close()
    peer=stream
    let renderer,failed=false
    const windows=new Map()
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
      const active=()=>!closed&&!failed&&peer===stream
      try{
        renderer=await createWebGPU(canvas,fail,active,width,height)
      }catch(err){
        if(!webgl||!active())throw err
        renderer=createWebGL(canvas,fail,active,width,height)
      }
      if(!active())return
      const instances=new Float32Array(maxRects*6)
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
        await renderer.draw(instances,count,draws,()=>{
          onFrame(width,height,{...renderer.info,windows:draws.length,frames:++frames,uploadedBytes})
        })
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
          renderer.upload(layer.group,x,y,w,h,data)
          uploadedBytes+=data.length
        }else if(op===2){
          pixels+=w*h-(layer?layer.w*layer.h:0)
          if(!w||!h||w>4096||h>4096||pixels>64*1024*1024||(!layer&&windows.size>=maxWindows))
            throw Error('Invalid X11 texture allocation')
          if(layer){renderer.release(layer.group);windows.delete(id)}
          windows.set(id,{w,h,group:renderer.allocate(w,h),shape:[[0,0,w,h]]})
        }else if(op===3){
          if(layer){
            pixels-=layer.w*layer.h
            renderer.release(layer.group)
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
      for(const layer of windows.values())renderer.release(layer.group)
      renderer?.dispose()
    }
  })
  return ()=>{
    if(closed)return
    closed=true
    peer?.close()
    listener.close()
  }
}
