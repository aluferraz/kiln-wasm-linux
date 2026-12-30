// Exercise the real interactive CLI without using a provider, credentials
// or a test double. Type a draft, never submit it to a model.
import {chromium} from '../web/node_modules/playwright/index.mjs'
import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const dest=process.env.KILN_EVIDENCE||'build/opencode-browser'
const url=new URL(process.env.KILN_URL||'http://127.0.0.1:4173/')
url.search='?distro=kiln-agent'
if(process.env.KILN_TEST_CPUS){
  assert.match(process.env.KILN_TEST_CPUS,/^[1-8]$/)
  url.searchParams.set('cpus',process.env.KILN_TEST_CPUS)
}
mkdirSync(dest,{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({viewport:{width:1440,height:980},serviceWorkers:'block'})
const start=Date.now()
const result={browser:browser.version(),passed:false,events:{},unexpected:[]}
function save(name){
  result.events[name]=Date.now()-start
  writeFileSync(join(dest,'results.json'),JSON.stringify(result,null,2)+'\n')
  console.log(name,result.events[name])
}
page.on('websocket',()=>result.unexpected.push('WebSocket'))
page.on('crash',()=>result.unexpected.push('Renderer crash'))
await page.route('**/*',r=>{
  const u=new URL(r.request().url())
  if(u.protocol==='blob:'||u.origin===url.origin&&!u.pathname.startsWith('/kiln/'))return r.continue()
  result.unexpected.push(u.hostname)
  return r.abort()
})
try{
  await page.goto(url.href)
  await page.waitForFunction(()=>document.querySelector('#stop:enabled'),null,{timeout:60000})
  assert.equal(await page.inputValue('#profile'),'kiln-agent')
  await page.locator('#terminal').click()
  await page.keyboard.type('opencode')
  await page.keyboard.press('Enter')
  save('launch')
  const rows=page.locator('#terminal .xterm-rows')
  await page.evaluate(()=>{
    const term=document.querySelector('#terminal .xterm-rows')
    const start=performance.now()
    let lost=false
    window.ocDisconnects=[]
    new MutationObserver(()=>{
      const disconnected=/Connection lost|Reconnecting to the server/i.test(term.innerText)
      if(disconnected&&!lost)window.ocDisconnects.push(Math.round(performance.now()-start))
      lost=disconnected
    }).observe(term,{subtree:true,childList:true,characterData:true})
  })
  const wait=async(text,ms)=>{
    await page.waitForFunction(str=>{
      const t=document.querySelector('#terminal .xterm-rows').innerText
      return (t.includes(str)&&!t.includes('Connection lost'))||/Authentication required|TimeoutError|Segmentation fault|could not initialize|startup timed out/.test(t)
    },text,{timeout:ms,polling:500})
    assert.ok((await rows.innerText()).includes(text),'OpenCode failed before '+text)
  }
  await wait('Checking the local OpenCode API',500000)
  save('listening')
  await wait('Loading the OpenCode client',200000)
  save('authenticated')
  await wait('Ask anything',540000)
  save('prompt')
  await page.screenshot({path:join(dest,'prompt.png')})
  const draft='Kiln keyboard check'
  await page.keyboard.type(draft,{delay:65})
  await wait(draft,120000)
  save('typed')
  await page.screenshot({path:join(dest,'draft.png')})
  await page.keyboard.press('Control+p')
  await wait('Switch model',120000)
  await page.screenshot({path:join(dest,'commands.png')})
  result.disconnectsMs=await page.evaluate(()=>window.ocDisconnects)
  assert.deepEqual(result.unexpected,[])
  assert.deepEqual(result.disconnectsMs,[],'OpenCode lost its guest API connection')
  result.passed=true
  save('commands')
}catch(e){
  result.disconnectsMs=await page.evaluate(()=>window.ocDisconnects).catch(()=>null)
  save('failure')
  await page.screenshot({path:join(dest,'failure.png')}).catch(()=>{})
  throw e
}finally{await browser.close()}
