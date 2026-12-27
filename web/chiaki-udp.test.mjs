// Opt-in live discovery against the authenticated relay's named consoles.
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
const browser=await chromium.launch({channel:'chrome'})
try {
  const page=await browser.newPage()
  page.on('websocket', ws=>ws.on('framesent',({payload})=>{
    if(typeof payload==='string' && payload.startsWith('{')) {
      const {op,port}=JSON.parse(payload)
      console.log(op,port||'')
    }
  }))
  await page.goto(new URL('/healthz',process.env.KILN_URL).href)
  const result=await page.evaluate(async()=>{
    const {createKernel}=await import('/kernel.js')
    const vm=await createKernel({profile:'chiaki',network:true,cpus:2,memoryMiB:2048})
    try {
      const start=performance.now()
      const {stdout,stderr,exitCode}=await vm.exec('/opt/chiaki/usr/bin/chiaki-cli',
        ['discover','--host=255.255.255.255','--timeout=6'],{signal:AbortSignal.timeout(60000)})
      const output=stdout+stderr
      return {exitCode,elapsedMs:Math.round(performance.now()-start),
        model:output.match(/Host Type:\s*(PS[45])/i)?.[1],
        state:output.match(/State:\s*(Standby|Ready)/i)?.[1],
        timeout:output.includes('timed out'),sendFailed:output.includes('Failed to send')}
    } finally { await vm.stop() }
  })
  console.log(result)
  assert.equal(result.exitCode,0)
  assert.ok(result.model)
} finally {await browser.close()}
