// Forward events only from the focused, visible desktop canvas. The X server
// is local to the guest. No host keyboard or desktop capture is involved.
export function desktopInput(device,...canvases){
  let peer,detach
  const listener=device.listen(4290,async stream=>{
    if(peer)return
    peer=stream
    const unbind=canvases.map(canvas=>canvasInput(canvas,stream,true))
    detach=()=>unbind.forEach(fn=>fn())
    try{await stream.read()}finally{detach();peer=null}
  })
  return ()=>{detach?.();listener.close();peer?.close()}
}

// Both guest frontends accept X keysyms and the logical canvas dimensions.
export function canvasInput(canvas,stream,x11=false){
  const events=new AbortController()
  const listen=(event,fn)=>canvas.addEventListener(event,fn,{signal:events.signal})
  const queue=[]
  let writing=false
  async function send(op,a,b){
    if(op!==1)globalThis.__kilnTrace?.('input-enqueue',{op,queued:queue.length})
    if(op===1&&queue.at(-1)?.[0]===1)queue.pop()
    if(queue.length>512){stream.close();return}
    const packet=new Uint8Array(12)
    const view=new DataView(packet.buffer)
    view.setUint32(0,op,true)
    view.setUint32(4,a,true)
    view.setUint32(8,b,true)
    queue.push(packet)
    if(writing)return
    writing=true
    try{while(queue.length){
      const packet=queue.shift()
      const start=globalThis.__kilnTrace?performance.now():0
      await stream.write(packet)
      if(packet[0]!==1)globalThis.__kilnTrace?.('input-sent',{op:packet[0],durationMs:performance.now()-start})
    }}
    catch{stream.close()}finally{writing=false}
  }
  if(!x11&&globalThis.__kilnTrace)void send(5,0,0)
  if(!x11)listen('kiln-files',()=>send(4,0,0))
  const keys={Enter:0xff0d,Tab:0xff09,Backspace:0xff08,Escape:0xff1b,Delete:0xffff,
    ArrowLeft:0xff51,ArrowUp:0xff52,ArrowRight:0xff53,ArrowDown:0xff54,
    Home:0xff50,End:0xff57,Shift:0xffe1,Control:0xffe3,Alt:0xffe9}
  const held=new Map()
  listen('keydown',e=>{
    const key=keys[e.key]??(e.key.length===1?e.key.charCodeAt(0):0)
    if(!key||e.metaKey)return
    e.preventDefault()
    // Synthetic and mobile keyboards can emit the shifted character
    // without a separate Shift key event. XTest still needs the modifier.
    const shift=x11 && !e.shiftKey && /^[A-Z~!@#$%^&*()_+{}|:"<>?]$/.test(e.key)
    if(shift)send(3,keys.Shift,1)
    held.set(e.code,key)
    send(3,key,1)
    if(shift)send(3,keys.Shift,0)
  })
  listen('keyup',e=>{if(held.has(e.code)){send(3,held.get(e.code),0);held.delete(e.code)}})
  listen('blur',()=>{for(const k of held.values())send(3,k,0);held.clear()})
  function move(e){
    const r=canvas.getBoundingClientRect()
    const w=canvas.width,h=canvas.height
    const scale=Math.min(r.width/w,r.height/h)
    const x=w/2+(e.clientX-r.left-r.width/2)/scale
    const y=h/2+(e.clientY-r.top-r.height/2)/scale
    send(1,Math.max(0,Math.min(w-1,x|0)),Math.max(0,Math.min(h-1,y|0)))
  }
  listen('pointermove',move)
  listen('pointerdown',e=>{canvas.focus();canvas.setPointerCapture(e.pointerId);move(e);send(2,e.button+1,1)})
  listen('pointerup',e=>send(2,e.button+1,0))
  listen('pointercancel',()=>{for(let button=1;button<=3;button++)send(2,button,0)})
  listen('contextmenu',e=>e.preventDefault())
  listen('wheel',e=>{e.preventDefault();const n=e.deltaY<0?4:5;send(2,n,1);send(2,n,0)})
  return ()=>{events.abort();queue.length=0}
}
