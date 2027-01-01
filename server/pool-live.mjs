// Disposable identities only. Verifies that a running process, not just
// a disk marker, survives detach and resume. Run with a short park delay.
import {chromium} from '../web/node_modules/playwright/index.mjs'
import {mkdirSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const out=process.env.KILN_EVIDENCE||'build/pool/check'
const origin=process.env.KILN_URL||'http://127.0.0.1:14202'
const browser=await chromium.launch({channel:'chrome'})
mkdirSync(out,{recursive:true})
const records=[]
const start=Date.now()
function note(item){records.push(item);console.log(item);writeFileSync(join(out,'timings.json'),JSON.stringify(records,null,2)+'\n')}
async function until(page,name){
  for(let i=0;i<200;i++){
    const data=await page.evaluate(async()=>await (await fetch('/pool')).json())
    if(data[name]>0)return
    await page.waitForTimeout(350)
  }
  throw Error('Timed out waiting for '+name)
}
async function open(){
  const ctx=await browser.newContext({viewport:{width:1300,height:960}})
  const p=await ctx.newPage()
  await p.goto(origin)
  return p
}
async function connect(p,label){
  const t=Date.now()
  const res=p.waitForResponse(r=>r.url().endsWith('/offer'))
  await p.click('#connect')
  const r=await res
  assert.equal(r.status(),200)
  const mode=r.headers()['x-kiln-start']
  await p.waitForFunction(()=>document.querySelector('video').videoWidth===1024&&document.querySelector('#gate').hidden,null,{timeout:30000})
  const video=Date.now()-t
  await p.waitForFunction(()=>{
    const c=document.createElement('canvas');c.width=1024;c.height=640
    const ctx=c.getContext('2d')
    ctx.drawImage(document.querySelector('video'),0,0)
    const data=ctx.getImageData(30,65,270,150).data
    let n=0
    for(let i=0;i<data.length;i+=4)if(data[i]>140&&data[i+1]>60&&data[i+1]<200&&data[i+2]<150)n++
    return n>20
  },null,{timeout:30000})
  note({label,mode,videoMs:video,terminalMs:Date.now()-t,elapsedMs:Date.now()-start})
  await p.click('#take')
  await p.waitForFunction(()=>document.querySelector('#mode').innerText==='In control')
  await p.locator('video').focus()
  return mode
}
async function type(p,s){
  await p.keyboard.type(s,{delay:28})
  await p.keyboard.press('Enter')
}
async function snapshot(p,name){
  await p.waitForTimeout(1100)
  await p.screenshot({path:join(out,name+'.png')})
}
try{
  const a=await open(),nonce=randomBytes(4).toString('hex')
  await until(a,'warm')
  const initial=await connect(a,'initial')
  if(process.env.KILN_EXPECT_WARM==='1')assert.equal(initial,'warm')
  await type(a,'export proof='+nonce+'; echo $proof $$; /nix/bin/hello')
  await snapshot(a,'initial')
  await a.click('#disconnect')
  await until(a,'parked')
  assert.equal(await connect(a,'returning'),'resume')
  await type(a,'echo $proof $$; /nix/bin/jq --version')
  await snapshot(a,'returning')
  if(origin.startsWith('http://127.0.0.1')){
    const b=await open()
    await until(b,'warm')
    assert.equal(await connect(b,'second-user'),'warm')
    await type(b,'echo other-user ${proof:-clean}; /nix/bin/hello')
    await snapshot(b,'second-user')
  }
}finally{await browser.close()}
