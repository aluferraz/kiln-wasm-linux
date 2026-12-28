// Inject same-size damage in the first object. Verify the browser fails
// closed after retries and never submits untrusted bytes for a boot.
import {chromium} from '../../web/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
const url=new URL('/?distro=ubuntu-iso&net=0&data=0',process.env.KILN_URL||'http://127.0.0.1:4173/')
const b=await chromium.launch({channel:'chrome'})
try{
  const page=await b.newPage()
  const manifest=await page.request.get(new URL('/ubuntu-26.10.json',url).href)
  assert.ok(manifest.ok())
  const item=(await manifest.json()).layers[0].parts[0]
  let requests=0
  await page.route('**/ubuntu/chunks/'+item.hash+'.bin',async route=>{
    requests++
    await route.fulfill({contentType:'application/octet-stream',body:Buffer.alloc(item.size)})
  })
  await page.goto(url.href)
  await page.locator('#status').getByText('Failed',{exact:true}).waitFor()
  // xterm renders on its next paint, after the status has changed.
  await page.waitForFunction(()=>document.querySelector('#terminal .xterm-rows').innerText.includes('Chunk checksum mismatch'))
  const consoleText=await page.locator('#terminal .xterm-rows').innerText()
  assert.match(consoleText,/Chunk checksum mismatch/)
  assert.doesNotMatch(consoleText,/KILN_READY/)
  assert.equal(requests,3)
  console.log('Rejected corrupted download after',requests,'attempts')
}finally{await b.close()}
