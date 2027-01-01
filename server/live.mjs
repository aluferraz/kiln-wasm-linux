import {chromium} from '../web/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
const out=process.env.KILN_EVIDENCE||'build/remote/check'
mkdirSync(out,{recursive:true})
const url=process.env.KILN_URL||'http://127.0.0.1:14176'
const b=await chromium.launch({channel:'chrome'})
const start=Date.now()
const entries=[]
function note(stage,details={}){
  const item={stage,ms:Date.now()-start,...details}
  console.log(item)
  entries.push(item)
  writeFileSync(out+'/events.json',JSON.stringify(entries,null,2)+'\n')
}
async function open(ctx){
 const p=await ctx.newPage()
 p.on('pageerror',e=>note('page-error',{error:e.message}))
 await p.addInitScript(()=>{window.RTCPeerConnection=class extends RTCPeerConnection{constructor(...a){super(...a);window.pc=this}}})
 const r=await p.goto(url)
 assert.equal(r.status(),200)
 await p.click('#connect')
 await p.waitForFunction(()=>document.querySelector('video').videoWidth===1024&&document.querySelector('#gate').hidden&&document.querySelector('#inspect')&&!document.querySelector('#agent').hidden,null,{timeout:45000})
 return p
}
async function stats(page,name){
 const stat=await page.evaluate(async()=>{
   const rows=[...(await pc.getStats()).values()]
   const pair=rows.find(r=>r.type==='candidate-pair'&&r.nominated)
   const remote=rows.find(r=>r.id===pair?.remoteCandidateId)
   const media=rows.find(r=>r.type==='inbound-rtp'&&r.kind==='video')
   return {transport:remote?.address?.startsWith('100.')?'tailnet':remote?.address==='127.0.0.1'?'loopback':'other',
     state:pc.connectionState,codec:rows.find(r=>r.id===media?.codecId)?.mimeType,frames:media?.framesDecoded,bytes:media?.bytesReceived,mode:document.querySelector('#mode').innerText,stats:document.querySelector('#stats').innerText}
 })
 assert.equal(stat.state,'connected')
 assert.ok(stat.frames>0)
 if(url.startsWith('https:'))assert.equal(stat.transport,'tailnet')
 note(name,stat)
 await page.screenshot({path:out+'/'+name+'.png'})
}
async function rpc(p,name,args={},reject=false){
 const reply=await p.evaluate(async({name,args})=>{
   const r=await fetch('/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',method:'tools/call',id:10,params:{name,arguments:args}})})
   if(!r.ok)throw Error('HTTP '+r.status)
   const {result,error}=await r.json()
   return {error:error?.message||result?.isError&&result.structuredContent?.code||null,
     sent:result?.structuredContent?.sent,png:result?.content?.find(c=>c.type==='image')?.data}
 },{name,args})
 note(name,{error:reply.error,bytes:reply.png?.length,sent:reply.sent})
 if(reject)assert.ok(reply.error)
 else assert.equal(reply.error,null)
 if(reply.png)writeFileSync(out+'/qwen.png',Buffer.from(reply.png,'base64'))
 return reply
}
const screenshot=async p=>assert.ok((await rpc(p,'get_screenshot',{scope:'desktop'})).png?.startsWith('iVBOR'))
try{
 const ctx=await b.newContext({viewport:{width:1280,height:940}})
 const p=await open(ctx)
 await p.waitForTimeout(3200)
 await stats(p,'watch')
 const second=await open(ctx)
 await stats(second,'second')
 await screenshot(p)
 await rpc(p,'click',{scope:'desktop',x:311,y:228})
 await rpc(p,'type_text',{scope:'desktop',text:'echo qwen-live'})
 await rpc(p,'press_key',{scope:'desktop',key:'Return'})
 await p.waitForTimeout(1000);await stats(p,'qwen-input')
 await p.click('#take')
 await p.waitForFunction(()=>document.querySelector('#mode').innerText==='In control')
 await second.waitForFunction(()=>document.querySelector('#mode').innerText.includes('Another'))
 assert.ok(await second.isDisabled('#take'))
 await rpc(second,'type_text',{scope:'desktop',text:'should not be typed'},true)
 await p.click('video')
 await p.keyboard.type('echo human-live',{delay:25})
 await p.keyboard.press('Enter')
 await p.waitForTimeout(1250)
 await stats(p,'manual')
 await stats(second,'observer')
 await p.click('#take')
 await second.waitForFunction(()=>!document.querySelector('#take').disabled)
 await second.click('#take')
 await second.waitForFunction(()=>document.querySelector('#mode').innerText==='In control')
 await stats(second,'handoff')
 await second.close()
 await p.waitForFunction(()=>!document.querySelector('#take').disabled)
 await screenshot(p)
 await stats(p,'resumed')
 await p.click('#disconnect')
 note('passed')
}finally{await b.close()}
