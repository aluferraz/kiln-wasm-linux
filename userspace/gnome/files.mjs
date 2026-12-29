import {capture as captureTrace} from '../../tools/trace-client.mjs'
import {verifyManaged} from '../gdm/observe.mjs'
// Browser acceptance test. Neither a process listing nor an EGL test image
// counts as a window. Wait for real Mutter signals and compositor updates.
import {chromium} from '../../web/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
const output=process.env.KILN_EVIDENCE||'build/gnome-files'
await mkdir(output,{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
let trace,stopCPU
try{
  const mobile=process.env.KILN_MOBILE==='1'
  const p=await browser.newPage(mobile?
    {viewport:{width:394,height:760},isMobile:true,hasTouch:true,deviceScaleFactor:1.5}:
    {viewport:{width:1420,height:910}})
  await p.addInitScript(()=>{globalThis.__kilnBenchmark=true})
  if(process.env.KILN_TRACE==='1')trace=await captureTrace(p,output)
  if(process.env.KILN_CPU_PROFILE==='1')stopCPU=await (await import('../../tools/cpu-profile.mjs')).profileCPU(browser,output)
  const url=new URL(process.env.KILN_DEFAULTS==='1'?'/?distro=ubuntu-iso':'/?distro=ubuntu-iso&data=0&net=0',process.env.KILN_URL||'http://127.0.0.1:4173/')
  if(process.env.KILN_GDM==='1')url.searchParams.set('gdm','1')
  if(process.env.KILN_CPUS)url.searchParams.set('cpus',process.env.KILN_CPUS)
  const t=Date.now(),errors=[]
  const elapsed=()=>Date.now()-t
  p.on('pageerror',e=>errors.push(e.message))
  p.on('console',m=>{if(m.text().startsWith('Mutter'))console.log(elapsed(),m.text().slice(0,200))})
  const display=p.locator('#gnomeOutput')
  const state=()=>display.evaluate(c=>({...c.dataset}))
  const capture=async name=>display.screenshot({path:output+'/'+name+'.png'})
  await p.goto(url.href)
  await p.locator('#stop:enabled').waitFor({timeout:90000})
  console.log('shell ms',elapsed(),url.search,await p.locator('#network').inputValue())
  if(mobile){
    await p.screenshot({path:output+'/startup.png'})
    await p.evaluate(()=>{
      const update=()=>console.info('Mutter startup',document.querySelector('#qtDetail').textContent)
      new MutationObserver(update).observe(document.querySelector('#qtDetail'),{childList:true})
    })
  }
  assert.equal(await p.locator('#isoFile').isVisible(),false)
  const next=async (frames,timeout)=>p.waitForFunction(before=>
    Number(document.querySelector('#gnomeOutput').dataset.frames)>before,frames,{timeout})
  const bootLimit=Number(process.env.KILN_BOOT_LIMIT_MS||720000)
  if(!Number.isSafeInteger(bootLimit)||bootLimit<=0)throw Error('Invalid boot observation limit')
  // Reading xterm's DOM has no guest-side processes or commands.
  if(trace)await p.evaluate(()=>{
    const rows=document.querySelector('#terminal .xterm-rows')
    const patterns=[
      ['systemd-graphical',/Reached target graphical.target/],
      ['scheduler-stall',/rcu_sched.*(stall|starved)|rcu: INFO:/],
      ['watchdog',/watchdog.*timed out/i],
      ['kernel-panic',/Kernel panic/]
    ]
    new MutationObserver(()=>{
      const s=rows.textContent
      for(let i=patterns.length-1;i>=0;i--)if(patterns[i][1].test(s)){
        globalThis.__kilnTrace(patterns[i][0]);patterns.splice(i,1)
      }
    }).observe(rows,{subtree:true,childList:true,characterData:true})
  })
  await next(1,bootLimit)
  const panel=elapsed()
  trace?.mark('panel-visible')
  console.log('second frame ms',panel,await state())
  await capture('panel')
  // An update to the dock may precede the first frame showing Files.
  // Measure a central region clear of the top bar, dock and notifications.
  // Use the session's own pixels, independent of the theme and wallpaper.
  await display.evaluate(canvas=>{
    const ctx=canvas.getContext('2d')
    const sample=()=>ctx.getImageData(352,288,320,224).data
    const base=sample()
    let last,ratio
    window.filesPixelsChanged=frame=>{
      if(frame===last)return ratio
      last=frame
      const current=sample()
      let changed=0
      for(let i=0;i<base.length;i+=4){
        if(Math.abs(current[i]-base[i])+Math.abs(current[i+1]-base[i+1])+
          Math.abs(current[i+2]-base[i+2])>60)changed++
      }
      return ratio=changed*4/base.length
    }
  })
  const lifecycle=async (event,timeout)=>p.waitForFunction(name=>{
    const {files,windowFrame,frames}=document.querySelector('#gnomeOutput').dataset
    if(files!==name||Number(frames)<=Number(windowFrame))return false
    const change=window.filesPixelsChanged(frames)
    return name==='shown'?change>0.5:change<0.05
  },event,{timeout,polling:50})
  const results=[]
  for(let i=0;i<2;i++){
    await p.locator('#apps').click()
    trace?.mark('open-request',{cycle:i})
    const start=elapsed()
    await p.locator('#appList button').filter({hasText:'Files · Nautilus'}).click()
    await lifecycle('shown',300000)
    const open=elapsed()-start
    trace?.mark('open-visible',{cycle:i,durationMs:open})
    const gtk=await state()
    assert.ok(gtk.gtkRenderer&&Number(gtk.gtkDraws)>0,'GTK did not submit a hardware frame')
    console.log('shown ms',open,await state())
    await capture('files-'+i)
    // Capture subsequent redraws separately. A mapped window can still
    // contain an empty view while GIO enumerates the home directory.
    if(process.env.KILN_CONTENT==='1'){
      const deadline=Date.now()+30000
      let f=Number(gtk.frames)
      for(let j=0;j<6 && Date.now()<deadline;j++){
        try{await next(f,Math.max(1,deadline-Date.now()))}
        catch(e){if(e.name==='TimeoutError')break;throw e}
        f=Number((await state()).frames)
        await capture('content-'+i+'-'+(elapsed()-start)+'ms')
      }
    }
    trace?.mark('close-request',{cycle:i})
    const closeStart=elapsed()
    await display.focus()
    await p.keyboard.press('Control+w')
    await lifecycle('closed',120000)
    const close=elapsed()-closeStart
    trace?.mark('close-visible',{cycle:i,durationMs:close})
    await capture('closed-'+i)
    console.log('closed ms',close,await state())
    results.push({open,close})
  }
  console.log({panel,results,errors})
  trace?.mark('timing-end')
  // Give the post-run serial probe enough columns for its encoded lines.
  if(mobile)await p.setViewportSize({width:1420,height:910})
  if(process.env.KILN_GDM==='1')console.log('Managed session',await verifyManaged(p,240000))
  assert.deepEqual(errors,[])
  assert.ok(panel<30000,'Startup exceeded the 30 second engineering target')
  assert.ok(results.every(({open,close})=>open<2000&&close<1000),'Files latency exceeded the engineering targets')
}catch(error){
  trace?.mark('benchmark-failed',{type:error.name})
  throw error
}finally{
  try{await trace?.finish();await stopCPU?.()}finally{await browser.close()}
}
