import {Terminal} from '/xterm.mjs'
const el=id=>document.getElementById(id)
const term=new Terminal({cols:80,rows:25,cursorBlink:true,fontFamily:'Menlo,monospace',
  fontSize:Math.min(18,Math.max(9,Math.floor(innerWidth/54))),theme:{background:'#101821',cursor:'#ff945f'}})
term.open(el('console'))
let socket
function connect(){
  const url=new URL('/tty',location.href)
  url.protocol=location.protocol==='https:'?'wss:':'ws:'
  const peer=socket=new WebSocket(url)
  peer.binaryType='arraybuffer'
  el('status').textContent='Connecting'
  el('take').textContent='Disconnect'
  peer.onopen=()=>{el('status').textContent='Connected';term.reset();term.focus()}
  peer.onmessage=e=>term.write(new Uint8Array(e.data))
  peer.onclose=()=>{
    if(socket!==peer)return
    el('status').textContent='Disconnected'
    el('take').textContent='Reconnect'
    socket=null
  }
}
term.onData(s=>{
  if(socket?.readyState!==1||socket.bufferedAmount>65536)return
  for(let i=0;i<s.length;i+=2048)socket.send(s.slice(i,i+2048))
})
el('take').onclick=()=>socket?socket.close():connect()
addEventListener('pagehide',()=>socket?.close())
connect()
