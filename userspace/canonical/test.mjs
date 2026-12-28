import {chromium} from '../../web/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'

// Never run commands against a user's real disk. A fresh context owns the
// test overlay and drops it on exit. The ISO remains a read-only File.
const image=resolve(process.env.KILN_ISO||'build/canonical/ubuntu-26.10-desktop-arm64.iso')
const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage()
  const url=new URL('/?distro=ubuntu-iso&net=0&cpus=2',process.env.KILN_URL||'http://127.0.0.1:4173/')
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const terminal=page.locator('#terminal .xterm-rows')
  const input=page.locator('#isoFile')
  await page.goto(url.href)
  await input.setInputFiles({name:'invalid.iso',mimeType:'application/octet-stream',buffer:Buffer.alloc(2048)})
  await page.locator('#status').getByText('Failed',{exact:true}).waitFor()
  await page.locator('#restart').click()
  await input.waitFor({state:'visible'})
  for(let pass=0;pass<2;pass++){
    if(pass)await page.reload()
    await input.setInputFiles(image)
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
  assert.deepEqual(errors,[])
}finally{await browser.close()}
