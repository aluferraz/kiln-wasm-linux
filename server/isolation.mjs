// Two local browser identities and an excess connection, all disposable.
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
import {chromium} from '../web/node_modules/playwright/index.mjs'
import {setTimeout as delay} from 'node:timers/promises'
const port=process.env.TEST_PORT||'14179'
const origin='http://127.0.0.1:'+port
const broker=spawn('build/pool/target/release/kiln-broker',[],{
  env:{PATH:process.env.PATH,PORT:port,KILN_STATE:'build/pool/isolated-probe',KILN_WARM:'0',KILN_IDLE_SECONDS:'5',KILN_PARK_SECONDS:'0',KILN_CAPACITY:'2'},
  stdio:['ignore','pipe','inherit']})
const client=await chromium.launch({channel:'chrome'})
const samples=[]
function memory(stage){
  const rows=execFileSync('ps',['-A','-o','pid=,ppid=,rss='],{encoding:'utf8'}).trim().split('\n').map(s=>s.trim().split(/\s+/).map(Number))
  const host=rows.find(r=>r[0]===broker.pid)
  const machines=rows.filter(r=>r[1]===broker.pid)
  const sample={stage,brokerKiB:host?.[2],workersKiB:machines.map(r=>r[2])}
  samples.push(sample)
  return sample
}
async function viewer(admit=true){
  const ctx=await client.newContext()
  const page=await ctx.newPage()
  await page.goto(origin)
  const reply=page.waitForResponse(r=>r.url().endsWith('/offer'))
  await page.click('#connect')
  assert.equal((await reply).status(),admit?200:503)
  if(admit)await page.waitForFunction(()=>document.querySelector('#gate').hidden)
  return page
}
const rpc=(page,name,args={})=>page.evaluate(async({name,args})=>{
  const r=await fetch('/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{scope:'desktop',...args}}
  })})
  const obj=await r.json()
  return obj.result?.content?.find(c=>c.type==='image')?.data||obj.error?.message
},{name,args})
try{
  if(broker.exitCode!==null)throw Error('Broker did not start')
  await Promise.race([once(broker.stdout,'data'),delay(1000)])
  assert.equal((await fetch(origin+'/offer',{method:'POST'})).status,403)
  memory('empty')
  const a=await viewer(),b=await viewer()
  await viewer(false)
  await delay(4500)
  assert.equal(memory('two live streams').workersKiB.length,2)
  for(const p of [a,b]){
    await p.click('#take')
    await p.waitForFunction(()=>document.querySelector('#mode').innerText==='In control')
    assert.match(await rpc(p,'get_screenshot'),/unavailable|manual control/)
    await p.click('video')
  }
  // Keep one user's keyboard busy while the other user stays read-only.
  await b.click('#take')
  await b.waitForFunction(()=>document.querySelector('#mode').innerText==='View only')
  const token=randomBytes(8).toString('hex')
  await a.keyboard.type('echo '+token+' > /tmp/private-session',{delay:25})
  await a.keyboard.press('Enter')
  await delay(750)
  // Compare independent Linux window trees through the Qwen screenshot path.
  await a.keyboard.press('Alt+2')
  await delay(1100)
  await a.click('#take')
  for(const p of [a,b])await p.waitForFunction(()=>document.querySelector('#mode').innerText==='View only')
  const [first,second]=await Promise.all([rpc(a,'get_screenshot'),rpc(b,'get_screenshot')])
  for(const png of [first,second])assert.ok(png?.startsWith('iVBOR'))
  assert.notEqual(first,second)
  memory('two Qwen drivers')
  await a.click('#disconnect')
  await delay(12000)
  assert.equal(memory('first lease expired').workersKiB.length,1)
  await b.click('#take')
  await b.waitForFunction(()=>document.querySelector('#mode').innerText==='In control')
  await b.click('#disconnect')
  await delay(12000)
  assert.equal(memory('both leases expired').workersKiB.length,0)
  console.log(JSON.stringify({node:process.version,runtime:'Rust Wasmtime',samples,passed:true},null,2))
}finally{
  await client.close()
  broker.kill('SIGTERM')
}
