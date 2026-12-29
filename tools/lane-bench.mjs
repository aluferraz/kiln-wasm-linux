// Mac Chrome comparison with a fixed number of live Debian ARM64 processes.
// Both modes use the same runtime and browser assets. Only the pool changes.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {chromium} from '../web/node_modules/playwright/index.mjs'
import {renderers} from './renderer-memory.mjs'

const base=process.env.KILN_URL||'http://127.0.0.1:4173/'
const count=Number(process.env.KILN_CLIENTS||12)
assert.ok(Number.isSafeInteger(count)&&count>=2&&count<=32)
const rss=()=>renderers(execFileSync('/bin/ps',['-awwxo','pid=,ppid=,rss=,command='],
  {encoding:'utf8',maxBuffer:32<<20}),process.pid)[0].rssKiB
for(const lanes of [0,4,4,0]){
  const b=await chromium.launch({channel:'chrome'})
  const deadline=setTimeout(()=>b.close(),120000)
  try{
    const page=await b.newPage()
    await page.route('**/lane-bench.html*',route=>route.fulfill({
      contentType:'text/html',body:'<!doctype html><title>Lane comparison</title>',
      headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}
    }))
    await page.goto(new URL('lane-bench.html?lanes='+lanes,base).href)
    const boot=await page.evaluate(async()=>{
      const {createKernel}=await import('./kernel.js')
      globalThis.vm=await createKernel({profile:'debian',memoryMiB:768,cpus:2})
      const id=await vm.exec('/usr/bin/id',['-u'])
      if(id.exitCode||id.stdout.trim()!=='0')throw Error('Debian shell did not initialize')
      return vm.stats().lanes
    })
    assert.equal(boot.lanes,lanes)
    const idle=rss()
    const workload=await page.evaluate(async count=>{
      const start=performance.now()
      const tasks=[]
      for(let i=0;i<count;i++){
        const child=await vm.spawn('/usr/bin/cat',[],{pty:false})
        const writer=child.stdin.getWriter(),reader=child.stdout.getReader()
        await writer.write(Uint8Array.of(i+1))
        const {value}=await reader.read()
        if(value?.length!==1||value[0]!==i+1)throw Error('Cat data mismatch')
        tasks.push({child,reader,writer})
      }
      globalThis.tasks=tasks
      return {launchMs:Math.round(performance.now()-start),...vm.stats().lanes}
    },count)
    await page.waitForTimeout(750)
    const live=rss()
    const wakeMs=await page.evaluate(async()=>{
      const start=performance.now()
      await Promise.all(tasks.map(async({child,reader,writer},i)=>{
        await writer.write(Uint8Array.of(255-i))
        if((await reader.read()).value?.[0]!==255-i)throw Error('Wake mismatch')
        await writer.close()
        if(!(await reader.read()).done||(await child.ended).code!==0)throw Error('Unexpected child exit')
      }))
      const elapsed=Math.round(performance.now()-start)
      await vm.stop()
      return elapsed
    })
    console.log(JSON.stringify({count,lanes,idleKiB:idle,liveKiB:live,wakeMs,...workload}))
  }finally{clearTimeout(deadline);await b.close()}
}
