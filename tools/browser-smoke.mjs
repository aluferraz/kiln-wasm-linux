import { chromium } from '../web/node_modules/playwright/index.mjs'
import { existsSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
const browser = await chromium.launch(
  existsSync('/Applications/Google Chrome.app') ? {channel:'chrome'} : {},
)
const hash = bytes=>createHash('sha256').update(bytes).digest('hex')
const local = hash(readFileSync(new URL('../build/vmlinux.wasm',import.meta.url)))
const url=process.env.KILN_URL||'http://127.0.0.1:'+(process.env.PORT||4173)
const times=[]
try {
  for(let i=0;i<Number(process.env.RUNS||1);i++){
    const page=await browser.newPage()
    const files=[]
    page.on('request',req=>files.push(new URL(req.url()).pathname))
    page.on('pageerror',e=>console.error(e.message))
    page.on('console',m=>{if(m.type()==='error')console.error(m.text().slice(0,250))})
    const started=performance.now()
    await page.goto(url)
    const terminal=page.locator('.xterm-rows')
    async function wait(text){
      try {await terminal.getByText(text,{exact:false}).first().waitFor({state:'attached',timeout:20000})}
      catch(error){console.log((await page.locator('body').innerText()).slice(-900));throw error}
    }
    await wait('uid=0(root)')
    times.push(Math.round(performance.now()-started))
    assert.ok(await page.evaluate(()=>crossOriginIsolated && typeof SharedArrayBuffer==='function'))
    assert.ok(files.includes('/guest/vmlinux.wasm'))
    assert.ok(files.includes('/guest/init.cpio'))
    assert.ok(!files.some(x=>/v86|bios\.bin/.test(x)))
    await page.keyboard.type('uname -a; echo 271 >/tmp/check; echo test-$(($(cat /tmp/check)+53))')
    await page.keyboard.press('Enter')
    await wait('test-324')
    await wait('wasm GNU/Linux')
    if(!i){
      console.log((await terminal.innerText()).trim().split('\n').slice(-8).join('\n'))
      const image=await page.request.get(new URL('/guest/vmlinux.wasm',page.url()).href)
      assert.equal(hash(await image.body()),local)
      assert.equal((await page.request.get(new URL('/package.json',page.url()).href)).status(),404)
    }
    await page.close()
  }
  console.log(JSON.stringify({url,sha256:local,bootMs:times}))
}finally{await browser.close()}
