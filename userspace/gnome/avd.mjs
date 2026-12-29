// Observe an already open Kiln page on an explicitly selected Android emulator.
import {execFileSync} from 'node:child_process'
import {mkdirSync,writeFileSync} from 'node:fs'
import {chromium} from '../../web/node_modules/playwright/index.mjs'

const serial=process.env.ANDROID_SERIAL
if(!/^emulator-\d+$/.test(serial))throw Error('Set ANDROID_SERIAL to the test AVD')
const expected=new URL(process.env.KILN_URL)
const dir=process.env.KILN_EVIDENCE||'build/gnome-avd'
mkdirSync(dir,{recursive:true})
const adb=(...args)=>execFileSync('adb',['-s',serial,...args],{timeout:10000,maxBuffer:12<<20})
const port=adb('forward','tcp:0','localabstract:chrome_devtools_remote').toString().trim()
try{
  const browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:10000})
  const page=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url()===expected.href)
  if(!page)throw Error('Open the exact KILN_URL in the test browser first')
  let crashed=false
  page.on('crash',()=>{crashed=true})
  page.on('pageerror',e=>console.error(e.message))
  const start=Date.now()
  let last=''
  while(Date.now()-start<600000){
    if(crashed||page.isClosed()||page.url()!==expected.href)throw Error('Test page crashed, closed or navigated')
    const state=await page.evaluate(()=>{
      const label=s=>document.querySelector(s)?.textContent
      const canvas=document.querySelector('#gnomeOutput')
      return {visibility:document.visibilityState,lanes:JSON.parse(document.querySelector('#memory')?.dataset.lanes||'null'),elapsedMs:Math.round(performance.now()),status:label('#status'),graphics:label('#gpuStatus'),
        message:label('#qtDetail'),guest:label('#memory'),frames:Number(canvas?.dataset.frames||0),
        visible:!!canvas?.getClientRects().length}
    })
    const processes=adb('shell','ps -Ao PID,RSS,NAME').toString().trim().split('\n')
    const renderers=processes.filter(line=>/^(org.chromium.chrome|com.android.chrome):sandboxed/.test(line.trim().split(/\s+/)[2]))
      .map(line=>line.trim().split(/\s+/).slice(0,2).map(Number))
    console.log(JSON.stringify({...state,renderers}))
    const phase=[state.status,state.graphics,state.message,state.frames>=2].join('/')
    if(phase!==last){
      // Never capture another app if this emulator is brought to the background.
      if(await page.evaluate(()=>document.visibilityState==='visible'))
        await page.screenshot({path:dir+'/'+state.elapsedMs+'.png',timeout:5000})
      last=phase
    }
    if(state.status==='Failed'||state.graphics==='WebGL 2 failed')throw Error('Guest or graphics failed')
    if(state.visible&&state.frames>=2)break
    await page.waitForTimeout(5000)
  }
  if(Date.now()-start>=600000)throw Error('Desktop observation timed out')
  if(process.env.KILN_AVD_FILES==='1'){
    if(!await page.evaluate(()=>document.visibilityState==='visible'))throw Error('Test tab is hidden')
    const {exerciseFiles}=await import('./files-workload.mjs')
    const results=await exerciseFiles(page,dir)
    console.log(JSON.stringify({results}))
    if(results.some(r=>r.open>=2000||r.close>=1000))throw Error('Files latency exceeded the engineering targets')
  }
}catch(error){
  console.error(error.message)
  process.exitCode=1
}finally{
  adb('forward','--remove','tcp:'+port)
  // Disconnect the observer without closing the emulator's browser.
  process.exit(process.exitCode??0)
}
