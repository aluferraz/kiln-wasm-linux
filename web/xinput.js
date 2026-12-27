// Forward events only from the focused, visible desktop canvas. The X server
// is local to the guest. No host keyboard or desktop capture is involved.
export function desktopInput(device,canvas){
  let peer, queue=[],writing=false
  const events=new AbortController()
  const listen=(event,fn)=>canvas.addEventListener(event,fn,{signal:events.signal})
  const listener=device.listen(4290,async stream=>{
    if(peer)return
    peer=stream
    try{await stream.read()}finally{peer=null;queue=[]}
  })
  async function send(op,a,b){
    if(!peer)return
    if(op===1&&queue.at(-1)?.[0]===1)queue.pop()
    if(queue.length>512){peer.close();return}
    queue.push(Uint32Array.of(op,a,b))
    if(writing)return
    writing=true
    try{while(peer&&queue.length)await peer.write(new Uint8Array(queue.shift().buffer))}
    catch{peer?.close()}finally{writing=false}
  }
  const keys={Enter:0xff0d,Tab:0xff09,Backspace:0xff08,Escape:0xff1b,Delete:0xffff,
    ArrowLeft:0xff51,ArrowUp:0xff52,ArrowRight:0xff53,ArrowDown:0xff54,
    Home:0xff50,End:0xff57,Shift:0xffe1,Control:0xffe3,Alt:0xffe9}
  const held=new Map()
  listen('keydown',e=>{
    const key=keys[e.key]??(e.key.length===1?e.key.charCodeAt(0):0)
    if(!key||e.metaKey)return
    e.preventDefault()
    held.set(e.code,key)
    send(3,key,1)
  })
  listen('keyup',e=>{if(held.has(e.code)){send(3,held.get(e.code),0);held.delete(e.code)}})
  listen('blur',()=>{for(const k of held.values())send(3,k,0);held.clear()})
  function move(e){
    const r=canvas.getBoundingClientRect()
    const scale=Math.min(r.width/800,r.height/600)
    const x=400+(e.clientX-r.left-r.width/2)/scale
    const y=300+(e.clientY-r.top-r.height/2)/scale
    send(1,Math.max(0,Math.min(799,x|0)),Math.max(0,Math.min(599,y|0)))
  }
  listen('pointermove',move)
  listen('pointerdown',e=>{canvas.focus();canvas.setPointerCapture(e.pointerId);move(e);send(2,e.button+1,1)})
  listen('pointerup',e=>send(2,e.button+1,0))
  listen('contextmenu',e=>e.preventDefault())
  listen('wheel',e=>{e.preventDefault();const n=e.deltaY<0?4:5;send(2,n,1);send(2,n,0)})
  return ()=>{events.abort();listener.close();peer?.close()}
}
