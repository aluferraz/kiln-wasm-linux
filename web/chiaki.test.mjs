import {chromium} from 'playwright'
import assert from 'node:assert/strict'
const browser=await chromium.launch({channel:'chrome'})
try {
  const page=await browser.newPage()
  page.on('pageerror',e=>console.error(e.message.slice(0,200)))
  page.on('console',m=>{if(m.type()==='error') console.error(m.text().slice(0,200))})
  const sockets=[],requests=[]
  page.on('websocket',ws=>sockets.push(ws.url()))
  page.on('request',req=>{if(new URL(req.url()).pathname.startsWith('/kiln/'))requests.push(req.url())})
  await page.goto(new URL('/chiaki.html',process.env.KILN_URL).href)
  const status=page.locator('#status')
  await page.waitForFunction(()=>!document.querySelector('#status').textContent.startsWith('Loading'))
  console.log(await status.textContent())
  assert.match(await status.innerText(),/installed Kiln app/)
  assert.ok(await page.locator('#discover').isDisabled())
  assert.deepEqual(sockets,[])
  assert.deepEqual(requests,[])
}finally{await browser.close()}
