// Isolated desktop boot, hardware frames and input. No process probes while
// waiting for first paint. Window damage is sampled on GPU submission.
import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {chromium} from '../web/node_modules/playwright/index.mjs'

const dir=process.env.KILN_EVIDENCE??'build/kiln-desktop'
mkdirSync(dir,{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:1440,height:970}})
const url=new URL(process.env.KILN_URL||'http://127.0.0.1:4173/')
url.search='?distro=kiln-desktop&data=0&layout=wide'
const summary={version:browser.version(),timings:{}}
const clock=()=>Math.round(performance.now())
function record(label,start){
  summary.timings[label]=clock()-start
  console.log(label,summary.timings[label])
}
try{
  await page.addInitScript(()=>{
    globalThis.__kilnBenchmark=true
    performance.setResourceTimingBufferSize(6000)
    const submit=GPUQueue.prototype.submit
    const ctx=new OffscreenCanvas(1024,640).getContext('2d',{willReadFrequently:true})
    GPUQueue.prototype.submit=function(...args){
      const result=submit.apply(this,args)
      const c=document.querySelector('#ubuntuOutput')
      if(c?.width===1024){
        ctx.drawImage(c,0,0)
        const px=ctx.getImageData(0,0,1024,640).data
        const count=(left,top,w,h,test)=>{
          let n=0
          for(let y=top;y<top+h;y++)for(let x=left;x<left+w;x++){
            const at=4*(1024*y+x)
            if(test(px[at],px[at+1],px[at+2]))n++
          }
          return n
        }
        const heading=(r,g,b)=>r>180&&g>75&&g<185&&b<145
        const word=(r,g,b)=>r+g+b>350
        globalThis.fresh={
          first:count(30,80,120,22,heading),second:count(540,80,120,22,heading),
          // A Yazi session has a filled footer and column divider at right.
          footer:count(531,574,440,40,word),divider:count(555,95,400,340,word),
          seam:count(506,100,12,400,(r,g,b)=>r!==22||g!==27||b!==34)
        }
      }
      return result
    }
  })
  const start=clock()
  await page.goto(url.href)
  await page.waitForFunction(()=>globalThis.fresh?.first>40&&fresh.seam<200,null,{timeout:50000})
  record('launchToTextMs',start)
  const surface=page.locator('#ubuntuOutput')
  summary.bytesAtText=await page.evaluate(()=>performance.getEntriesByType('resource').reduce((s,r)=>s+r.encodedBodySize,0))
  summary.screen=await surface.evaluate(c=>({...c.dataset}))
  assert.equal(summary.screen.api,'WebGPU')
  await surface.screenshot({path:join(dir,'boot.png')})
  const stats=await page.evaluate(()=>__kilnTestVM.exec('/run/busybox',['free','-k']))
  summary.guestMemoryKiB=stats.stdout.trim()
  await surface.focus()
  const second=clock()
  await page.keyboard.press('Alt+Enter')
  await page.waitForFunction(()=>fresh.second>40&&fresh.seam>2000)
  record('newTerminalMs',second)
  const close=clock()
  await page.keyboard.press('Alt+q')
  await page.waitForFunction(()=>fresh.seam<200&&fresh.second===0)
  record('closeTerminalMs',close)
  const files=clock()
  await page.keyboard.press('Alt+f')
  await page.waitForFunction(()=>fresh.footer>80&&fresh.divider>180&&fresh.seam>2000)
  record('filesPaintMs',files)
  await surface.screenshot({path:join(dir,'files.png')})
  const other=clock()
  await page.keyboard.press('Alt+2')
  await page.waitForFunction(()=>fresh.first===0&&fresh.second===0&&fresh.footer<10)
  record('switchWorkspaceMs',other)
  await surface.screenshot({path:join(dir,'workspace.png')})
  await page.keyboard.press('Alt+1')
  await page.waitForFunction(()=>fresh.first>40&&fresh.footer>80)
  summary.passed=true
}finally{
  summary.lastPixels=await page.evaluate(()=>globalThis.fresh).catch(()=>null)
  if(!summary.passed)await page.screenshot({path:join(dir,'failure.png')}).catch(()=>{})
  writeFileSync(join(dir,'measurements.json'),JSON.stringify(summary,null,2)+'\n')
  await browser.close()
}
