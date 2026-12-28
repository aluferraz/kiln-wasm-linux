import {isAndroid} from '../android/host.js'
import {sourceLinks} from './chunks.js'
sourceLinks()
const direct=isAndroid() || (typeof TCPSocket==='function' && typeof UDPSocket==='function')
import {createKernel} from './kernel.js'
import {controls,frames,media} from './remote.js'

const get = id => document.getElementById(id)
const host = get('host'), model = get('model'), hint = get('hint')
const canvas = document.querySelector('canvas')
const keys = new Map()
const id = () => model.value+'@'+host.value
const message = text => { get('status').textContent = text }
let active
function update() {
  const busy = !!active
  host.disabled = model.disabled = busy
  get('discover').disabled = get('register').disabled = busy || !host.value
  get('play').disabled = get('forget').disabled = busy || !keys.has(id())
  get('stop').hidden = !busy
}
function select() {
  get('pair').open = !keys.has(id())
  document.querySelector('form').reset()
  message(keys.has(id()) ? 'Paired in this tab.' : 'Ready to check the console.')
  update()
}
function forget() {
  keys.get(id())?.fill(0)
  keys.delete(id())
  select()
}
host.oninput = model.onchange = select
get('forget').onclick = forget
get('full').onclick = () => get('screen').requestFullscreen().catch(e=>message(e.message))
get('stop').onclick = () => active?.abort(Error('Stopped'))
get('discover').onclick = () => run('discover')
get('play').onclick = () => run('play')
document.querySelector('form').onsubmit = e => {
  e.preventDefault()
  void run('register')
}

async function run(action) {
  if(active) return
  const abort = active = new AbortController()
  update()
  let vm, player, detach, secret, result, error
  const fail = e => abort.abort(e)
  const cancelled = new Promise((_,reject) => {
    abort.signal.addEventListener('abort',()=>reject(abort.signal.reason),{once:true})
  })
  const timer = setTimeout(()=>fail(Error('Guest operation timed out')),60000)
  try {
    if(action==='play') player = media(canvas,fail,()=>{ hint.hidden=true })
    if(action==='register') {
      secret = new TextEncoder().encode(get('account').value+'\n'+get('pin').value+'\n')
      document.querySelector('form').reset()
    }
    message('Starting Kiln Linux…')
    const boot = createKernel({network:direct?{consoleIP:host.value}:true,cpus:2,memoryMiB:384})
    boot.then(machine=>{ if(active!==abort) void machine.stop() },()=>{})
    vm = await Promise.race([boot,cancelled])
    message(action==='discover'?'Checking console…':action==='register'?'Pairing…':'Connecting…')
    if(action!=='discover') {
      const check=await Promise.race([vm.exec('/usr/bin/kiln-chiaki',['discover',host.value,model.value]),cancelled])
      if(check.exitCode!==0) throw Error('No matching console replied. Check its address and Remote Play settings.')
      if(check.stdout.includes('standby')) throw Error('Turn on the console before connecting.')
    }
    const proc = await Promise.race([vm.spawn('/usr/bin/kiln-chiaki',[action,host.value,model.value],{pty:false}),cancelled])
    void proc.stderr.cancel()
    const writer = proc.stdin.getWriter()
    async function input() {
      if(player) {
        await writer.write(keys.get(id()))
        if(!abort.signal.aborted) detach=controls(writer,fail)
      } else {
        if(secret) await writer.write(secret)
        await writer.close()
      }
    }
    const output = frames(proc.stdout,(type,data)=>{
      if(type==='K' && action==='register' && data.length===32) {
        keys.get(id())?.fill(0)
        keys.set(id(),data)
        get('pair').open=false
        result='Paired. Select Play to start.'
      } else if(type==='S') {
        result=new TextDecoder().decode(data)
        message(result)
        if(player) clearTimeout(timer)
      } else if(type==='E') error=new TextDecoder().decode(data)
      else if(type==='V' && player) player.video(data)
      else if(type==='A' && player) player.audio(data)
      else throw Error('Unexpected guest response')
    })
    const [end] = await Promise.race([Promise.all([proc.ended,input(),output]),cancelled])
    if(error || end.code!==0 || !result) throw Error(error || 'Guest client stopped unexpectedly ('+(end.signal || end.code)+')')
    message(result)
    hint.textContent=player?'Session ended':result
  } catch(e) {
    message(e.message)
    hint.textContent=e.message
  } finally {
    clearTimeout(timer)
    secret?.fill(0)
    detach?.()
    player?.close()
    hint.hidden=false
    canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height)
    await vm?.stop().catch(()=>{})
    active=undefined
    update()
  }
}

async function load() {
  if(direct){select();return}
  if(document.querySelector('meta[name="kiln-static"]'))throw Error('Direct console access requires the installed Kiln app.')
  const response = await fetch('/kiln/consoles',{cache:'no-store'})
  if(!response.ok) throw Error('Use the authenticated Kiln network relay to access your consoles.')
  const addresses = await response.json()
  for(const ip of addresses) get('known').append(new Option(ip,ip))
  host.value=addresses[0] || ''

  select()
}
load().catch(e=>message(e.message))
