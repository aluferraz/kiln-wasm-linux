// Run against the static export. Use a dedicated test origin on the AVD.
// KILN_URL=https://your-host/ KILN_EVIDENCE=build/kiln-e2e node tools/kiln-os-test.mjs
// KILN_AVD_PORT selects an already forwarded Chromium CDP endpoint on an emulator.
// This leaves the test repository under /root on the guest's persistent test disk.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdirSync,writeFileSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {chromium} from '../web/node_modules/playwright/index.mjs'

const env=process.env
const base=new URL(env.KILN_URL||'http://127.0.0.1:4173/')
const avd=env.KILN_AVD_PORT
const timeout=Number(env.KILN_TIMEOUT_MS || (avd?420000:180000))
assert.ok(Number.isSafeInteger(timeout)&&timeout>=1000&&timeout<=3600000)
if(avd)assert.match(avd,/^[0-9]{4,5}$/)
const target=mode=>{
  const url=new URL(base)
  url.search='?distro=kiln-'+mode
  url.hash=''
  return url.href
}
const token=randomBytes(8).toString('hex')
const repo='/root/kiln-e2e-'+token
const marker='/tmp/kiln-input-'+token
const output=env.KILN_EVIDENCE||'build/kiln-e2e/'+(avd?'avd':'mac')+'-'+token
mkdirSync(output,{recursive:true})
const requireGPU=env.KILN_REQUIRE_GPU===undefined?!avd:env.KILN_REQUIRE_GPU!=='0'
const report={started:new Date().toISOString(),client:avd?'avd':'desktop',agent:target('agent'),desktop:target('desktop'),repo,marker,requireGPU,timingsMs:{},commands:{},errors:[],passed:false}
const now=()=>Math.round(performance.now())
const begin=now()
let stage='launch',browser,page,vmActive=false
function save(){
  const temp=join(output,'results.tmp')
  writeFileSync(temp,JSON.stringify({...report,stage,elapsedMs:now()-begin},null,2)+'\n')
  renameSync(temp,join(output,'results.json'))
}
function record(name,ms,detail){
  report.timingsMs[name]=ms
  console.log(name,ms,'ms',detail??'')
  save()
}
function fail(reason){
  report.errors.push(reason)
  console.error(reason)
  save()
}
async function timed(action,label,ms=timeout){
  let timer
  try{
    return await Promise.race([action,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error(label+' timed out after '+ms+' ms')),ms)
    })])
  }finally{clearTimeout(timer)}
}
async function guest(name,script,args=[]){
  stage=name
  save()
  const started=now()
  const result=await timed(page.evaluate(async({script,args,timeout})=>{
    const r=await globalThis.__kilnTestVM.exec('/bin/sh',['-eu','-c',script,'kiln-test',...args],
      {timeout:Math.min(timeout,90000),signal:AbortSignal.timeout(timeout)})
    return {code:r.exitCode,signal:r.signal,stdout:r.stdout.slice(-4096),stderr:r.stderr.slice(-4096)}
  },{script,args,timeout}),name,timeout+1000)
  report.commands[name]=result
  record(name,now()-started,result.stdout.trim().slice(-300))
  assert.equal(result.code,0,name+' failed: '+result.stderr)
  return result.stdout
}
async function boot(mode){
  stage=mode+'-boot'
  save()
  const start=now()
  const href=target(mode)
  await page.goto(href,{waitUntil:'domcontentloaded',timeout})
  assert.equal(page.url(),href)
  await page.waitForFunction(()=>!!globalThis.__kilnTestVM||document.querySelector('#status')?.textContent==='Failed',null,{timeout})
  const state=await page.evaluate(()=>{
    const vm=globalThis.__kilnTestVM
    const stats=vm?.stats()
    return {profile:document.querySelector('#profile')?.value,status:document.querySelector('#status')?.textContent,
      isolated:crossOriginIsolated,static:!!document.querySelector('meta[name="kiln-static"]'),
      storage:stats?.storage,diskBytes:stats?.diskBytes,network:stats?.network,
      visibility:document.visibilityState,vm:!!vm}
  })
  state.loadedBytes=await page.evaluate(()=>performance.getEntriesByType('resource').reduce((sum,r)=>sum+r.encodedBodySize,0))
  vmActive=state.vm
  report[mode+'State']=state
  record(mode+'Shell',now()-start,state)
  assert.ok(state.vm,'No live VM handle')
  assert.ok(state.static&&state.isolated,'Expected isolated file-only export')
  assert.equal(state.profile,'kiln-'+mode)
  assert.equal(state.storage,'persistent')
  assert.equal(state.diskBytes,2**30,'Expected the 1 GiB Kiln data disk')
  assert.equal(state.visibility,'visible')
  assert.deepEqual(report.errors,[])
  return start
}
// Read only the superblock from the sparse backup. Neither the report nor
// the Playwright connection needs a copy of the 1 GiB data disk.
async function diskHeader(mode){
  stage=mode+'-disk'
  const started=now()
  const info=await timed(page.evaluate(async()=>{
    const vm=globalThis.__kilnTestVM
    await vm.sync()
    const disk=await vm.exportDisk()
    const header=await disk.slice(1024,2048).arrayBuffer()
    const sb=new DataView(header)
    return {bytes:disk.size,magic:sb.getUint16(56,true),blockSize:1024<<sb.getUint32(24,true),
      blocks:sb.getUint32(4,true),journal:!!(sb.getUint32(92,true)&4),
      uuid:Array.from(new Uint8Array(header,104,16),v=>v.toString(16).padStart(2,'0')).join('')}
  }),'Read '+mode+' disk header')
  report[mode+'Disk']=info
  record(mode+'Disk',now()-started,info)
  assert.equal(info.magic,0xef53)
  assert.ok(info.journal,'Expected a journaled ext4 disk')
  assert.equal(info.blockSize,4096)
  assert.equal(info.bytes,2**30)
  assert.equal(info.blockSize*info.blocks,info.bytes)
  assert.doesNotMatch(info.uuid,/^0+$/)
  return info
}

async function stop(){
  if(!vmActive)return
  await timed(page.evaluate(async()=>{
    const vm=globalThis.__kilnTestVM
    if(!vm)return
    await vm.sync()
    await vm.stop()
  }),'Disk sync and shutdown',30000)
  vmActive=false
}

// Copy the current WebGPU surface at submission. After presentation the
// canvas can be discarded, so a later drawImage alone is unreliable.
function instrument(){
  globalThis.__kilnBenchmark=true
  performance.setResourceTimingBufferSize(6000)
  if(typeof GPUQueue==='undefined')return
  const submit=GPUQueue.prototype.submit
  GPUQueue.prototype.submit=function(...commands){
    const result=submit.apply(this,commands)
    const screen=document.querySelector('#ubuntuOutput')
    if(screen&&screen.width&&screen.height){
      const copy=globalThis.__kilnSurface??=new OffscreenCanvas(screen.width,screen.height)
      if(copy.width!==screen.width||copy.height!==screen.height){
        copy.width=screen.width
        copy.height=screen.height
      }
      copy.getContext('2d',{willReadFrequently:true}).drawImage(screen,0,0)
    }
    return result
  }
}
function visibleXterm(){
  const screen=document.querySelector('#ubuntuOutput:not([hidden]),#ubuntuCPU:not([hidden])')
  if(!screen?.getClientRects().length)return false
  const gpu=screen.id==='ubuntuOutput'
  let canvas=gpu?globalThis.__kilnSurface:screen
  if(gpu&&screen.dataset.api==='WebGL2'){
    canvas=new OffscreenCanvas(screen.width,screen.height)
    canvas.getContext('2d',{willReadFrequently:true}).drawImage(screen,0,0)
  }
  const frames=Number(screen.dataset.frames||0)
  if(!canvas||frames<1)return false
  if(gpu&&(!screen.dataset.adapter||Number(screen.dataset.windows)<2))return false
  if(globalThis.__kilnLastFrame===screen.id+frames)return false
  globalThis.__kilnLastFrame=screen.id+frames
  const {width,height}=canvas
  const b=canvas.getContext('2d').getImageData(0,0,width,height).data
  let dark=0,ink=0
  // The tiled terminal paints #161b22 or #151923. Require text as well
  // as a dark window so an empty compositor frame cannot pass.
  for(let y=0;y<height;y++){
    for(let x=0;x<width;x++){
      const i=4*(y*width+x)
      if(Math.abs(b[i]-22)<=3&&Math.abs(b[i+1]-26)<=3&&Math.abs(b[i+2]-34)<=3)dark++
      if(y<height/3&&x<width/2&&b[i]+b[i+1]+b[i+2]>400)ink++
    }
  }
  if(dark<width*height*.12||ink<20)return false
  return {id:screen.id,gpu,width,height,dark,ink,visibleAtMs:Math.round(performance.now()),...screen.dataset}
}

try{
  save()
  browser=avd?await chromium.connectOverCDP('http://127.0.0.1:'+avd,{timeout:30000}):
    await chromium.launch({channel:'chrome'})
  report.browser=browser.version()
  page=avd?browser.contexts().flatMap(c=>c.pages()).find(p=>p.url()==='about:blank'||p.url()===target('agent')):
    await browser.newPage({viewport:{width:1460,height:960},serviceWorkers:'block'})
  assert.ok(page,'Expected a dedicated blank AVD test tab')
  if(avd){
    const ready=await timed(page.evaluate(()=>document.visibilityState==='visible'&&/Android/.test(navigator.userAgent)),'AVD preflight',10000)
    assert.ok(ready,'Use a foreground Android test tab')
  }
  page.setDefaultTimeout(timeout)
  page.on('pageerror',e=>fail(e.message))
  page.on('crash',()=>fail('Chrome renderer crashed'))
  page.on('request',r=>{
    const u=new URL(r.url())
    if(/^\/kiln\/(network|consoles)(?:\/|$)/.test(u.pathname))
      fail('Unexpected relay route '+u.pathname)
  })
  page.on('response',r=>{
    const u=new URL(r.url())
    if(r.status()>=400&&u.origin===base.origin)fail('HTTP '+r.status()+' '+u.pathname)
  })
  page.on('websocket',()=>fail('Unexpected WebSocket'))
  await page.routeWebSocket('**/*',ws=>{
    fail('Attempted WebSocket')
    return ws.close()
  })
  await page.addInitScript(instrument)

  await boot('agent')
  const documentText=JSON.stringify({test:token,numbers:[19,23]})
  const head=(await guest('git',[
    'umask 077',
    'mkdir "$1"',
    'cd "$1"',
    'printf "%s\\n" "$2" > sample.json',
    'git init -q',
    'git add sample.json',
    'git -c user.name="Kiln Test" -c user.email=kiln-test@example.invalid -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -qm "Kiln persistence probe"',
    'git rev-parse HEAD',
  ].join('\n'),[repo,documentText])).trim()
  assert.match(head,/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
  assert.equal((await guest('ripgrep','cd "$1"; rg --no-config -F "$2" sample.json',[repo,token])).trim(),documentText)
  assert.equal((await guest('jq','cd "$1"; jq -er ".numbers | add" sample.json',[repo])).trim(),'42')
  assert.equal((await guest('python','cd "$1"; python3 -I -c \'import json; data=json.load(open("sample.json")); print(data["test"],sum(data["numbers"]))\'',[repo])).trim(),token+' 42')
  await guest('sync','sync')
  const agentDisk=await diskHeader('agent')
  stage='agent-stop'
  const stopAt=now()
  await stop()
  record('agentStop',now()-stopAt)
  const launch=await boot('desktop')
  assert.equal(report.desktopState.diskBytes,report.agentState.diskBytes)
  // Start measuring pixels at boot, in parallel with the disk check.
  const visual=page.waitForFunction(visibleXterm,null,{timeout,polling:120})
    .then(handle=>handle.jsonValue()).then(snapshot=>{
      report.screen=snapshot
      record('terminalVisible',now()-launch,snapshot)
      return snapshot
    })
  // The current working file, commit ID and Git blob must all agree.
  // The second mode never creates any of these files.
  const disk=guest('persistence',[
    'cd "$1"',
    'git rev-parse HEAD',
    'cat sample.json',
    'git show HEAD:sample.json',
    'test ! -e "$2"',
  ].join('\n'),[repo,marker])
  const [screen,persisted]=await Promise.all([visual,disk])
  assert.deepEqual(persisted.trimEnd().split('\n'),[head,documentText,documentText])
  assert.equal(screen.width,await page.evaluate(()=>document.body.hasAttribute('data-narrow')?480:1024))
  assert.equal(screen.height,640)
  if(screen.gpu){
    assert.doesNotMatch(screen.adapter,/swiftshader|llvmpipe|software|warp/i)
    assert.ok(+screen.windows>=2&&+screen.frames>=1&&+screen.bytes>=screen.width*screen.height*4,'Missing real GPU presentation')
  }
  const surface=page.locator('#'+screen.id)
  report.desktopLoadedBytes=await page.evaluate(()=>performance.getEntriesByType('resource').reduce((sum,r)=>sum+r.encodedBodySize,0))
  const tree=await guest('xterm','export DISPLAY=:0; xwininfo -root -tree | grep -i xterm | head -n 6')
  assert.match(tree,/xterm/i,'No X11 terminal window found')
  const bounds=await surface.boundingBox()
  assert.ok(bounds&&bounds.width>0&&bounds.height>0,'Display is hidden')
  await surface.screenshot({path:join(output,'desktop.png')})
  await page.screenshot({path:join(output,'page.png')})
  stage='keyboard'
  assert.equal(page.url(),target('desktop'))
  assert.ok(await page.evaluate(()=>document.visibilityState==='visible'),'Desktop tab is hidden')
  await surface.click()
  await surface.focus()
  assert.ok(await surface.evaluate(c=>document.activeElement===c),'Desktop did not receive keyboard focus')
  const framesBefore=await surface.evaluate(c=>+c.dataset.frames)
  const inputStart=now()
  await page.keyboard.type('echo '+token+' > '+marker,{delay:avd?18:5})
  const submit=now()
  await page.keyboard.press('Enter')
  // The measured round trip includes starting the independent verification
  // process. It is an upper bound on keyboard delivery to the guest.
  const typed=await guest('marker',[
    'i=0',
    'while [ ! -s "$1" ]; do',
    '  i=$((i+1))',
    '  test "$i" -lt 100 || exit 1',
    '  /run/busybox sleep .2',
    'done',
    'cat "$1"',
  ].join('\n'),[marker])
  assert.equal(typed.trim(),token,'The guest shell did not receive the xterm keystrokes')
  record('enterToMarker',now()-submit)
  record('typeToMarker',now()-inputStart)
  await page.waitForFunction(({id,old})=>+document.getElementById(id).dataset.frames>old,
    {id:screen.id,old:framesBefore},{timeout:30000})
  await surface.screenshot({path:join(output,'typed.png')})
  report.after=await surface.evaluate(c=>({...c.dataset}))
  // Check the phone IME adapter independently from physical key injection.
  if(await page.locator('#kilnKeys').isVisible()){
    await page.locator('#kilnKeys').click()
    const field=page.locator('#kilnText')
    assert.ok(await field.isVisible())
    await page.keyboard.insertText('echo keys > '+marker+'-ime')
    await page.keyboard.press('Enter')
    const captured=await guest('ime','for i in $(seq 1 40); do [ -f "$1" ] && break; sleep 0.2; done; cat "$1"',[marker+'-ime'])
    assert.equal(captured.trim(),'keys')
    await surface.focus()
  }
  async function panel(x){
    const box=await surface.boundingBox()
    const scale=Math.min(box.width/screen.width,box.height/screen.height)
    await page.mouse.click(box.x+box.width/2+(x-screen.width/2)*scale,
      box.y+box.height/2+(22-screen.height/2)*scale)
  }
  // This is a disposable browser profile. Confirm the guest received the click.
  await panel(24)
  const palette=await guest('theme','for i in $(seq 1 35); do [ -s /root/.kiln-theme ] && break; sleep 0.2; done; cat /root/.kiln-theme')
  assert.match(palette.trim(),/^[012]$/)
  const clicked=now()
  await panel(screen.width===480?280:453)
  await guest('yazi','for i in $(seq 1 90); do if pgrep -x yazi >/dev/null; then exit 0; fi; sleep 0.3; done; exit 1')
  record('filesProcess',now()-clicked)
  await page.waitForTimeout(3500)
  await surface.screenshot({path:join(output,'files.png')})
  const desktopDisk=await diskHeader('desktop')
  assert.deepEqual(desktopDisk,agentDisk,'The two sessions exported different disk identifiers')
  assert.deepEqual(report.errors,[])
  if(requireGPU)assert.ok(screen.gpu,'Hardware composition was required but only fallback presentation was observed')
  stage='complete'
  report.passed=true
  save()
  console.log('Passed',output)
}catch(error){
  fail(error.message)
  process.exitCode=1
  if(page&&!page.isClosed()&&[target('agent'),target('desktop')].includes(page.url())){
    try{
      report.lastPage=await timed(page.evaluate(()=>({
        status:document.getElementById('status')?.textContent,
        serial:document.querySelector('#terminal .xterm-rows')?.innerText.slice(-1400),
        desktop:document.getElementById('qtDetail')?.textContent,
        frames:document.getElementById('ubuntuOutput')?.dataset.frames,
        cpuFrames:document.getElementById('ubuntuCPU')?.dataset.frames,
        graphics:document.getElementById('gpuStatus')?.textContent,
      })),'Capture failure state',4000)
      console.log(report.lastPage)
      await page.screenshot({path:join(output,'failure.png'),timeout:6000})
    }catch{}
  }
}finally{
  try{await stop()}catch(e){
    fail('Shutdown failed: '+e.message)
    process.exitCode=1
  }
  if(report.errors.length){report.passed=false;process.exitCode=1}
  save()
  if(browser&&!avd)await browser.close()
  if(avd)process.exit(process.exitCode||0)
}
