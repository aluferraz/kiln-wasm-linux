// Run against a fresh tab. Keep registration and pairing outside this smoke test.
import {chromium} from 'playwright'
import {writeFile} from 'node:fs/promises'
const browser=await chromium.launch({channel:'chrome'})
try {
  const page=await browser.newPage({viewport:{width:1600,height:1000}})
  const url = new URL(process.env.KILN_URL || 'http://127.0.0.1:4173/')
  url.search='distro=chiaki&cpus=2&mem=2048&data=0'
  const start=Date.now()
  await page.goto(url.href)
  const tty=page.locator('#terminal .xterm-rows')
  const canvas=page.locator('#gpuOutput')
  await page.locator('#stop:enabled').waitFor({timeout:120000})
  console.log('Boot ms',Date.now()-start)
  for (;;) {
    if(Date.now()-start>1000000) throw Error('No detailed desktop frame within 1000 seconds')
    await page.waitForTimeout(5000)
    const log=await tty.innerText()
    if(log.includes('Machine failed')) throw Error(log.slice(-250))
    if(!await canvas.isVisible())continue
    const frame=await canvas.screenshot()
    // Window decorations alone can exceed 10 KiB. Check the client area.
    const box=await canvas.boundingBox()
    if(!box) continue
    const interior=await page.screenshot({clip:{
      x:box.x+box.width*.2,y:box.y+box.height*.2,
      width:box.width*.65,height:box.height*.65
    }})
    if(interior.length<5000)continue
    await writeFile('build/chiaki-desktop.png',frame)
    console.log('Detailed X11 frame ms',Date.now()-start)
    break
  }
} finally { await browser.close() }
