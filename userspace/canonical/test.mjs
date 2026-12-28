import {chromium} from '../../web/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'

// The temporary browser context owns the test overlay and drops it on exit.
const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage()
  const url=new URL('/?distro=ubuntu-iso&net=0&cpus=2',process.env.KILN_URL||'http://127.0.0.1:4173/')
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const terminal=page.locator('#terminal .xterm-rows')
  const input=page.locator('#isoFile')
  const chunks=new Set()
  let active=0,peak=0
  page.on('request',req=>{if(req.url().includes('/ubuntu/chunks/')){
    chunks.add(req.url());peak=Math.max(peak,++active)
  }})
  page.on('requestfinished',req=>{if(req.url().includes('/ubuntu/chunks/'))active--})
  await page.goto(url.href+'&media=local')
  await input.setInputFiles({name:'invalid.iso',mimeType:'application/octet-stream',buffer:Buffer.alloc(2048)})
  await page.locator('#status').getByText('Failed',{exact:true}).waitFor()
  await page.goto(url.href)
  for(let pass=0;pass<2;pass++){
    if(pass)await page.reload()
    assert.equal(await input.isVisible(),false)
    await page.locator('#stop:enabled').waitFor({timeout:60000})
    await page.locator('#terminal').click()
    const cmd=pass?'cat /home/ubuntu/kiln-test':'echo ISO_OVERLAY_OK >/home/ubuntu/kiln-test && sync && echo SAVED'
    await page.keyboard.type(cmd)
    await page.keyboard.press('Enter')
    const match=pass?'ISO_OVERLAY_OK':'SAVED'
    await page.waitForFunction(token=>document.querySelector('#terminal .xterm-rows').innerText.split('\n').some(x=>x.trim().replace(/^kiln# +/,'')===token),match,{timeout:45000})
      .catch(async e=>{console.error((await terminal.innerText()).slice(-600));throw e})
    console.log('Ubuntu ISO',match)
  }
  console.log({chunks:chunks.size,peak})
  assert.ok(chunks.size>0&&chunks.size<1941&&peak>1)
  assert.deepEqual(errors,[])
}finally{await browser.close()}
