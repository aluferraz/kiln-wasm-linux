// Exercise the original QML menu in a fresh Linux guest. Never register a host.
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
const browser=await chromium.launch({channel:'chrome'})
try {
  const {gpu}=await (await browser.newBrowserCDPSession()).send('SystemInfo.getInfo')
  console.log('Graphics',gpu.devices[0].deviceString,gpu.featureStatus['2d_canvas'])
  if(process.env.KILN_REQUIRE_GPU==='1')assert.equal(gpu.featureStatus['2d_canvas'],'enabled')
  const page=await browser.newPage({viewport:{width:1600,height:1000}})
  page.on('pageerror',e=>console.error(e.message.slice(0,150)))
  const url = new URL(process.env.KILN_URL || 'http://127.0.0.1:4173/')
  url.search='distro=chiaki&cpus=2&mem=2048&data=0'
  const start=Date.now()
  await page.goto(url.href)
  const canvas=page.locator('#qtOutput')
  await page.locator('#stop:enabled').waitFor({timeout:120000})
  console.log('Boot ms',Date.now()-start)
  await canvas.waitFor({state:'visible',timeout:180000})
  // Count light text pixels in a copy so readbacks cannot demote the menu
  // canvas to a software rasterizer. Do not count window borders as content.
  const waitInk=(x,y,w,h,min)=>page.waitForFunction(({x,y,w,h,min})=>{
    const c=document.querySelector('#qtOutput')
    if(c.hidden)return false
    const ctx=new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true})
    ctx.drawImage(c,-x,-y)
    const pixels=ctx.getImageData(0,0,w,h).data
    let ink=0
    for(let i=0;i<pixels.length;i+=4)
      if(pixels[i]>190 && pixels[i+1]>190 && pixels[i+2]>190)ink++
    return ink>=min
  },{x,y,w,h,min},{timeout:45000,polling:150})
  await waitInk(915,12,200,55,100)
  console.log('Qt toolbar ms',Date.now()-start)
  await canvas.screenshot({path:'build/chiaki-desktop.png'})
  async function click(x,y){
    const r=await canvas.boundingBox(),s=Math.min(r.width/1280,r.height/800)
    await page.mouse.click(r.x+r.width/2+(x-640)*s,r.y+r.height/2+(y-400)*s)
  }
  const menu=Date.now()
  await click(1020,40)
  await waitInk(480,12,320,55,200)
  console.log('Manual host dialog ms',Date.now()-menu)
  await canvas.screenshot({path:'build/chiaki-dialog.png'})
  const typing=Date.now()
  await click(650,128)
  await page.keyboard.type('192.0.2.9')
  await waitInk(520,112,225,35,80)
  console.log('Form keyboard input ms',Date.now()-typing)
  await canvas.screenshot({path:'build/chiaki-typing.png'})
  const back=Date.now()
  await click(60,40)
  await waitInk(915,12,200,55,100)
  console.log('Return ms',Date.now()-back)
  await canvas.screenshot({path:'build/chiaki-return.png'})
} finally { await browser.close() }
