// Browser integration using the same public kernel assets as the desktop.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'

const base=new URL(process.env.KILN_URL||'http://127.0.0.1:4173/')
const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage()
  await page.route('**/fork-check.html',route=>route.fulfill({
    contentType:'text/html',body:'<!doctype html><title>Fork checks</title>',
    headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}
  }))
  await page.goto(new URL('fork-check.html',base).href)
  const results=await page.evaluate(async()=>{
    const {createKernel}=await import('./kernel.js')
    const vm=await createKernel({profile:'base',memoryMiB:768,cpus:2})
    try{
      const checks=[]
      for(const name of ['threads','fork','mmcheck','share']){
        const start=performance.now()
        const result=await vm.exec('/opt/arm64/'+name,[],{signal:AbortSignal.timeout(60000)})
        checks.push({name,ms:Math.round(performance.now()-start),...result})
      }
      return checks
    }finally{await vm.stop()}
  })
  console.log(results)
  for(const r of results)assert.equal(r.exitCode,0,r.stderr)
  assert.match(results[1].stdout,/worker fork, staged I\/O, allocator, futex, TLS, child pthread and exec passed/)
}finally{await browser.close()}
