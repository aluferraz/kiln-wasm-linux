import {isKilnOS} from './distro.js'
import {kilnKeyboard} from './kiln-keyboard.js'
import {launchTouchApp,touchApps,touchApp,touchMonitor,touchProgress} from './touch.js'
import {gdmProgress} from './gdm-progress.js'
import {windowGPU} from './window-gpu.js'
import {ubuntuDisplay} from './ubuntu-display.js'
import {cpuCount,initialNetwork} from './defaults.js'
import {sourceLinks} from './chunks.js'
import {isAndroid} from '../android/host.js'
import {consolePolicy} from '../network/policy.mjs'
import {listenMenu} from './qt-menu.js'
import {listenPlayback} from './playback.js'
import {listenBLE} from './ble.js'
import {usbBridge} from './usb.js'
import {terminalTabs} from './tabs.js'
import {browserIO} from './io.js'
import {cameraDevice} from './camera.js'
import {canvasInput,desktopInput} from './xinput.js'
import {gpuChannel} from './accelerator.js'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { createKernel, exportDisk, importDisk, resetDisk, diskSizeFor } from './kernel.js'

const el = selector => document.querySelector(selector)
const terminal = new Terminal({
  cursorBlink: true,
  convertEol: true,
  fontFamily: 'Menlo, Consolas, monospace',
  fontSize: matchMedia('(max-width: 640px)').matches ? 12 : 15,
  lineHeight: 1.35,
  theme: { background: '#191b1e', foreground: '#edece8', cursor: '#ff855d', green: '#91dfb2', cyan: '#92dce6' },
})
const fit = new FitAddon()
terminal.loadAddon(fit)
terminal.open(el('#terminal'))
let machine
let graphics
const preview=el('#preview')
el('#expand').onclick=async()=>{
  if(document.fullscreenElement)await document.exitFullscreen()
  else if(preview.requestFullscreen)await preview.requestFullscreen()
  else preview.classList.toggle('expanded')
  ;(playing && !el('#streamOutput').hidden?el('#streamOutput'):desktopCanvas()).focus()
}
const launch=el('#qtLaunch'),detail=el('#qtDetail'),showQt=el('#showQt')
let launchTimer
function endLaunch(){
  clearTimeout(launchTimer)
  launch.hidden=true
}
function watchGnome(vm){
  const waiting=()=>machine===vm&&!menuReady&&!launch.hidden
  async function check(){
    if(!waiting())return
    try{
      const {stdout}=await vm.exec('/run/busybox',['tail','-c','4096','/run/desktop.log'],{signal:AbortSignal.timeout(10000)})
      if(!waiting())return
      if(/Failed to start state machine|Failed to start GNOME|a64: fault/.test(stdout)){
        status('GNOME error')
        launch.querySelector('strong').textContent='GNOME reported a startup failure'
        detail.textContent='Open Apps → GNOME log for details. The Linux console remains available.'
        return
      }
      detail.textContent=stdout.includes('GNOME Shell started at')?
        'GNOME Shell started. Waiting for Mutter to present the desktop.':
        stdout.includes('Using Wayland display')?
        'Wayland is listening. Waiting for the first GNOME Shell frame.':
        'Linux is ready. Starting the Ubuntu session bus and Mutter.'
    }catch{
      if(!waiting())return
      detail.textContent='Waiting for a response from Linux. GNOME has not displayed a frame.'
    }
    if(waiting())launchTimer=setTimeout(check,20000)
  }
  launchTimer=setTimeout(check,15000)
}
function watchLaunch(vm){
  const waiting=()=>vm===machine && !menuReady && !launch.hidden
  if(menuReady)return
  launch.hidden=false
  detail.textContent='Linux is ready. The menu opens automatically. First launch took about a minute on the test Mac and can take longer on phones.'
  let seen=false
  async function check(){
    if(!waiting())return
    try{
      const r=await vm.exec('/run/busybox',['ps'],{signal:AbortSignal.timeout(12000)})
      if(!waiting())return
      const app=r.stdout.split('\n').find(line=>line.includes('/opt/chiaki-webgpu'))
      if(app){
        seen=true
        detail.textContent='Linux is ready. Chiaki-ng is running and preparing the menu. Keep this tab open.'
      }else if(seen || performance.now()-started>90000){
        status('Check Qt')
        launch.querySelector('strong').textContent='Chiaki-ng was not detected'
        detail.textContent='Open Apps → Chiaki log to inspect startup. Use Restart to try again.'
        return
      }
    }catch{
      if(!waiting())return
      detail.textContent='Still waiting for the Qt window. Linux has not responded to the latest status check.'
    }
    if(waiting())launchTimer=setTimeout(check,20000)
  }
  launchTimer=setTimeout(check,15000)
}
el('#hidePreview').onclick=()=>{preview.hidden=true; showQt.hidden=!menuReady; tabs.focus()}
showQt.onclick=()=>{
  preview.hidden=false
  showQt.hidden=true
  ;(playing && !el('#streamOutput').hidden?el('#streamOutput'):desktopCanvas()).focus()
}
function graphicsStatus(info){
  const status=el('#gpuStatus')
  status.textContent=info ? ['WebGPU',info.vendor,info.architecture,info.isFallbackAdapter?'Software':''].filter(Boolean).join(' · ') : 'WebGPU unavailable'
  status.title=info?.description||''
}
function showGraphics(title){
  if(playing || menuReady)return
  el('#scene').textContent=['desktop','chiaki'].includes(profile)&&title==='Linux framebuffer'?'Debian · X11':title
  preview.hidden=false
}
let busy = false
let started
const params=new URL(location.href).searchParams
if(el('#profile option[value="ubuntu-gui"]'))el('#profile').add(new Option('Ubuntu 26.10 · GNOME (experimental)','ubuntu-iso'))
let isoFile
function chooseISO(){
  return new Promise(resolve=>{
    const dialog=el('#isoSetup'),field=el('#isoFile')
    field.value=''
    const finish=file=>{dialog.close();resolve(file)}
    dialog.oncancel=e=>{e.preventDefault();finish(null)}
    el('#isoCancel').onclick=()=>finish(null)
    field.onchange=()=>finish(field.files[0])
    dialog.showModal()
  })
}
let profile = [...el('#profile').options].some(x=>x.value===params.get('distro'))?params.get('distro'):'base'
el('#profile').value=profile
let requestedCPUs=params.get('cpus'),cpus
function selectCPUs(){
  cpus=cpuCount(requestedCPUs,navigator.hardwareConcurrency,profile)
  el('#cpus').title=profile==='kiln-agent'?'One CPU by default for OpenCode': 'Auto uses half of '+(navigator.hardwareConcurrency||'unknown')+' available logical processors, up to '+(['ubuntu-iso','ubuntu-touch','kiln-desktop'].includes(profile)?2:8)
  el('#cpus').value=String(cpus)
}
selectCPUs()
el('#safe').checked=params.get('safe')==='1'
el('#systemd').checked=params.get('systemd')==='1'
el('#gdm').checked=params.get('gdm')==='1'
const tabs=terminalTabs({terminal,fit,send:data=>machine?.write(data),resizePrimary:(cols,rows)=>machine?.resize(cols,rows),ready:()=>!!machine&&!busy})
let io,camera,ble,usb,closeUbuntu,closeDesktop,closePlayback,closeMenu,playing=false,menuReady=false
let ubuntuSurface
const desktopCanvas=()=>ubuntuSurface||el(menuReady?'#qtOutput':'#gpuOutput')
kilnKeyboard(el('#kilnKeys'),el('#kilnText'),()=>ubuntuSurface)
function ubuntuFrame(w,h,stats){
  const surface=el(stats?'#ubuntuOutput':'#ubuntuCPU')
  if(stats){
    surface.dataset.api=stats.api||'WebGPU'
    surface.dataset.frames=String(stats.frames)
    surface.dataset.windows=String(stats.windows)
    surface.dataset.bytes=String(stats.uploadedBytes)
    surface.dataset.adapter=stats.vendor+' '+stats.architecture
    el('#scene').title=stats.windows+' visible layers · '+stats.frames+' GPU submissions · '+Math.round(stats.uploadedBytes/1024)+' KiB uploaded'
  }else{
    surface.dataset.damage=w+'x'+h
    surface.dataset.frames=String(1+Number(surface.dataset.frames||0))
  }
  if(ubuntuSurface===surface)return
  if(ubuntuSurface)ubuntuSurface.hidden=true
  ubuntuSurface=surface
  el('#gpuStatus').textContent=stats?(stats.api||'WebGPU')+' · '+stats.vendor+' '+stats.architecture:'Software display'
  menuReady=true
  endLaunch()
  el('#gpuOutput').hidden=true
  surface.hidden=false
  el('#scene').textContent=profile==='kiln-desktop'
    ?'Kiln OS · '+(stats?.api==='WebGL2'?'WebGL 2':stats?'WebGPU':'Software')
    :'JWM · '+(stats?'GPU compositing':'Software display')
  if(!stats)el('#scene').title='The hardware compositor could not start or disconnected.'
  status('Running')
  preview.hidden=false
  surface.focus()
}
window.addEventListener('keydown',e=>{
  if(e.key==='Backspace' && !preview.hidden && !e.target.closest?.('input,textarea,[contenteditable=true]'))e.preventDefault()
},true)
function menuFrame(){
  const first=!menuReady
  menuReady=true
  endLaunch()
  el('#gpuOutput').hidden=true
  const surface=el('#qtOutput')
  surface.dataset.frames=String(1+Number(surface.dataset.frames||0))
  if(!playing){
    el('#scene').textContent='Chiaki-ng · Qt Quick'
    surface.hidden=false
    if(first){
      status('Running')
      preview.hidden=false
      surface.focus()
    }
  }
}
function playbackStatus(title,active) {
  const video=el('#streamOutput')
  el('#scene').textContent=menuReady && title==='Debian · X11'?'Chiaki-ng · Qt Quick':title
  if(!active || !playing) {
    video.hidden=!active
    desktopCanvas().hidden=active
    el('#streamToggle').hidden=!active
    el('#streamToggle').textContent='Desktop'
  }
  if(active && !playing){
    preview.hidden=false
    video.focus()
  }
  playing=active
}
el('#streamToggle').onclick=()=>{
  const video=el('#streamOutput'), desktop=desktopCanvas()
  video.hidden=!video.hidden
  desktop.hidden=!video.hidden
  el('#streamToggle').textContent=video.hidden?'Game':'Desktop'
  ;(video.hidden?desktop:video).focus()
}
function pressed(id,on){el('#'+id).setAttribute('aria-pressed',String(on))}
function release(){
  endLaunch();showQt.hidden=true
  closeUbuntu?.();closeUbuntu=null
  ubuntuSurface=null
  const phone=el('#touchOutput')
  phone.hidden=true
  for(const name of ['draws','frames','renderer','appRenderer','appDraws'])delete phone.dataset[name]
  delete el('#ubuntuCPU').dataset.frames
  el('#gnomeOutput').hidden=true
  delete el('#gnomeOutput').dataset.windowFrame
  delete el('#gnomeOutput').dataset.files
  delete el('#gnomeOutput').dataset.frames
  delete el('#gnomeOutput').dataset.draws
  delete el('#gnomeOutput').dataset.gtkDraws
  delete el('#gnomeOutput').dataset.gtkRenderer
  el('#ubuntuCPU').hidden=true
  el('#ubuntuOutput').hidden=true
  delete el('#ubuntuOutput').dataset.frames
  closeMenu?.();closeMenu=null;menuReady=false
  el('#qtOutput').hidden=true
  delete el('#qtOutput').dataset.frames
  closePlayback?.();closePlayback=null
  playbackStatus('Debian · X11',false)
  closeDesktop?.();closeDesktop=null
  io?.close();camera?.close();ble?.close();void usb?.close();graphics?.close()
  for(const id of ['mic','camera','audio','serial','ble','usb'])pressed(id,false)
}
el('#devices').onclick=()=>el('#settings').showModal()
for(const id of ['audio','mic','serial','camera','ble','usb']){
  const button=el('#'+id)
  button.onclick=async()=>{
    const enabled=button.getAttribute('aria-pressed')!=='true'
    const actions={
      audio:[()=>io.disableAudio(),()=>io.enableAudio()],
      mic:[()=>io.disableMicrophone(),()=>io.enableMicrophone()],
      serial:[()=>io.disconnectSerial(),()=>io.connectSerial({baudRate:115200})],
      ble:[()=>ble.disconnect(),()=>ble.connect()],
      usb:[()=>usb.disconnect(),()=>usb.connect()],
      camera:[()=>camera.disable(),()=>camera.enable()]
    }
    button.disabled=true
    el('#deviceLog').textContent=''
    try{
      await actions[id][Number(enabled)]()
      pressed(id,enabled)
      el('#deviceLog').textContent=button.textContent+(enabled?' enabled':' disabled')
    }catch(err){el('#deviceLog').textContent=err.message}
    finally{button.disabled=!machine}
  }
}
sourceLinks()

const direct=isAndroid() || (typeof TCPSocket==='function' && typeof UDPSocket==='function')
let consoleIP=''
if(direct)el('#network').add(new Option('Direct console','direct'))
let network=initialNetwork({profile,direct,offline:params.get('net')==='0'})
function askConsole(){
  const dialog=el('#directSetup'),input=el('#directIP')
  input.value=consoleIP
  return new Promise(resolve=>{
    const done=ip=>{dialog.close();resolve(ip)}
    dialog.oncancel=e=>{e.preventDefault();done('')}
    el('#directSkip').onclick=()=>done('')
    dialog.querySelector('form').onsubmit=e=>{
      e.preventDefault()
      const ip=input.value.trim()
      try{
        if(ip.includes(',') || /\.(0|255)$/.test(ip))throw Error()
        consolePolicy(ip)
      }catch{input.setCustomValidity('Use one private IPv4 address for your console.');input.reportValidity();return}
      done(ip)
    }
    input.oninput=()=>input.setCustomValidity('')
    dialog.showModal()
  })
}
el('#network').value=network
const tools = document.querySelectorAll('.tools button')
const diskLabel = el('#disk-status')
if(params.get('data')==='0')diskLabel.textContent='Temporary session'
const diskDefault = () => params.get('data')==='0'?'Temporary session':
  isKilnOS(profile)?'1 GiB · Shared by Kiln OS modes':'128 MiB · Saved in this browser'
function status(text) {
  el('#status').textContent = text
  el('#status').className = text.toLowerCase()
}
function controls() {
  for (const button of document.querySelectorAll('button:not(#directSetup button):not(#isoSetup button),select')) button.disabled = busy
  el('#stop').disabled = busy || !machine
  el('#restart span').textContent = machine ? 'Restart' : 'Start'
  tools.forEach(button => button.disabled = busy || !machine)
  for(const button of document.querySelectorAll('#hardware button'))button.disabled=busy||!machine
  if(params.get('data')==='0')for(const id of ['export','import','reset'])el('#'+id).disabled=true
  el('#apps').disabled=busy||!machine
  tabs.controls()
}
setInterval(() => {
  if (!machine) return
  const seconds = Math.floor((performance.now() - started)/1000)
  el('time').textContent = [Math.floor(seconds/3600), Math.floor(seconds/60)%60, seconds%60]
    .map(n => String(n).padStart(2,'0')).join(':')
  if(machine.stats().lanes)el("#memory").dataset.lanes=JSON.stringify(machine.stats().lanes)
  const mib = Math.ceil(machine.stats().memoryBytes / 1048576)
  el('#memory').textContent = mib + ' MiB guest'
}, 1000)

// Keep shutdown, lock release, image replacement and boot strictly ordered.
async function run(action) {
  if (busy) return
  busy = true
  controls()
  try { await action() }
  catch (error) {
    if (!machine) { release(); isoFile=null; status('Failed') }
    terminal.writeln('\r\n' + error.message)
  } finally {
    busy = false
    controls()
    diskLabel.textContent = diskDefault()
    // Focusing xterm opens the soft keyboard over the phone during boot.
    if(!['ubuntu-touch','kiln-desktop'].includes(profile)||!machine)tabs.focus()
  }
}
async function stop() {
  if (!machine) return
  const vm = machine
  try { await vm.sync() } finally { await vm.stop() }
}
async function boot() {
  const kilnDesktop=profile==='kiln-desktop'
  diskLabel.textContent=diskDefault()
  document.body.toggleAttribute('data-kiln',isKilnOS(profile))
  for(const canvas of [el('#ubuntuOutput'),el('#ubuntuCPU')])canvas.setAttribute('aria-label',kilnDesktop?'Kiln OS desktop':'Ubuntu desktop')
  const fromISO=profile==='ubuntu-iso'
  const narrow=kilnDesktop&&params.get('layout')!=='wide'&&(matchMedia('(max-width: 640px)').matches||params.get('layout')==='phone')
  el('#kilnKeys').hidden=!kilnDesktop||(!narrow&&!navigator.maxTouchPoints)
  el('#kilnText').hidden=true
  document.body.toggleAttribute('data-narrow',narrow)
  const touch=profile==='ubuntu-touch'
  const app=touchApp(params.get('app'))
  document.body.toggleAttribute('data-touch',touch)
  if(fromISO && !isoFile){
    isoFile=params.get('media')==='local'?await chooseISO():true
    if(!isoFile){status('Stopped');return}
  }
  if(network==='direct'&&!consoleIP){
    consoleIP=await askConsole()
    if(!consoleIP)network=el('#network').value='offline'
  }
  const netNote=el('#networkNote')
  netNote.hidden=network!=='fetch'
  netNote.textContent=profile==='chiaki'?'Browser Fetch cannot carry Remote Play. Use the installed app for direct console access.':
    profile==='ubuntu-touch'?'Browser Fetch · Use apt update before the first install. HTTPS sites must allow CORS.':
    'Browser Fetch · HTTPS sites must allow CORS. Raw sockets are unavailable.'
  status('Booting')
  el('#qtSource').hidden=profile!=='chiaki'
  el('#system').textContent = 'Linux 7.1.5 · ' + ({'kiln-agent':'Kiln OS · Agent','kiln-desktop':'Kiln OS · BSPWM',base:'Lowland',dev:'Lowland Dev',alpine:'Alpine 3.24',toolbox:'Alpine 3.24 · Tools',debian:'Debian 13',ubuntu:'Ubuntu 26.10','ubuntu-touch':'Ubuntu 26.10 · Lomiri','ubuntu-gui':'Ubuntu 26.10 · Desktop','ubuntu-iso':'Ubuntu 26.10 · GNOME',chiaki:'Chiaki-ng · Qt Quick',desktop:'Debian X11'})[profile]
  el('time').textContent = '00:00:00'
  el('#memory').textContent = ''
  terminal.reset()
  const hint={'kiln-desktop':'Starting Kiln OS Desktop…','kiln-agent':'Starting Kiln OS Agent…',dev:'Loading Python and Git…',chiaki:'Downloading Chiaki-ng and Debian…',desktop:'Loading Debian X11 (355 MiB)…',ubuntu:'Loading Ubuntu 26.10…','ubuntu-gui':'Loading Ubuntu Desktop…',toolbox:'Loading Alpine with Node and Python…'}
  terminal.writeln(hint[profile] || 'Booting Linux in WebAssembly…')
  terminal.write('\x1b[38;2;178;186;191m')
  preview.hidden=true
  el('#gpuStatus').textContent=(profile==='ubuntu-gui'||fromISO||kilnDesktop)?'Checking GPU':navigator.gpu ? 'WebGPU' : 'WebGPU unavailable'
  release()
  showQt.textContent=kilnDesktop?'Show Kiln OS':(profile==='ubuntu-gui'||fromISO||kilnDesktop)?'Show Ubuntu desktop':'Show Chiaki-ng'
  if(profile==='ubuntu-gui'||fromISO||kilnDesktop){
    launch.querySelector('strong').textContent=kilnDesktop?'Starting Kiln OS':'Starting Ubuntu Desktop'
    detail.textContent=fromISO?'Loading Ubuntu Desktop and starting Wayland…':'Loading the Linux image and starting X11…'
    launch.hidden=false
  }
  const touchUpdate=touch?touchProgress(stage=>{
    if(menuReady && stage!=='error')return
    if(stage==='error')launch.hidden=false
    detail.textContent=({
      display:'Opening the portrait display…',session:'Starting the session bus…',
      shell:'Lomiri is starting. Waiting for the first frame…',
      app:'Loading '+touchApps.get(app)+'…',
      error:'The guest could not start the display. Choose Apps → Touch log for details.'
    })[stage]
    if(stage==='error')status('Display error')
  }):null
  if(touch){
    launch.hidden=false
    launch.querySelector('strong').textContent='Ubuntu Touch · '+touchApps.get(app)
    detail.textContent='Loading the ARM64 image…'
    showQt.textContent='Show '+touchApps.get(app)
    el('#gpuStatus').textContent='Waiting for GPU'
  }
  function showTouch(surface,graphics){
    if(menuReady&&ubuntuSurface===surface)return
    if(ubuntuSurface)ubuntuSurface.hidden=true
    ubuntuSurface=surface
    menuReady=true
    endLaunch()
    surface.hidden=false
    el('#gpuOutput').hidden=true
    el('#scene').textContent=touchApps.get(app)+' · Ubuntu'
    el('#gpuStatus').textContent=graphics
    el('#gpuStatus').title=surface.dataset.renderer||graphics
    status('Running')
    preview.hidden=false
    surface.focus()
  }
  if(profile==='chiaki'){
    launch.querySelector('strong').textContent='Opening Chiaki-ng'
    detail.textContent='Loading the Linux image and starting the guest…'
    launch.hidden=false
  }
  io=browserIO({target:el('#gpuOutput'),onSerialChange:connected=>pressed('serial',connected)})
  camera=cameraDevice({onChange:enabled=>pressed('camera',enabled)})
  const gnome=fromISO || (profile==='ubuntu-gui' && params.get('gnome')==='1')
  if(gnome)el('#system').textContent=fromISO?'Ubuntu 26.10 ISO · Kiln kernel':'Linux 7.1.5 · Ubuntu 26.10 · GNOME experiment'
  const gdm=fromISO&&el('#gdm').checked
  const compact=gdm && (params.has('compact')?params.get('compact')==='1':/Android/i.test(navigator.userAgent))
  if(compact)el('#system').textContent+=' · Compact session'
  const progress=gdm?gdmProgress(([heading,message])=>{
    launch.querySelector('strong').textContent=heading
    detail.textContent=message
  }):null
  if(gdm)el('#gpuStatus').textContent='Waiting for GPU'
  const monitor=touch?touchMonitor(el('#touchOutput'),showTouch,(kind,value)=>{
    if(kind==='context'){
      monitor.glState='active'
      el('#gpuStatus').textContent='WebGL 2 · Qt'
      el('#gpuStatus').title=value
    }
    console.info('Lomiri',kind,value)
  }):gnome?{
    canvas:el('#gnomeOutput'),
    event(type,data){
      globalThis.__kilnTrace?.('graphics-'+type.replaceAll(' ','-'),typeof data==='object'?data:{value:String(data).slice(0,150)})
      if(type==='context failed'){
        this.glState='failed'
        el('#gpuStatus').textContent='WebGL 2 failed'
        progress?.failed()
      }
      if(type==='context'){
        this.glState='active'
        progress?.graphics()
        el('#gpuStatus').textContent='WebGL 2 · Mutter'
        el('#gpuStatus').title=data
      }
      if(type==='GTK context')this.canvas.dataset.gtkRenderer=data
      if(type==='GTK frame'&&data.draws>0){
        this.canvas.dataset.gtkDraws=data.draws
        el('#gpuStatus').textContent='WebGL 2 · GTK + Mutter'
        el('#gpuStatus').title=this.canvas.dataset.gtkRenderer
      }
      console.info('Mutter',type,typeof data==='object'?JSON.stringify(data):data)
    },
    frame(stats){
      const canvas=this.canvas
      globalThis.__kilnTrace?.('mutter-frame',{frame:stats.frames,draws:stats.draws})
      canvas.dataset.frames=stats.frames
      canvas.dataset.draws=stats.draws
      el('#scene').title=stats.renderer+' · '+stats.frames+' frames · '+stats.draws+' draws'
      if(menuReady)return
      progress?.finish()
      ubuntuSurface=canvas
      menuReady=true
      endLaunch()
      el('#gpuOutput').hidden=true
      canvas.hidden=false
      el('#scene').textContent='GNOME · Wayland'
      preview.hidden=false
      status('Wayland')
      canvas.focus()
    }
  }:undefined
  graphics=gpuChannel({monitor,canvas:el('#gpuOutput'),onStatus:info=>{
    // The framebuffer/compute adapter is independent of Mutter's WebGL
    // context. A failed WebGPU probe must not replace the desktop status.
    if(!monitor?.glState)return graphicsStatus(info)
    if(!info&&!el('#gpuStatus').title.includes('WebGPU unavailable'))
      el('#gpuStatus').title+=' · WebGPU unavailable'
  },onRender:showGraphics})
  ble=listenBLE(graphics.device,{onChange:on=>pressed('ble',on)})
  usb=usbBridge(graphics.device,{onChange:on=>pressed('usb',on)})
  if(gnome){
    const input=graphics.device.listen(4293,async stream=>{
      const detach=canvasInput(monitor.canvas,stream)
      progress?.input()
      monitor.canvas.dataset.input='ready'
      const shortcut=el('#appList [data-gnome-files]')
      if(shortcut){
        shortcut.disabled=false
        shortcut.querySelector('code').textContent='Open Home via GNOME'
      }
      try{
        for(;;){
          const events=await stream.read()
          if(!events.length)break
          for(const code of events){
            if(globalThis.__kilnTrace){
              const step={79:'open-received',66:'dbus-call',68:'dbus-reply',69:'dbus-error',75:'key-received'}[code]
              if(step)globalThis.__kilnTrace('files-'+step)
            }
            const state={43:'shown',45:'closed'}[code]
            if(state){
              globalThis.__kilnTrace?.('files-'+state)
              monitor.canvas.dataset.windowFrame=monitor.canvas.dataset.frames||'0'
              monitor.canvas.dataset.files=state
              el('#scene').textContent=state==='shown'?'GNOME · Files':'GNOME · Wayland'
              console.info('Mutter Files',state)
            }
          }
        }
      }finally{delete monitor.canvas.dataset.input;detach()}
    })
    closeDesktop=()=>input.close()
  }else if(touch){
    const cpu=el('#ubuntuCPU')
    closeUbuntu=ubuntuDisplay(graphics.device,cpu,()=>{
      cpu.dataset.frames=String(1+Number(cpu.dataset.frames||0))
      showTouch(cpu,'X11 · Software')
    },error=>terminal.writeln('Touch display: '+error.message))
    closeDesktop=desktopInput(graphics.device,el('#touchOutput'),cpu)
  }else if(profile==='ubuntu-gui'||kilnDesktop){
    const compositor=windowGPU(graphics.device,el('#ubuntuOutput'),ubuntuFrame,e=>{
      terminal.writeln('Window GPU unavailable: '+e.message)
      el('#gpuStatus').textContent='Switching to software'
    },{webgl:kilnDesktop,width:narrow?480:1024,height:640})
    const scanout=ubuntuDisplay(graphics.device,el('#ubuntuCPU'),ubuntuFrame,e=>{
      endLaunch()
      status('Display error')
      terminal.writeln('Display: '+e.message)
    })
    closeUbuntu=()=>{compositor();scanout()}
    closeDesktop=desktopInput(graphics.device,el('#ubuntuOutput'),el('#ubuntuCPU'))
  }
  if(['desktop','chiaki'].includes(profile))closeDesktop=desktopInput(graphics.device,el('#gpuOutput'))
  if(profile==='chiaki')closeMenu=listenMenu(graphics.device,el('#qtOutput'),menuFrame,e=>{
    endLaunch()
    status('Qt error')
    terminal.writeln('Qt menu: '+e.message)
  },()=>{
    menuReady=false
    showQt.hidden=true
    el('#qtOutput').hidden=true
    el('#gpuOutput').hidden=playing
    if(!playing)preview.hidden=true
  })
  if(profile==='chiaki')closePlayback=listenPlayback(graphics.device,el('#streamOutput'),playbackStatus)
  const systemd=profile==='ubuntu'&&el('#systemd').checked
  const vm = await createKernel({
    plugins:[graphics.device,graphics.display,...tabs.boot(),...io.plugins,camera.plugin],
    args:['kiln.tabs=9','kiln.hardware=1',...(narrow?['kiln.narrow=1']:[]),...(touch?['kiln.touch='+app]:[]),...(touch&&params.get('gl')==='0'?['kiln.touchgl=0']:[]),...(gdm?['kiln.gdm=1']:[]),...(compact?['kiln.compact=1']:[]),...(gnome&&!fromISO?['kiln.gnome=1']:[])],vsock:graphics.device,safe:el('#safe').checked,systemd,
    memoryMiB:params.has('mem')?Number(params.get('mem')):fromISO?3072:['ubuntu-gui','ubuntu-touch','chiaki'].includes(profile)?2048:undefined,
    storage:params.get('data')==='0'?false:'persistent', profile, cpus,
    ubuntuISO:fromISO?isoFile:undefined,
    onDownload: ({received,loaded})=>{
      if((fromISO||kilnDesktop||['ubuntu-gui','ubuntu-touch','chiaki'].includes(profile))&&!machine&&!launch.hidden)
        detail.textContent='Loading Linux · '+(received/1048576).toFixed(1)+' MiB in '+loaded+' chunks'
    },
    network: network==='direct'?{consoleIP}:network==='offline'?false:network,
    onOutput: data => {terminal.write(data);progress?.output(data);touchUpdate?.(data)},
  })
  terminal.write('\x1b[0m')
  machine = vm
  if(globalThis.__kilnBenchmark===true)globalThis.__kilnTestVM=vm
  vm.exited.then(({code, message}) => {
    if (vm !== machine) return
    machine = null
    if(globalThis.__kilnTestVM===vm)delete globalThis.__kilnTestVM
    release()
    status(code ? 'Failed' : 'Stopped')
    terminal.writeln(code ? '\r\nMachine failed. ' + (message || '') : '\r\nMachine stopped.')
    controls()
  })
  started = performance.now()
  tabs.resize()
  if(systemd||gdm)terminal.writeln('Ubuntu systemd is starting. The local shell will appear when ready.')
  if(profile==='kiln-agent'){
    terminal.writeln('\r\n\x1b[1;36mKiln OS · Agent\x1b[0m    /root/work   ·   Alt + 1–9 for shells')
    terminal.writeln('Git  ·  rg  ·  jq  ·  Python  ·  Node  ·  GCC  ·  Neovim  ·  OpenCode')
    await vm.write('pwd\r')
  }else if(!systemd&&!gdm&&!kilnDesktop)await vm.write('uname -srmo; id\r')
  status(profile==='chiaki' && !menuReady?'Starting Qt':'Running')
  if(touch&&!menuReady)status('Starting Qt')
  if(profile==='chiaki')watchLaunch(vm)
  if((profile==='ubuntu-gui'||fromISO||kilnDesktop)&&!menuReady){
    if(gnome&&!gdm&&!globalThis.__kilnBenchmark)watchGnome(vm)
    status(gnome?'Starting GNOME':'Starting X11')
    if(progress)progress.start()
    else detail.textContent=gnome?'Starting the experimental GNOME Wayland compositor. Check /run/desktop.log for progress.':'Linux is ready. The desktop will open automatically. You can use the shell while it starts.'
  }
}

function confirmStop(prompt) {
  return !machine || confirm(prompt + ' Running processes will stop. Files on the local disk will remain.')
}
el('#stop').onclick = () => { if (confirmStop('Stop this machine?')) run(stop) }
el('#restart').onclick = () => {
  if (confirmStop('Restart this machine?')) run(async () => { await stop(); await boot() })
}
el('#profile').onchange = event => {
  const next = event.target.value
  const question = next === 'dev' ? 'Switch to Dev with Python and Git (52 MiB)?' : 'Switch to ' + event.target.selectedOptions[0].text + '?'
  if (!confirmStop(question)) {
    el('#profile').value = profile
    return
  }
  run(async () => {
    await stop()
    isoFile=null
    profile = next
    selectCPUs()
    await boot()
  })
}
el('#network').onchange = event => {
  const next = event.target.value
  if (!confirmStop('Change networking and restart?')) {
    el('#network').value = network
    return
  }
  run(async () => {
    await stop()
    if(next==='direct')consoleIP=''
    network = next
    await boot()
  })
}
el('#cpus').onchange = event => {
  const next = Number(event.target.value)
  if (!confirmStop('Change the CPU count and restart?')) {
    el('#cpus').value = cpus
    return
  }
  run(async () => {
    await stop()
    requestedCPUs=String(next)
    selectCPUs()
    await boot()
  })
}
for (const button of tools) {
  button.onclick = () => {
    tabs.write(button.id === 'interrupt' ? '\x03' : button.id === 'clear' ? '\x0c' : button.textContent+'\r')
    tabs.focus()
  }
}
el('#export').onclick = () => run(async () => {
  diskLabel.textContent = 'Preparing image…'
  if (machine) await machine.sync()
  const bytes = await (machine ? machine.exportDisk() : exportDisk(profile))
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([bytes], {type:'application/octet-stream'}))
  link.download = 'kiln-data.img'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
})
function replaceDisk(file) {
  if (file && file.size !== diskSizeFor(profile)) return alert('Choose a '+(isKilnOS(profile)?'1 GiB':'128 MiB')+' Kiln disk image.')
  const prompt = file
    ? 'Replace the entire local disk with ' + file.name + '? Only use images you trust.'
    : 'Delete all files on the local disk and start with an empty disk?'
  if (!confirm(prompt + ' Profiles share this disk. The machine will restart. This cannot be undone.')) return
  run(async () => {
    diskLabel.textContent = file ? 'Importing…' : 'Resetting…'
    const data = file && (isKilnOS(profile)?file:await file.arrayBuffer())
    await stop()
    if (file) await importDisk(data,profile)
    else await resetDisk(profile)
    await boot()
  })
}
el('#reset').onclick = () => replaceDisk()
el('#import').onclick = () => el('#image').click()
el('#image').onchange = event => {
  const file = event.target.files[0]
  event.target.value = ''
  if (file) replaceDisk(file)
}
function launcher(){
  if(!machine||busy||el('#settings').open)return
  const dialog=el('#launcher'), search=el('#findApp')
  const suffix=({base:'',dev:'',alpine:'-arm64',toolbox:'-arm64','kiln-agent':'-arm64','kiln-desktop':'-arm64'})[profile]??'-gnu'
  const programs=[
    ['Graphics adapter','webgpu info'],['GPU fractal','webgpu demo'],
    ['OpenGL ES','gl-demo'+suffix],['Desktop OpenGL','gl-demo'+suffix+' --desktop'],
    ['Vulkan compute','vk-demo'+suffix+' 37'],['Video decoding','va-demo'+suffix],
    ['Framebuffer','webgpu fb'],['Kernel release','uname -a'],['Disk space','df -h']
  ]
  if(profile==='kiln-agent')programs.unshift(['OpenCode · experimental','opencode'],['Neovim','nvim'],['Files · Yazi','yazi'],['Git status','git status'],['Node.js','node'],['Python','python3'],['Task manager','htop'])
  if(profile==='kiln-desktop'){
    const apps=[['Terminal','terminal'],['Files · Yazi','files'],['Editor · Neovim','editor'],['OpenCode · experimental','agent'],['Task manager','monitor']]
    programs.unshift(...apps.map(([name,app])=>[name,'kiln-app '+app+' &',null,true]),['Desktop log','/run/busybox tail -40 /run/desktop.log'])
  }
  if(profile==='toolbox')programs.unshift(['Node.js','node'],['OpenSSL','openssl version'],['Process monitor','htop'])
  if(profile==='dev'||profile==='toolbox')programs.unshift(['Python','python3'],['Git','git --version'])
  if(profile==='ubuntu-iso'||(profile==='ubuntu-gui'&&params.get('gnome')==='1')){
    const display=el('#gnomeOutput')
    const files=()=>{
      if(menuReady&&preview.hidden)showQt.click()
      if(display.dataset.files!=='shown')el('#scene').textContent='GNOME · Opening Files…'
      globalThis.__kilnTrace?.('files-click')
      display.dispatchEvent(new Event('kiln-files'))
      display.focus()
    }
    programs.unshift(['Files · Nautilus','Open Home via GNOME',null,files],
      ['GNOME log','/run/busybox tail -60 /run/desktop.log'],['Files log','/run/busybox grep -i nautilus /run/desktop.log'])
  }else if(profile==='ubuntu-gui'){
    const apps=[['Terminal','kiln-terminal'],['Files','xfe /home/ubuntu'],['Text editor','xfwrite'],['Clock','xclock'],['Calculator','xcalc']]
    programs.unshift(...apps.map(([label,cmd])=>[label,'runuser -u ubuntu -- env -u LD_LIBRARY_PATH '+cmd+' &',null,true]))
  }
  if(profile==='ubuntu-touch'){
    const phoneApps=[...touchApps].slice(1).map(([key,title])=>[title,'Open in Lomiri',null,async()=>{
      const vm=machine
      if(menuReady&&preview.hidden)showQt.click()
      try{
        await launchTouchApp(vm,key)
        if(machine===vm)desktopCanvas().focus()
      }catch(error){
        if(machine!==vm)return
        if(!preview.hidden)el('#hidePreview').click()
        terminal.writeln('Ubuntu Touch: '+error.message)
      }
    }])
    programs.unshift(...(touchApp(params.get('app'))==='shell'?phoneApps:[]),
      ['Touch log','/run/busybox tail -30 /run/desktop.log'],
      ['App log','/run/busybox tail -20 /run/touch-apps.log'],['Touch processes','/run/busybox ps'])
  }
  if(profile==='chiaki')programs.unshift(['Chiaki-ng','chiaki-ng --opengl &'],['Stock AppImage','stock-desktop &'],['Chiaki log','tail /run/kiln-x11/chiaki.log'])
  if(['desktop','chiaki'].includes(profile))programs.unshift(['New X terminal','xterm &'],['X clock','xclock &'],['Calculator','xcalc &'])
  if(profile==='base'||profile==='dev')programs.unshift(['JIT and memory self-test','/opt/arm64/mmcheck'],['Lua','lua'])
  if(profile==='ubuntu')programs.unshift(['Service status','systemctl is-system-running'])
  for(const option of el('#profile').options)if(option.value!==profile)
    programs.push([option.textContent,'Switch profile',option.value])
  function filter(){
    const items=el('#appList')
    items.replaceChildren()
    for(const [title,cmd,distro,gui] of programs){
      if(!(title+' '+cmd).toLowerCase().includes(search.value.toLowerCase()))continue
      const button=document.createElement('button')
      const label=document.createElement('span'),detail=document.createElement('code')
      label.textContent=title;detail.textContent=cmd
      button.append(label,detail)
      if(typeof gui==='function'&&profile!=='ubuntu-touch'&&!el('#gnomeOutput').dataset.input){
        button.dataset.gnomeFiles=''
        button.disabled=true
        detail.textContent='Waiting for Wayland'
      }
      button.onclick=()=>{
        dialog.close()
        if(distro){
          el('#profile').value=distro
          el('#profile').dispatchEvent(new Event('change'))
        }else if(typeof gui==='function'){gui()}else if(gui){
          if(preview.hidden && menuReady)showQt.click()
          tabs.write(cmd+'\r')
          desktopCanvas().focus()
        }else{
          if(['ubuntu-gui','ubuntu-iso','ubuntu-touch','kiln-desktop'].includes(profile) && !preview.hidden)el('#hidePreview').click()
          tabs.write(cmd+'\r')
          tabs.focus()
        }
      }
      items.append(button)
    }
    if(!items.childElementCount)items.textContent='No matching programs'
  }
  search.value=''
  search.oninput=filter
  search.onkeydown=e=>{if(e.key==='Enter')el('#appList button')?.click()}
  filter();dialog.showModal();search.focus()
}
el('#apps').onclick=launcher
document.addEventListener('keydown',event=>{
  if((event.metaKey&&event.code==='KeyK')||(event.ctrlKey&&event.shiftKey&&event.code==='KeyO')){
    event.preventDefault();event.stopPropagation()
    if(el('#launcher').open)el('#launcher').close()
    else launcher()
  }
},true)
run(boot)
