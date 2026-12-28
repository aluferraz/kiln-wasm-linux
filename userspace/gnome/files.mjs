// Browser acceptance test. Neither a process listing nor an EGL test image
// counts as a window. Wait for real Mutter signals and compositor updates.
import {chromium} from '../../web/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
const output=process.env.KILN_EVIDENCE||'build/gnome-files'
await mkdir(output,{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
try{
  const p=await browser.newPage({viewport:{width:1420,height:910}})
  const url=new URL('/?distro=ubuntu-iso&data=0&net=0',process.env.KILN_URL||'http://127.0.0.1:4173/')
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
  console.log('shell ms',elapsed())
  assert.equal(await p.locator('#isoFile').isVisible(),false)
  const next=async (frames,timeout)=>p.waitForFunction(before=>
    Number(document.querySelector('#gnomeOutput').dataset.frames)>before,frames,{timeout})
  await next(1,720000)
  const panel=elapsed()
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
    const start=elapsed()
    await p.locator('#appList button').filter({hasText:'Files · Nautilus'}).click()
    await lifecycle('shown',300000)
    const open=elapsed()-start
    console.log('shown ms',open,await state())
    await capture('files-'+i)
    const closeStart=elapsed()
    await display.focus()
    await p.keyboard.press('Control+w')
    await lifecycle('closed',120000)
    const close=elapsed()-closeStart
    await capture('closed-'+i)
    console.log('closed ms',close,await state())
    results.push({open,close})
  }
  console.log({panel,results,errors})
  assert.deepEqual(errors,[])
  assert.ok(panel<30000,'Startup exceeded the 30 second engineering target')
  assert.ok(results.every(({open,close})=>open<2000&&close<1000),'Files latency exceeded the engineering targets')
}finally{await browser.close()}
