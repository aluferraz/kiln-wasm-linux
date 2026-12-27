import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {preview} from 'vite'

const external=process.env.KILN_URL
const server=external?null:await preview({root:import.meta.dirname,preview:{host:'127.0.0.1',port:0}})
let browser
try{
  browser=await chromium.launch(existsSync('/Applications/Google Chrome.app')?{channel:'chrome'}:{})
  const page=await browser.newPage({viewport:{width:1440,height:900}})
  page.on('dialog',d=>d.accept())
  page.on('pageerror',e=>console.error(e.message))
  page.on('console',m=>{if(m.type()==='error')console.error(m.text().slice(0,200))})
  await page.goto(external||server.resolvedUrls.local[0])
  const terminal=page.locator('.xterm-rows')
  async function wait(text) {
    try{ await terminal.getByText(text,{exact:false}).first().waitFor({state:'attached', timeout:20000}) }
    catch(e){console.log((await page.locator('body').innerText()).slice(-1300));throw e}
  }
  async function command(cmd,result){
    await page.locator('#terminal').click()
    await page.keyboard.type(cmd)
    await page.keyboard.press('Enter')
    await wait(result)
  }
  await wait('uid=0(root)')
  await command('webgpu info','isFallbackAdapter')
  const info=await terminal.innerText()
  console.log(info.slice(-270))
  if(process.env.REQUIRE_HARDWARE)assert.match(info.replace(/\s/g,''),/"isFallbackAdapter":false/)
  await command('webgpu matmul','19,22,43,50')
  await command(`echo '{"op":"add","a":[1,23],"b":[40,3]}'|webgpu run`,'41,26')
  await command('/opt/arm64/mmcheck','fork isolation passed')
  await page.getByText('webgpu demo',{exact:true}).click()
  await page.locator('#preview').waitFor()
  await page.waitForTimeout(400)
  const image=await page.locator('#gpuOutput').screenshot()
  assert.ok(image.length>5000,'GPU canvas appears blank')
  console.log('Guest WebGPU compute, page eviction, fork and renderer passed',image.length)
  if(process.env.SAVE_SCREEN)await page.screenshot({path:import.meta.dirname+'/../build/graphics.png'})
  await page.click('#hidePreview')
  await command('webgpu fb','Wrote 800x600 pixels')
  await page.locator('#scene').getByText('Linux framebuffer').waitFor()
  const fb=await page.locator('#gpuOutput').screenshot()
  assert.ok(fb.length>5000 && !fb.equals(image))
  console.log('Linux virtio-gpu /dev/fb0 scanout to WebGPU passed',fb.length)
  await page.click('#hidePreview')
  await page.selectOption('#profile','alpine')
  await page.locator('#stop:enabled').waitFor()
  await wait('uid=0(root)')
  await command('webgpu matmul','19,22,43,50')
  console.log('ARM64 distro guest WebGPU client passed')
} finally {
  await browser?.close()
  await server?.close()
}
