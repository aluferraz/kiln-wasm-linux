import {chromium} from '../web/node_modules/playwright/index.mjs'
import {mkdirSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const out=process.env.KILN_EVIDENCE||'build/remote/chrome'
mkdirSync(out,{recursive:true})
const b=await chromium.launch({channel:'chrome'})
const p=await b.newPage({viewport:{width:1300,height:960}})
const url=process.env.KILN_URL||'http://127.0.0.1:14175'
const start=Date.now()
const records=[]
async function record(stage){
 const s=await p.evaluate(async()=>{
   const v=document.querySelector('video'),canvas=document.createElement('canvas')
   canvas.width=v.videoWidth;canvas.height=v.videoHeight
   const c=canvas.getContext('2d');c.drawImage(v,0,0)
   const d=c.getImageData(0,0,canvas.width,canvas.height).data
   let green=0
   for(let i=0;i<d.length;i+=4)if(Math.abs(d[i]-175)<20&&Math.abs(d[i+1]-233)<20&&Math.abs(d[i+2]-209)<20)green++
   const entries=[...(await pc.getStats()).values()]
   const pair=entries.find(a=>a.type==='candidate-pair'&&a.nominated)
   const remote=entries.find(a=>a.id===pair?.remoteCandidateId)
   const track=entries.find(a=>a.type==='inbound-rtp'&&a.kind==='video')
   return {state:document.querySelector('#launch').innerText,
    transport:remote?.address?.startsWith('100.')?'tailnet':'local',
    stats:document.querySelector('#stats').innerText,green,frames:track?.framesDecoded}
 })
 const row={ms:Date.now()-start,stage,...s};records.push(row)
 writeFileSync(out+'/timings.json',JSON.stringify(records,null,2)+'\n')
 console.log(JSON.stringify(row))
 return s
}
await p.addInitScript(()=>{window.RTCPeerConnection=class extends RTCPeerConnection{constructor(...a){super(...a);window.pc=this}}})
try{
 await p.goto(url)
 await p.click('#connect')
 await p.waitForFunction(()=>document.querySelector('video').videoWidth===1024&&document.querySelector('#gate').hidden,null,{timeout:60000})
 await p.click('#take')
 await p.click('#launch')
 await p.waitForTimeout(2500)
 if(url.startsWith('https:'))assert.equal((await record('launch')).transport,'tailnet')
 let ready=false
 for(let n=0;n<80;n++){
   await p.waitForTimeout(8000)
   const s=await record('painting')
   if(s.state==='Launch Chromium')break
   if(s.green>8000){ready=true;break}
 }
 await p.screenshot({path:out+'/browser.png'})
 assert.ok(ready,'No rendered Chromium page received')
 await p.click('#take')
 const click=async(name,args)=>{
  const result=await p.evaluate(async({name,args})=>{
   const reply=await fetch('/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{scope:'desktop',...args}}})})
   const {result,error}=await reply.json()
   return {ok:!!result&&!result.isError&&!error}
  },{name,args})
  assert.ok(result.ok,name)
 }
 await click('get_screenshot',{})
 await click('click',{x:740,y:353})
 await click('type_text',{text:'Qwen is typing'})
 await p.waitForTimeout(18000)
 await p.screenshot({path:out+'/qwen.png'})
 await p.click('#take')
 await p.waitForFunction(()=>document.querySelector('#mode').innerText==='In control')
 await p.locator('video').focus()
 await p.keyboard.type(' and manual takeover works',{delay:80})
 await p.waitForTimeout(18000)
 await p.screenshot({path:out+'/manual.png'})
 await record('typed')
 await p.click('#disconnect')
}finally{await b.close()}
