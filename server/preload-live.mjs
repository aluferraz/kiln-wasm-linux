import {chromium} from '../web/node_modules/playwright/index.mjs'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const b=await chromium.launch({channel:'chrome'})
const dir=process.env.KILN_EVIDENCE||'build/pool/preloaded'
mkdirSync(dir,{recursive:true})
const p=await b.newPage({viewport:{width:1300,height:920}})
const records=[]
async function waitFor(name){
 for(let i=0;i<600;i++){
  if((await p.evaluate(async()=>await (await fetch('/pool')).json()))[name]>0)return
  await p.waitForTimeout(300)
 }
 throw Error('Timed out waiting for '+name)
}
try{
 await p.goto(process.env.KILN_URL||'http://127.0.0.1:14207/')
 for(const [name,expected] of [['warm','warm'],['parked','resume']]){
  await waitFor(name)
  const started=performance.now()
  const response=p.waitForResponse(r=>r.url().endsWith('/offer'))
  await p.click('#connect')
  const r=await response
  assert.equal(r.headers()['x-kiln-start'],expected)
  await p.waitForFunction(()=>{
    const video=document.querySelector('video')
    if(video.videoWidth!==1024||!document.querySelector('#gate').hidden)return false
    const canvas=document.createElement('canvas')
    canvas.width=1024;canvas.height=640
    const ctx=canvas.getContext('2d')
    ctx.drawImage(video,0,0)
    const bytes=ctx.getImageData(510,0,514,640).data
    let n=0
    for(let i=0;i<bytes.length;i+=16)if(Math.abs(bytes[i]-175)<24&&Math.abs(bytes[i+1]-233)<24&&Math.abs(bytes[i+2]-209)<24)n++
    return n>2000
  },null,{timeout:20000})
  const ms=Math.round(performance.now()-started)
  records.push({expected,ms})
  console.log(expected,ms)
  await p.waitForTimeout(800)
  await p.screenshot({path:join(dir,name+'.png')})
  await p.click('#disconnect')
 }
 writeFileSync(join(dir,'metrics.json'),JSON.stringify(records,null,2)+'\n')
}finally{await b.close()}
