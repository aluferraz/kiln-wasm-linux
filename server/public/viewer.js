const el=id=>document.getElementById(id)
const video=document.querySelector('video')
let pc,channel,control=false,timer,held=new Set()
function send(msg){if(channel?.readyState==='open')channel.send(JSON.stringify(msg))}
function input(op,a,b){if(control)send({type:'input',op,a,b})}
function clearKeys(){
  for(const k of held)input(3,k,0)
  for(let i=1;i<=3;i++)input(2,i,0)
  held.clear()
}
function disconnect(reason='Disconnected'){
  clearTimeout(timer)
  clearKeys()
  control=false
  const old=pc
  pc=channel=null
  old?.close()
  video.srcObject=null
  video.classList.remove('active')
  el('launch').hidden=true
  el('agent').hidden=true
  el('status').textContent=reason
  el('detail').textContent='Reconnect to resume a running workspace.'
  el('gate').hidden=false
  el('mode').textContent='Viewer'
  el('stats').textContent=''
  el('connect').disabled=false
  for(const id of ['take','stop','full','disconnect'])el(id).disabled=true
}
function update(m){
  if(m.notice){el('hint').textContent=m.notice;return}
  if(m.error){el('hint').textContent=m.error;return}
  el('status').textContent=m.state
  control=m.mode==='control'
  video.classList.toggle('active',control)
  el('mode').textContent=control?'In control':m.mode==='busy'?'Another viewer has control':'View only'
  el('stats').textContent=m.rss+' MiB RSS · '+m.viewers+' watching · '+m.frames+' frames'
  el('take').textContent=control?'Release control':'Take control'
  el('take').disabled=!m.input||m.mode==='busy'||m.agent
  el('stop').disabled=!control
  el('launch').hidden=!m.browser
  el('launch').disabled=!control||m.browser!=='Launch Chromium'
  el('launch').textContent=m.browser||''
  el('agent').hidden=!m.qwen
  for(const c of el('agent').elements)c.disabled=m.mode!=='watch'||m.agent
  el('hint').textContent=control?'Keyboard and pointer go to Linux. Release control to resume automation.':'WebRTC · View only'
  if(m.agent)el('hint').textContent='Qwen is working inside Linux…'
  if(control&&document.activeElement===el('take'))video.focus()
}
el('connect').onclick=async()=>{
  el('connect').disabled=true
  el('status').textContent='Connecting'
  el('detail').textContent='Negotiating a private connection…'
  const peer=pc=new RTCPeerConnection({iceServers:[],bundlePolicy:'max-bundle'})
  timer=setTimeout(()=>{if(pc===peer)disconnect('Connection timed out')},45000)
  peer.addTransceiver('video',{direction:'recvonly'})
  const dc=channel=peer.createDataChannel('seat')
  dc.onmessage=e=>{if(pc===peer)update(JSON.parse(e.data))}
  dc.onopen=()=>{if(pc===peer){el('detail').textContent='Waiting for the first Linux frame…';send({type:'refresh'})}}
  dc.onclose=()=>{if(pc===peer)disconnect('Session closed')}
  peer.onconnectionstatechange=()=>{
    if(pc===peer&&['failed','closed','disconnected'].includes(peer.connectionState))disconnect('Connection lost')
  }
  peer.ontrack=e=>{
    if(pc!==peer)return
    video.srcObject=new MediaStream([e.track])
    video.onplaying=()=>{
      if(pc!==peer)return
      clearTimeout(timer)
      el('gate').hidden=true
      el('full').disabled=el('disconnect').disabled=false
    }
  }
  try{
    const offer=await peer.createOffer()
    await peer.setLocalDescription(offer)
    const response=await fetch('/offer',{method:'POST',headers:{'Content-Type':'application/sdp'},body:offer.sdp})
    if(!response.ok)throw Error('Session unavailable ('+response.status+')')
    await peer.setRemoteDescription({type:'answer',sdp:await response.text()})
  }catch(e){if(pc===peer)disconnect(e.message)}
}
el('launch').onclick=()=>{el('launch').disabled=true;send({type:'launch'})}
el('inspect').onclick=()=>send({type:'inspect'})
el('agent').onsubmit=e=>{e.preventDefault();send({type:'type',text:el('text').value});el('text').value=''}
el('take').onclick=()=>{
  if(control)clearKeys()
  send({type:control?'release':'take'})
}
el('disconnect').onclick=()=>disconnect()
el('stop').onclick=()=>{if(control&&confirm('Stop this Linux machine for all its viewers?'))send({type:'stop'})}
el('full').onclick=()=>video.requestFullscreen()
window.addEventListener('pagehide',()=>disconnect())
video.onblur=clearKeys
const keys={Enter:0xff0d,Tab:0xff09,Backspace:0xff08,Escape:0xff1b,Delete:0xffff,ArrowLeft:0xff51,
  ArrowUp:0xff52,ArrowRight:0xff53,ArrowDown:0xff54,Home:0xff50,End:0xff57,Shift:0xffe1,Control:0xffe3,Alt:0xffe9}
for(const type of ['keydown','keyup'])video.addEventListener(type,e=>{
  if(!control||e.metaKey)return
  const key=keys[e.key]??(e.key.length===1?e.key.charCodeAt(0):0)
  if(!key)return
  e.preventDefault()
  const down=type==='keydown'
  const shift=down&&!e.shiftKey&&/^[A-Z~!@#$%^&*()_+{}|:"<>?]$/.test(e.key)
  if(shift)input(3,keys.Shift,1)
  input(3,key,+down)
  if(shift)input(3,keys.Shift,0)
  if(down)held.add(key);else held.delete(key)
})
function move(e){
  const r=video.getBoundingClientRect(),s=Math.min(r.width/1024,r.height/640)
  const x=Math.floor(512+(e.clientX-r.left-r.width/2)/s),y=Math.floor(320+(e.clientY-r.top-r.height/2)/s)
  if(x<0||x>=1024||y<0||y>=640)return false
  input(1,x,y)
  return true
}
video.onpointerdown=e=>{if(control&&move(e)){video.focus();video.setPointerCapture(e.pointerId);input(2,e.button+1,1)}}
video.onpointermove=e=>{if(control)move(e)}
video.onpointerup=e=>input(2,e.button+1,0)
video.onpointercancel=clearKeys
video.oncontextmenu=e=>e.preventDefault()
video.onwheel=e=>{if(control){e.preventDefault();const k=e.deltaY<0?4:5;input(2,k,1);input(2,k,0)}}
