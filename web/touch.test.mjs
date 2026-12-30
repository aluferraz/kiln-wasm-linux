import {chromium} from 'playwright'
import {mkdir,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const output=process.env.KILN_EVIDENCE||'build/touch/acceptance'
await mkdir(output,{recursive:true})
const url=new URL('/?distro=ubuntu-touch',process.env.KILN_URL||'http://127.0.0.1:4173/')
if(process.env.KILN_TEMPORARY==='1'){url.searchParams.set('net','0');url.searchParams.set('data','0')}
const avd=process.env.KILN_AVD_PORT
if(avd&&!/^[0-9]{4,5}$/.test(avd))throw Error('Expected a local forwarded Chrome port')
const browser=avd?await chromium.connectOverCDP('http://127.0.0.1:'+avd):await chromium.launch({channel:'chrome'})
const measurements={errors:[]}
try{
  const page=avd?browser.contexts()[0].pages().find(p=>p.url()==='about:blank'||p.url()===url.href):await browser.newPage({viewport:{width:412,height:888},hasTouch:true,isMobile:true})
  if(!page)throw Error('A dedicated AVD tab is required')
  const cdp=avd?await page.context().newCDPSession(page):null
  if(process.env.KILN_DISK_PROFILE==='1')await page.addInitScript(()=>{
    const seen=new Set()
    globalThis.__kilnBlockRead=(offset,n)=>{
      for(let i=Math.floor(offset/4096);i<Math.ceil((offset+n)/4096);i++)seen.add(i)
    }
    globalThis.diskOrder=()=>[...seen]
  })
  let requests=0,bytes=0
  const unique=new Map()
  const display=page.locator('#touchOutput')
  page.on('response',res=>{
    if(!res.url().includes('/chunks/'))return
    const n=Number(res.headers()['content-length'])||0
    requests++;bytes+=n
    unique.set(res.url(),n)
  })
  page.on('console',m=>{if(m.text().includes('Lomiri'))console.log(elapsed(),m.text().slice(0,180))})
  page.on('pageerror',e=>measurements.errors.push(e.message))
  const t=performance.now(),elapsed=()=>Math.round(performance.now()-t)
  const capture=async label=>{
    const snap={ms:elapsed(),requests,bytes,unique:unique.size,uniqueBytes:[...unique.values()].reduce((x,y)=>x+y,0),
      ...await display.evaluate(c=>({...c.dataset}))}
    measurements[label]=snap
    console.log(label,JSON.stringify(snap))
    if(process.env.KILN_DISK_PROFILE==='1'){
      const pages=await page.evaluate(()=>globalThis.diskOrder())
      await writeFile(output+'/'+label+'-reads.json',JSON.stringify(pages))
    }
    await writeFile(output+'/results.json',JSON.stringify(measurements,null,2)+'\n')
    if(snap.frames){
      const png=await display.evaluate(c=>c.toDataURL().split(',')[1])
      await writeFile(output+'/'+label+'.png',Buffer.from(png,'base64'))
    }
  }
  const tap=async(x,y)=>{
    const b=await display.boundingBox()
    const s=Math.min(b.width/360,b.height/720)
    const pt={x:b.x+b.width/2+(x-180)*s,y:b.y+b.height/2+(y-360)*s}
    if(cdp){
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[pt]})
      await page.waitForTimeout(80)
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    }else await page.touchscreen.tap(pt.x,pt.y)
  }
  const changed=async(frame,test,timeout=60000)=>page.waitForFunction(({frame,test})=>{
    const canvas=document.querySelector('#touchOutput')
    if(Number(canvas.dataset.frames||0)<=frame)return false
    const ctx=canvas.getContext('2d')
    const pixels=ctx.getImageData(0,0,360,720).data
    let bright=0,suru=0,wallpaper=0,orange=0,ink=0
    for(let i=0;i<pixels.length;i+=16){
      const x=(i>>2)%360
      if(x<56&&pixels[i+1]>145&&pixels[i+2]>125&&pixels[i]<136)suru++
      if(x>60&&pixels[i]>60&&pixels[i]>pixels[i+1]*1.7&&pixels[i+2]>35)wallpaper++
      if(x>150&&i>pixels.length/2&&pixels[i]>190&&pixels[i+1]>40&&pixels[i+1]<130&&pixels[i+2]<90)orange++
      if(x>60&&i>pixels.length/2&&pixels[i]<80&&pixels[i+1]<80&&pixels[i+2]<80)ink++
      if(x>60&&pixels[i]>195&&pixels[i+1]>195&&pixels[i+2]>195)bright++
    }
    return test==='home'?wallpaper>8000&&suru>12:test==='app'?bright>5000&&orange>200&&ink>40&&Number(canvas.dataset.appDraws)>0:true
  },{frame,test},{timeout,polling:100})
  await page.goto(url.href,{waitUntil:'domcontentloaded'})
  if(avd)page.setDefaultTimeout(180000)
  await page.locator('#stop:enabled').waitFor({timeout:90000})
  await capture('kernel')
  try{
    await changed(0,'home',avd?450000:180000)
    await capture('home')
    assert.ok(measurements.home.renderer&&!/SwiftShader|software|llvmpipe/i.test(measurements.home.renderer))
    await page.screenshot({path:output+'/phone.png'})
    if(process.env.KILN_SHELL_ONLY!=='1'){
      await page.waitForTimeout(900)
      const frame=Number(measurements.home.frames)
      const start=elapsed()
      if(avd||process.env.KILN_USE_DOCK==='1')await tap(32,572)
      else{
        await page.locator('#apps').tap()
        await page.locator('#appList button').filter({hasText:'Calculator'}).first().tap()
      }
      await changed(frame,'app',180000)
      measurements.openMs=elapsed()-start
      await capture('calculator')
      await page.waitForTimeout(2000)
      await capture('settled')
      // A compositor repaint can arrive before a digit appears. Wait
      // for dark text in the blank result area, excluding the caret.
      const before=measurements.settled.frames
      const press=elapsed()
      await tap(45,480)
      await page.waitForFunction(frame=>{
        const c=document.querySelector('#touchOutput')
        if(Number(c.dataset.frames)<=Number(frame))return false
        const d=c.getContext('2d').getImageData(294,365,36,51).data
        let ink=0
        for(let i=0;i<d.length;i+=4)if(d[i]<80&&d[i+1]<80&&d[i+2]<80)ink++
        return ink>20
      },before,{timeout:60000,polling:50})
      measurements.firstTapMs=elapsed()-press
      await page.waitForTimeout(700)
      await capture('key')
      await page.waitForTimeout(1200)
      await capture('keySettled')
      for(const [x,y] of [[312,603],[136,605],[275,667]]){
        await tap(x,y)
        await page.waitForTimeout(avd?1600:700)
      }
      await page.waitForTimeout(avd?8000:4500)
      await capture('result')
    }
    assert.deepEqual(measurements.errors,[])
  }catch(error){
    await capture('failure')
    await page.screenshot({path:output+'/diagnostic.png'})
    if(await page.locator('#hidePreview').isVisible())await page.locator('#hidePreview').click()
    await page.locator('#terminal').click()
    await page.keyboard.type('/run/busybox tail -5 /run/desktop.log; /run/busybox tail -10 /run/touch-apps.log; /run/busybox ps|/run/busybox tail -5')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(2500)
    console.log(await page.locator('#terminal .xterm-rows').innerText())
    throw error
  }
}finally{await browser.close()}
