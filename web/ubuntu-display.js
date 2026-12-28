// XDamage in the guest coalesces changes while an earlier frame is in transit.
// Copy just that rectangle. Input uses the common XTest device on port 4290.
export function ubuntuDisplay(device,canvas,onFrame,onError){
  let peer,closed=false
  const listener=device.listen(4291,async stream=>{
    if(closed||peer)return stream.close()
    peer=stream
    async function words(count){
      const raw=await stream.readExactly(count*4)
      if(raw.length!==count*4)throw Error('Ubuntu display disconnected')
      const view=new DataView(raw.buffer,raw.byteOffset,raw.byteLength)
      return Array.from({length:count},(_,i)=>view.getUint32(i*4,true))
    }
    try{
      const [width,height]=await words(2)
      if(!width||!height||width>1920||height>1080)throw Error('Invalid X11 display size')
      canvas.width=width
      canvas.height=height
      const context=canvas.getContext('2d',{alpha:false})
      if(!context)throw Error('Canvas is unavailable')
      let visible=false
      while(!closed){
        const [x,y,w,h]=await words(4)
        if(!w||!h||x+w>width||y+h>height)throw Error('Invalid X11 damage region')
        const bytes=await stream.readExactly(4*w*h)
        if(bytes.length!==4*w*h)throw Error('Incomplete X11 rectangle')
        if(closed)return
        const rgba=new Uint8ClampedArray(bytes.length)
        for(let i=0;i<bytes.length;i+=4){
          rgba[i]=bytes[i+2]
          rgba[i+1]=bytes[i+1]
          rgba[i+2]=bytes[i]
          rgba[i+3]=255
          visible ||= !!(bytes[i]|bytes[i+1]|bytes[i+2])
        }
        context.putImageData(new ImageData(rgba,w,h),x,y)
        if(visible)onFrame(w,h)
      }
    }catch(e){if(!closed)onError(e)}
    finally{peer=null;stream.close()}
  })
  return ()=>{closed=true;peer?.close();listener.close()}
}
