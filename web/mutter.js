// Mutter's virtual monitor is an offscreen GL color texture, not an EGL
// window. Present its framebuffer on a flush without a guest readback.
export function virtualMonitor(gl,onFrame) {
  const textures=new WeakMap(),colors=new WeakMap()
  let pending,frames=0,draws=0
  const W=gl.drawingBufferWidth,H=gl.drawingBufferHeight
  function present(){
    if(!pending || !gl.isFramebuffer(pending))return
    const read=gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)
    const draw=gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)
    const clip=gl.isEnabled(gl.SCISSOR_TEST)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER,pending)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,null)
    gl.disable(gl.SCISSOR_TEST)
    const ok=gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE
    if(ok)gl.blitFramebuffer(0,0,W,H,0,H,W,0,gl.COLOR_BUFFER_BIT,gl.NEAREST)
    if(clip)gl.enable(gl.SCISSOR_TEST)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER,read)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,draw)
    pending=null
    if(ok)onFrame({frames:++frames,draws})
  }
  return (method,args)=>{
    if(method==='texImage2D'||method==='texStorage2D'){
      if(args[0]!==gl.TEXTURE_2D || (method==='texImage2D'&&args[1]!==0))return
      const texture=gl.getParameter(gl.TEXTURE_BINDING_2D)
      if(texture)textures.set(texture,args[3]===W && args[4]===H)
    }else if(method==='framebufferTexture2D' && args[1]===gl.COLOR_ATTACHMENT0){
      const fb=gl.getParameter(args[0]===gl.READ_FRAMEBUFFER?gl.READ_FRAMEBUFFER_BINDING:gl.DRAW_FRAMEBUFFER_BINDING)
      if(fb)colors.set(fb,args[3])
    }else if(['drawElements','drawArrays','drawRangeElements','drawArraysInstanced','drawElementsInstanced'].includes(method)){
      const fb=gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)
      if(fb && textures.get(colors.get(fb))){
        pending=fb
        draws++
      }
    }else if(method==='flush'||method==='finish')present()
  }
}
