// Uses a dedicated test identity. Never writes to a browser's existing profile.
import {chromium} from '../web/node_modules/playwright/index.mjs'
import {mkdirSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const browser=await chromium.launch({channel:'chrome'})
const url=process.env.KILN_URL||'http://127.0.0.1:14212/'
const out=process.env.KILN_EVIDENCE||'build/nixos-live/test'
mkdirSync(out,{recursive:true})
const start=Date.now(),nonce=randomBytes(5).toString('hex'),results=[]
const elapsed=()=>Date.now()-start
async function shot(p,name){
 await p.waitForTimeout(200)
 await p.screenshot({path:join(out,name+'.png')})
}
async function run(p,cmd,marker){
 await p.locator('#console').click()
 await p.keyboard.type(cmd,{delay:10})
 await p.keyboard.press('Enter')
 await wait(p,marker)
}
async function wait(p,marker){
 await p.waitForFunction(s=>document.querySelector('.xterm-rows')?.innerText.includes(s),marker,{timeout:60000})
}
async function until(p,key){
 for(let i=0;i<250;i++){
  if((await p.evaluate(async()=>await (await fetch('/pool')).json()))[key]>0)return
  await p.waitForTimeout(350)
 }
 throw Error('Timeout waiting for '+key)
}
async function open(label){
 const p=await browser.newPage({viewport:{width:1240,height:850}})
 const t=elapsed()
 await p.goto(url)
 assert.match(await p.title(),/NixOS/)
 await wait(p,'kiln#')
 results.push({stage:label,ms:elapsed()-t})
 return p
}
try{
 const a=await open('navigationToPrompt')
 await run(a,'clear; export live='+nonce+'; echo launch-$live-$$','launch-'+nonce)
 const pid=(await a.locator('.xterm-rows').innerText()).match(new RegExp('launch-'+nonce+'-([0-9]+)'))[1]
 await run(a,'cat /proc/1/comm; uname -m; grep PRETTY_NAME /etc/os-release','PRETTY_NAME="NixOS 26.11')
 await wait(a,'systemd')
 await wait(a,'aarch64')
 await run(a,'systemctl is-system-running --wait; systemctl is-active multi-user.target','\nactive')
 await run(a,'python3 -c "print(6*7)" | jq .; rg --version | head -1','ripgrep 15.')
 await wait(a,'42')
 await shot(a,'nixos')
 await a.click('#take')
 await until(a,'parked')
 const t=elapsed()
 await a.click('#take')
 await a.waitForFunction(()=>document.querySelector('#status').innerText==='Connected')
 await wait(a,'launch-'+nonce)
 results.push({stage:'resumeToHistory',ms:elapsed()-t})
 await run(a,'echo resumed-$live-$$','resumed-'+nonce+'-'+pid)
 await shot(a,'resume')
 if(url.startsWith('http://127.0.0.1')){
  await until(a,'warm')
  const b=await open('otherUser')
  await run(b,'echo other-${live:-isolated}','other-isolated')
  assert.ok(!(await b.locator('.xterm-rows').innerText()).includes(nonce))
 }
 console.log(JSON.stringify(results))
 writeFileSync(join(out,'timings.json'),JSON.stringify({passed:true,results},null,2)+'\n')
}catch(err){
 for(const [n,p] of browser.contexts().flatMap(c=>c.pages()).entries())await shot(p,'failure'+n)
 throw err
}finally{await browser.close()}
