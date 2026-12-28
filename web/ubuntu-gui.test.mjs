// Live browser exercise using a temporary filesystem and no shell fallback
// for GUI input. The X terminal writes proof that the serial terminal checks.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import {cpuCount} from './defaults.js'
const browser=await chromium.launch({channel:'chrome'})
try{
  const p=await browser.newPage({viewport:{width:1460,height:960}})
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  // WebGPU presentation discards its drawing buffer. Capture inside
  // submission in this test only, leaving the shipped renderer untouched.
  await p.addInitScript(()=>{
    const submit=GPUQueue.prototype.submit
    GPUQueue.prototype.submit=function(...args){
      const result=submit.apply(this,args)
      const canvas=document.querySelector('#ubuntuOutput')
      if(canvas && !canvas.hidden){
        const copy=window.lastDesktop??=new OffscreenCanvas(1024,640)
        copy.getContext('2d').drawImage(canvas,0,0)
      }
      return result
    }
  })
  const start=Date.now()
  const url=new URL('/?distro=ubuntu-gui&data=0',process.env.KILN_URL||'http://127.0.0.1:4173/')
  await p.goto(url.href)
  const n=cpuCount(null,await p.evaluate(()=>navigator.hardwareConcurrency))
  assert.equal(await p.inputValue('#cpus'),String(n))
  await p.locator('#stop:enabled').waitFor({timeout:90000})
  assert.equal(await p.inputValue('#network'),'internet')
  console.log('Shell ms',Date.now()-start,'CPUs',n)
  const screen=p.locator('#ubuntuOutput')
  const tty=p.locator('#terminal .xterm-rows')
  const command=async text=>{
    await p.locator('#terminal').click()
    await p.keyboard.type(text)
    await p.keyboard.press('Enter')
  }
  async function click(x,y){
    const r=await screen.boundingBox(),s=Math.min(r.width/1024,r.height/640)
    await p.mouse.click(r.x+r.width/2+(x-512)*s,r.y+r.height/2+(y-320)*s)
  }
  const pixels=(mode,timeout=90000)=>p.waitForFunction(mode=>{
    const canvas=window.lastDesktop
    if(!canvas)return false
    const ctx=new OffscreenCanvas(1024,640).getContext('2d',{willReadFrequently:true})
    ctx.drawImage(canvas,0,0)
    const b=ctx.getImageData(0,0,1024,640).data
    let purple=0,white=0,ink=0,toolbar=0
    for(let y=0;y<640;y+=2)for(let x=0;x<1024;x+=2){
      const i=4*(y*1024+x)
      if(b[i]===48 && b[i+1]===10 && b[i+2]===36)purple++
      if(b[i]>180&&b[i+1]>180&&b[i+2]>180){
        white++
        if(y>138&&y<177&&x>78&&x<540)ink++
        if(y<35&&x<185)toolbar++
      }
    }
    if(mode==='files')return white>35000
    return purple>18000 && ink>10 && toolbar>15
  },mode,{timeout,polling:200})
  await command('/run/busybox cat /sys/devices/system/cpu/online; /run/curl -fsS --max-time 25 https://example.com/ | /run/busybox grep -q "Example Domain" && echo net-$((6*7))')
  await pixels('terminal')
  console.log('Window manager + terminal ms',Date.now()-start)
  const stats=await screen.evaluate(c=>({...c.dataset}))
  console.log('GPU',stats)
  assert.ok(stats.adapter && +stats.frames>0 && +stats.windows>=3 && +stats.bytes>1024*640*4)
  await click(160,158)
  await p.keyboard.type('echo UbuntuX')
  await p.keyboard.press('Backspace')
  await p.keyboard.type(' | /run/busybox tr a-z A-Z > /tmp/kiln-gui')
  await p.keyboard.press('Enter')
  await p.keyboard.type('head -1 /etc/os-release')
  await p.keyboard.press('Enter')
  await p.waitForTimeout(4000)
  await screen.screenshot({path:'build/ubuntu-terminal.png'})
  await p.locator('#hidePreview').click()
  await command('/run/busybox cat /tmp/kiln-gui; /run/busybox head -1 /etc/os-release; /run/busybox tail -c 250 /run/kiln-x11/manager.log')
  await p.waitForTimeout(1200)
  const log=await tty.innerText()
  console.log(log.slice(-580))
  assert.ok(log.includes('net-42')&&log.includes('UBUNTU')&&!log.includes('UBUNTUX')&&log.includes('Ubuntu 26.10'))
  await p.locator('#showQt').click()
  const menuStart=Date.now()
  await click(25,18)
  await p.waitForFunction(()=>{
    const c=window.lastDesktop
    const ctx=new OffscreenCanvas(150,260).getContext('2d')
    ctx.drawImage(c,0,-40)
    const a=ctx.getImageData(0,0,150,260).data
    let n=0
    for(let i=0;i<a.length;i+=4)if(a[i]===41 && a[i+1]===39 && a[i+2]===46)n++
    return n>12000
  },null,{timeout:12000})
  console.log('Menu ms',Date.now()-menuStart)
  await screen.screenshot({path:'build/ubuntu-menu.png'})
  await p.keyboard.press('Escape')
  await p.waitForTimeout(500)
  const filesStart=Date.now()
  await click(98,18)
  await pixels('files')
  console.log('Files ms',Date.now()-filesStart)
  await p.waitForTimeout(4500)
  await screen.screenshot({path:'build/ubuntu-files.png'})
  const closeStart=Date.now()
  await click(1006,53)
  await pixels('terminal',20000)
  console.log('Close ms',Date.now()-closeStart)
  assert.deepEqual(errors,[])
}finally{await browser.close()}
