import {chromium} from 'playwright'
import assert from 'node:assert/strict'
const browser=await chromium.launch({channel:'chrome'})
try {
  const page=await browser.newPage()
  page.on('pageerror',e=>console.error(e.message.slice(0,200)))
  page.on('console',m=>{if(m.type()==='error') console.error(m.text().slice(0,200))})
  page.on('websocket',ws=>console.log('Relay connection',new URL(ws.url()).pathname))
  await page.goto(new URL('/chiaki.html',process.env.KILN_URL).href)
  const status=page.locator('#status')
  await page.waitForFunction(()=>!document.querySelector('#status').textContent.startsWith('Loading'))
  console.log(await status.textContent())
  const start=Date.now()
  await page.locator('#discover').click({timeout:5000})
  await page.waitForFunction(()=>!document.querySelector('#discover').disabled,null,{timeout:70000})
  const text=await status.textContent()
  console.log(text, Date.now()-start,'ms')
  assert.match(text,/PS5 (ready|standby)/)
  assert.equal(await page.locator('#play').isDisabled(),true)
} finally { await browser.close() }
