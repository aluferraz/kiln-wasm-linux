import {canvasInput} from './xinput.js'

const width=1280, height=800
const maxBytes=8*1024*1024
const decoder=new TextDecoder('utf-8',{fatal:true})
const pngPrefix='data:image/png;base64,'

// Decode embedded Qt pixmaps without navigating to guest-provided URLs.
// Bound the decoded area as well as the compressed message size.
async function decodeImages(commands,images){
  let pixels=0
  for(const {op,src} of commands){
    if(op!=='image'||images.has(src))continue
    if(!src.startsWith(pngPrefix))throw Error('Expected embedded Qt PNG')
    const bytes=Uint8Array.from(atob(src.slice(pngPrefix.length)),c=>c.charCodeAt(0))
    const header=new DataView(bytes.buffer)
    if(bytes.length<24||header.getUint32(0)!==0x89504e47||header.getUint32(12)!==0x49484452)
      throw Error('Invalid Qt PNG header')
    const w=header.getUint32(16),h=header.getUint32(20)
    pixels+=w*h
    if(!w||!h||w>4096||h>4096||pixels>8*1024*1024||images.size>=256)
      throw Error('Qt pixmap limit exceeded')
    images.set(src,await createImageBitmap(new Blob([bytes],{type:'image/png'})))
  }
}

function paint(ctx,cmd,images){
  const {op,x,y,w,h,fill,stroke}=cmd
  ctx.save()
  try{
    // Qt reports accumulated clips in device coordinates.
    for(const clip of cmd.clips)ctx.clip(new Path2D(clip),cmd.clipRule||"nonzero")
    ctx.setTransform(...cmd.m)
    ctx.globalAlpha=cmd.alpha
    if(fill)ctx.fillStyle=fill
    if(stroke){
      ctx.strokeStyle=stroke
      ctx.lineWidth=cmd.width||1
    }
    if(op==='rect'){
      if(fill)ctx.fillRect(x,y,w,h)
      if(stroke)ctx.strokeRect(x,y,w,h)
    }else if(op==='path'){
      const path=new Path2D(cmd.d)
      if(fill)ctx.fill(path,cmd.rule)
      if(stroke)ctx.stroke(path)
    }else if(op==='text'){
      ctx.font=cmd.font
      ctx.fillText(cmd.text,x,y)
    }else if(op==='image'){
      ctx.drawImage(images.get(cmd.src),cmd.sx,cmd.sy,cmd.sw,cmd.sh,x,y,w,h)
    }else throw Error('Unknown Qt paint operation')
  }finally{ctx.restore()}
}

export function listenMenu(device,canvas,onFrame,onError,onClose){
  let peer,detach,closed=false
  const listener=device.listen(4296,async stream=>{
    if(closed||peer)return stream.close()
    peer=stream
    try{
      canvas.width=width
      canvas.height=height
      const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:false})
      if(!ctx)throw Error('Canvas 2D unavailable for Qt menu')
      detach=canvasInput(canvas,stream)
      while(!closed){
        const header=await stream.readExactly(4)
        if(closed||!header.length)return
        if(header.length!==4)throw Error('Truncated Qt header')
        const bytes=new DataView(header.buffer,header.byteOffset,4).getUint32(0,true)
        if(!bytes||bytes>maxBytes)throw Error('Invalid Qt frame length')
        const body=await stream.readExactly(bytes)
        if(closed)return
        if(body.length!==bytes)throw Error('Truncated Qt frame')
        const commands=JSON.parse(decoder.decode(body))
        if(!Array.isArray(commands)||commands.length>32768)throw Error('Invalid Qt command list')
        const images=new Map()
        try{
          // Resolve every bitmap first so a frame paints in a single task.
          await decodeImages(commands,images)
          if(closed)return
          // Qt emits damage regions. Preserve pixels outside each update.
          for(const command of commands)paint(ctx,command,images)
          onFrame?.({width,height,commands:commands.length,bytes})
        }finally{for(const image of images.values())image.close()}
      }
    }catch(error){
      if(!closed)onError?.(error)
    }finally{
      detach?.()
      peer=null
      if(!closed)onClose?.()
      stream.close()
    }
  })
  return ()=>{
    if(closed)return
    closed=true
    detach?.()
    peer?.close()
    listener.close()
  }
}
