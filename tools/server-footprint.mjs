// Run from the checkout after npm run kiln-os. No networking or caller disks.
// node tools/server-footprint.mjs >evidence/server-footprint/dedicated-workers.json
// node --experimental-wasm-jspi tools/server-footprint.mjs >evidence/server-footprint/jspi.json
// Use the same Node release (24.16.0 supports JSPI with the flag) for both runs.
// KILN_SESSIONS=1|2, KILN_IDLE_MS=5000, KILN_SETTLE_MS=1500.
import assert from 'node:assert/strict'
import {availableParallelism,cpus,totalmem} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {createKernel} from '../native.mjs'

function option(key,otherwise,min,max){
  const value=Number(process.env[key]??otherwise)
  if(!Number.isSafeInteger(value)||value<min||value>max)throw Error('Invalid '+key)
  return value
}
const sessions=option('KILN_SESSIONS',2,1,2)
const idleMs=option('KILN_IDLE_MS',5000,1000,300000)
const settleMs=option('KILN_SETTLE_MS',1500,100,60000)
const config={distro:'kiln-desktop',tty:false,cpus:1,mem:512}
const report={
  started:new Date().toISOString(),
  host:{node:process.version,arch:process.arch,platform:process.platform,cpu:cpus()[0]?.model,
    logicalCPUs:availableParallelism(),memoryBytes:totalmem(),
    jspiFlag:process.execArgv.includes('--experimental-wasm-jspi'),
    memoryFlags:process.execArgv.filter(x=>/^--(?:optimize-for-size|max-semi-space-size=\d+)$/.test(x)),
    jspiAPI:!!(WebAssembly.Suspending&&WebAssembly.promising&&Atomics.waitAsync)},
  sessions,idleMs,settleMs,config,guests:[],workload:[],idle:[],passed:false,
}
const vms=[]
const round=n=>Math.round(n*100)/100
const now=()=>performance.now()
function host(){
  const {rss,heapUsed,external,arrayBuffers}=process.memoryUsage()
  return {rssBytes:rss,mainHeapBytes:heapUsed,mainExternalBytes:external,mainArrayBufferBytes:arrayBuffers}
}
async function measure(fn){
  const start=now(), cpu=process.cpuUsage()
  let peak=process.memoryUsage.rss()
  const sampler=setInterval(()=>{peak=Math.max(peak,process.memoryUsage.rss())},200)
  try{await fn()}finally{clearInterval(sampler)}
  const {user,system}=process.cpuUsage(cpu)
  const wall=now()-start
  return {wallMs:round(wall),cpuUserMs:round(user/1000),cpuSystemMs:round(system/1000),
    cpuPercentOfOneCore:round((user+system)/(10*wall)),
    peakSampledRSSBytes:Math.max(peak,process.memoryUsage.rss()),end:host()}
}
async function sh(vm,script,args=[]){
  const r=await vm.exec('/run/busybox',['sh','-eu','-c',script,'footprint',...args],
    {signal:AbortSignal.timeout(45000),maxBuffer:64*1024})
  assert.equal(r.exitCode,0,r.stderr.slice(-500)||'guest command failed '+r.signal)
  return r.stdout.trim()
}
async function boot(id){
  const start=now()
  const vm=await createKernel(config)
  vms.push(vm)
  const shellMs=round(now()-start)
  assert.equal(vm.stats().network,false)
  assert.equal(vm.stats().diskBytes,0)
  // A returned VM confirms a shell only. Query the window manager until a
  // real terminal is mapped. No browser pixels or GPU output are measured.
  let probes=0,window
  while(now()-start<60000){
    await delay(400)
    const json=await sh(vm,'DISPLAY=:0 bspc query -T -n focused 2>/dev/null || :')
    probes++
    if(json){
      const tree=JSON.parse(json)
      if(tree.client?.className==='XTerm' && tree.client.shown && !tree.hidden){
        window=tree.client.tiledRectangle
        break
      }
    }
  }
  assert.ok(window?.width>0 && window?.height>0,'XTerm did not map')
  const terminalMs=round(now()-start)
  const info=await sh(vm,`
    test -S /tmp/.X11-unix/X0
    test ! -e /root/work/footprint-id
    test ! -e /tmp/footprint-id
    echo "$1" >/root/work/footprint-id
    echo "$1" >/tmp/footprint-id
    /run/busybox uname -srm
    /run/busybox cat /proc/uptime
    /run/busybox awk '/^(MemTotal|MemAvailable|MemFree|Cached|Shmem|Slab):/{print $1, $2}' /proc/meminfo
  `,[id])
  const [linux,uptime,...mem]=info.split('\n')
  assert.match(linux,/^Linux /)
  const memKiB=Object.fromEntries(mem.map(line=>line.split(': ')).map(([k,v])=>[k,Number(v)]))
  assert.ok(memKiB.MemTotal>0&&memKiB.MemAvailable>0)
  return {id,shellMs,terminalMs,probes,window,linux,guestUptimeSeconds:Number(uptime.split(' ')[0]),memKiB}
}
async function checkGuests(){
  // The same two paths are owned by different guests, including one on
  // tmpfs and one on the writable overlay. Check after both writes.
  const timings=[]
  const cpu=await measure(()=>Promise.all(vms.map(async(vm,i)=>{
    const start=now()
    const result=await sh(vm,`
      read -r owner </root/work/footprint-id
      read -r tmp </tmp/footprint-id
      test "$owner" = "$1"
      test "$tmp" = "$1"
      export DISPLAY=:0
      bspc query -T -n focused
      /run/busybox awk 'BEGIN {for(i=1;i<=10000;i++) total+=i; print total}'
    `,['guest-'+(i+1)])
    const [json,sum]=result.split('\n')
    assert.equal(JSON.parse(json).client.className,'XTerm')
    assert.equal(Number(sum),50005000)
    timings[i]=round(now()-start)
  })))
  return {sessions:vms.length,commandMs:timings,...cpu}
}
async function idle(){
  await delay(settleMs)
  const start=host()
  const interval=await measure(()=>delay(idleMs))
  return {sessions:vms.length,start,...interval,
    rssAboveBaselineBytes:interval.end.rssBytes-report.baseline.rssBytes,
    guestStats:vms.map(vm=>vm.stats())}
}

try{
  report.baseline=host()
  for(let n=1;n<=sessions;n++){
    console.error('Booting isolated desktop',n)
    let guest
    const usage=await measure(async()=>{guest=await boot('guest-'+n)})
    report.guests.push({...guest,usage})
    report.workload.push(await checkGuests())
    report.idle.push(await idle())
    // Liveness after idle guards against treating a crashed VM as quiet.
    report.workload.push(await checkGuests())
    console.error('Idle',n,'guests',report.idle.at(-1).end.rssBytes,'RSS bytes',
      report.idle.at(-1).cpuPercentOfOneCore,'% of one core')
  }
  if(sessions===2){
    report.isolation={privateOverlay:true,privateTmpfs:true}
    await vms.pop().stop()
    report.survivingGuest=await checkGuests()
  }
  report.passed=true
}catch(error){
  report.error=String(error.message).slice(-500)
  process.exitCode=1
}finally{
  await Promise.all(vms.map(vm=>vm.stop()))
  await delay(500)
  report.afterShutdown=host()
  console.log(JSON.stringify(report,null,2))
}
