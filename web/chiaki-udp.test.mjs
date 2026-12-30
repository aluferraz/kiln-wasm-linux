// A guest broadcast must stay on the synthetic NIC. The static browser
// client must never contact a console list or open a relay.
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
const browser=await chromium.launch({channel:'chrome'})
try {
  const page=await browser.newPage()
  const unexpected=[]
  page.on('websocket',ws=>unexpected.push(ws.url()))
  page.on('request',req=>{
    const url=new URL(req.url())
    if(url.pathname.startsWith('/kiln/'))unexpected.push(url.pathname)
  })
  await page.goto(new URL('/chiaki.html',process.env.KILN_URL).href)
  const result=await page.evaluate(async()=>{
    const {createKernel}=await import('/kernel.js')
    const vm=await createKernel({profile:'chiaki',network:true,cpus:2,memoryMiB:2048})
    try {
      const start=performance.now()
      const {stdout,stderr,exitCode}=await vm.exec('/opt/chiaki/usr/bin/chiaki-cli',
        ['discover','--host=255.255.255.255','--timeout=6'],{signal:AbortSignal.timeout(60000)})
      const output=stdout+stderr
      return {network:vm.stats().network,exitCode,elapsedMs:Math.round(performance.now()-start),
        model:output.match(/Host Type:\s*(PS[45])/i)?.[1],
        state:output.match(/State:\s*(Standby|Ready)/i)?.[1],
        timeout:output.includes('timed out'),sendFailed:output.includes('Failed to send')}
    } finally { await vm.stop() }
  })
  console.log(result)
  assert.equal(result.network,'fetch')
  assert.equal(result.model,undefined)
  assert.ok(result.timeout || result.sendFailed,'Expected an isolated UDP discovery failure')
  assert.deepEqual(unexpected,[])
} finally {await browser.close()}
