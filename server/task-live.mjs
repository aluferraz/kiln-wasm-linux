// Run only with an identity reserved for testing. Advances the demo counter.
import {chromium} from '../web/node_modules/playwright/index.mjs'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const url=process.env.KILN_URL||'http://127.0.0.1:14175/'
const out=process.env.KILN_EVIDENCE||'build/nixos-live/tasks'
mkdirSync(out,{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
try{
  const p=await browser.newPage({viewport:{width:960,height:740}})
  await p.goto(url)
  const runs=[]
  async function invoke(name){
    await p.selectOption('select',name)
    if(!process.env.KILN_BURST){
      const end=Date.now()+30000
      while(!(await (await p.request.get(new URL('/pool',url).href)).json()).warm){
        if(Date.now()>end)throw Error('No spare')
        await p.waitForTimeout(40)
      }
    }
    const response=p.waitForResponse(r=>r.url().endsWith('/invoke'))
    const t=Date.now()
    await p.click('button')
    const result=await (await response).json()
    assert.equal(result.exitCode,0)
    await p.waitForFunction(text=>document.querySelector('pre').textContent===text,result.stdout)
    runs.push({name,clickToOutputMs:Date.now()-t,...result.timingUs,warm:result.warm})
    return result.stdout
  }
  assert.notEqual(await invoke('identity'),await invoke('identity'))
  const first=Number(await invoke('counter'))
  assert.equal(Number(await invoke('counter')),first+1)
  await p.screenshot({path:join(out,'functions.png')})
  writeFileSync(join(out,'timings.json'),JSON.stringify(runs,null,2)+'\n')
  console.log(runs)
}finally{await browser.close()}
