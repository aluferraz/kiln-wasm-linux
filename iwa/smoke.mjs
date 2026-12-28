// Install the actual signed artifact in a throwaway Chrome profile.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const dir = fileURLToPath(new URL('../build/iwa/',import.meta.url))
const {id,start} = JSON.parse(readFileSync(dir+'app.json'))
const manifestId = 'isolated-app://'+id+'/'

const host = process.env.KILN_IWA_DISCOVER
let discovery, requests = 0
const ctx = await chromium.launchPersistentContext('', {
  channel:'chrome', headless:true, viewport:{width:1600,height:1000},
  args:['--enable-features=IsolatedWebApps,IsolatedWebAppDevMode',
        '--install-isolated-web-app-from-file='+dir+'kiln.swbn','--enable-logging=stderr']
})
const cdp = await ctx.browser().newBrowserCDPSession()
try {
  ctx.on('weberror',error=>console.error(error.error().message.slice(0,200)))
  ctx.on('requestfailed',r=>console.warn(r.url(),r.failure()))
  ctx.on('console',m=>{if (m.type()==='error') console.error(m.text().slice(0,250))})
  const deadline = Date.now()+60000
  for (;;) {
    try { await cdp.send('PWA.launch',{manifestId}); break }
    catch (e) {
      if (Date.now()>deadline) throw e
      await delay(500)
    }
  }
  const page = ctx.pages().find(p=>p.url().startsWith(manifestId)) ??
    ctx.pages().find(p=>p!==ctx.pages()[0]) ?? await ctx.waitForEvent('page')
  await page.waitForURL(manifestId.slice(0,-1)+start)
  assert(await page.evaluate(()=>crossOriginIsolated))
  console.log(ctx.browser().version(),page.url())
  assert.equal(await page.evaluate(()=>location.protocol),'isolated-app:')
  let webSockets=0
  page.on('websocket',()=>webSockets++)
  if (host) {
    const client = await ctx.newCDPSession(page)
    await client.send('Network.enable',{reportDirectSocketTraffic:true})
    client.on('Network.directUDPSocketChunkSent',({message})=>{
      if (Buffer.from(message.data,'base64').toString().startsWith('SRCH ')) requests++
    })
    client.on('Network.directUDPSocketChunkReceived',({message})=>{
      const state = Buffer.from(message.data,'base64').toString().match(/^HTTP\/1\.1 (200|620)\b/)
      if (state) discovery = state[1]==='200' ? 'Ready' : 'Standby'
    })
    await cdp.send('Browser.setPermission',{
      permission:{name:'local-network'},setting:'granted',origin:manifestId
    })
    await page.locator('#directIP').fill(host)
    await page.locator('#directSetup button[type=submit]').click()
  } else await page.locator('#directSkip').click()
  const boot = Date.now()
  await page.locator('#stop:enabled').waitFor({timeout:120000})
  console.log('Boot ms',Date.now()-boot)
  const canvas = page.locator('#qtOutput')
  await canvas.waitFor({state:'visible',timeout:180000})
  await page.waitForFunction(()=>{
    const ctx = new OffscreenCanvas(200,55).getContext('2d')
    ctx.drawImage(document.querySelector('#qtOutput'),-915,-12)
    const pixels = ctx.getImageData(0,0,200,55).data
    let ink = 0
    for (let i=0;i<pixels.length;i+=4)
      if (pixels[i]>190 && pixels[i+1]>190 && pixels[i+2]>190) ink++
    return ink>100
  },null,{timeout:60000,polling:250})
  if (host) {
    for (let i=0; i<30 && !discovery; i++) await delay(1000)
    console.log('Discovery',requests,discovery)
    assert(requests>0 && discovery)
  } else await canvas.screenshot({path:dir+'toolbar.png'})
  assert.equal(webSockets,0)
  console.log('Qt toolbar ms',Date.now()-boot)
} catch (error) {
  if (!host) for (const p of ctx.pages()) console.error(await p.locator('body').innerText({timeout:2000}).then(t=>t.slice(0,500)).catch(()=>p.url()))
  throw error
} finally {
  try { await cdp.send('PWA.uninstall',{manifestId}) }
  finally { await ctx.close() }
}
