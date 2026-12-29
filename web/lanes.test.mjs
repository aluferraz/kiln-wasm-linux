// Force all non-idle tasks onto a single worker. A blocking futex, join or
// exec handoff would prevent its own waker from starting.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
const browser=await chromium.launch({channel:'chrome'})
const timeout=setTimeout(()=>browser.close(),90000)
try{
  const base=process.env.KILN_URL||'http://127.0.0.1:4173/'
  for(const [cpus,lanes] of [[1,1],[2,2],[2,0]]){
    const p=await browser.newPage()
    await p.route('**/lane-test.html*',r=>r.fulfill({
      contentType:'text/html',body:'<!doctype html><title>Worker tests</title>',
      headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}
    }))
    await p.goto(new URL('lane-test.html?lanes='+lanes,base).href)
    const result=await p.evaluate(async cpus=>{
      const {createKernel}=await import('./kernel.js')
      const vm=await createKernel({profile:'base',memoryMiB:512,cpus})
      try{
        const run=(name,args=[])=>vm.exec(name,args,{signal:AbortSignal.timeout(30000)})
        const outputs=await Promise.all(Array.from({length:8},(_,i)=>
          run('/bin/sh',['-c','sleep 0.1 & p=$!; wait "$p"; printf %s "$1"','test',String(i)])))
        for(const test of ['threads','fork','mmcheck','share'])
          outputs.push(await run('/opt/arm64/'+test))
        return {outputs,stats:vm.stats().lanes}
      }finally{await vm.stop()}
    },cpus)
    const {outputs,stats}=result
    console.log({cpus,lanes,stats})
    for(const r of outputs)assert.equal(r.exitCode,0,r.stderr)
    assert.deepEqual(outputs.slice(0,8).map(x=>x.stdout),Array.from('01234567'))
    assert.match(outputs[8].stdout,/total=4000/)
    assert.match(outputs[9].stdout,/child pthread and exec passed/)
    assert.match(outputs[10].stdout,/fork isolation passed/)
    assert.match(outputs[11].stdout,/shared anonymous and file mappings passed/)
    assert.equal(stats.lanes,lanes)
    if(lanes){
      assert.equal(stats.workers,cpus+lanes)
      assert.ok(stats.peak>stats.workers*4)
      assert.ok(stats.hits>0)
    }
    await p.close()
  }
}finally{clearTimeout(timeout);await browser.close()}
