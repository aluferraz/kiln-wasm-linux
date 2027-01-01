import {chromium} from '../web/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
const browser=await chromium.launch({channel:'chrome'})
const url=process.env.KILN_URL||'http://127.0.0.1:14203/'
const out=process.env.KILN_EVIDENCE||'build/pool/tty'
mkdirSync(out,{recursive:true})
const record=[], tag=randomBytes(6).toString('hex')
const now=()=>Math.round(performance.now())
async function open(label){
 const p=await browser.newPage()
 const t=now()
 p.on('pageerror',e=>console.error(e.message))
 await p.goto(url)
 await p.waitForFunction(()=>document.querySelector('.xterm-rows')?.innerText.includes('kiln#'))
 record.push([label,now()-t])
 return p
}
async function run(p,cmd,proof){
 await p.locator('#console').click()
 await p.keyboard.type(cmd,{delay:7})
 await p.keyboard.press('Enter')
 await p.waitForFunction(s=>document.querySelector('.xterm-rows').innerText.includes(s),proof)
}
try{
 const a=await open('shell')
 await run(a,'export t='+tag+'; uname -m; /nix/bin/hello; echo init-$t-$$','init-'+tag)
 const pid=(await a.locator('.xterm-rows').innerText()).match(new RegExp('init-'+tag+'-([0-9]+)'))[1]
 await a.click('#take')
 for(let i=0;i<120;i++){
   if((await a.evaluate(async()=>await (await fetch('/pool')).json())).parked>0)break
   await a.waitForTimeout(400)
 }
 const resume=now()
 await a.click('#take')
 await a.waitForFunction(()=>document.querySelector('#status').innerText==='Connected')
 record.push(['resume',now()-resume])
 await run(a,'/nix/bin/jq --version; echo live-$t-$$','live-'+tag+'-'+pid)
 await a.screenshot({path:out+'/resume.png'})
 if(url.startsWith('http://127.0.0.1')){
   const b=await open('isolated')
   await run(b,'echo fresh-${t:-isolated}','fresh-isolated')
   assert.ok(!(await b.locator('.xterm-rows').innerText()).includes(tag))
 }
 console.log(record)
 writeFileSync(out+'/result.json',JSON.stringify({record,passed:true})+'\n')
}finally{await browser.close()}
