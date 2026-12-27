import { chromium } from '../web/node_modules/playwright/index.mjs'
import {existsSync} from 'node:fs'
import assert from 'node:assert/strict'
const browser=await chromium.launch(existsSync('/Applications/Google Chrome.app')?{channel:'chrome'}:{})
try {
  const page=await browser.newPage()
  page.on('dialog',d=>d.accept())
  page.on('pageerror',err=>console.error(err.message))
  page.on('console',m=>{if(m.type()==='error')console.error(m.text().slice(0,160))})
  const terminal=page.locator('.xterm-rows')
  async function wait(text){
    try{await terminal.getByText(text,{exact:false}).first().waitFor({state:'attached',timeout:45000})}
    catch(err){console.error((await page.locator('body').innerText()).slice(-900));throw err}
  }
  async function command(cmd,text) {
    await page.locator('#terminal').click()
    await page.keyboard.type(cmd)
    await page.keyboard.press('Enter')
    await wait(text)
  }
  await page.goto(process.env.KILN_URL||'http://127.0.0.1:4173/')
  await wait('uid=0(root)')
  if(process.env.LIVE_APK){await page.selectOption('#network','packages');await page.locator('#stop:enabled').waitFor();await wait('uid=0(root)');await command('apk update && apk add patch && patch --version','GNU patch')}
  for(const [profile,text] of [['alpine','ID=alpine'],['debian','ID=debian'],['dev','Python 3.']]){
    const start=performance.now()
    await page.selectOption('#profile',profile)
    await page.waitForFunction(()=>document.querySelector('#stop').disabled===false)
    await wait('uid=0(root)')
    const bootMs=Math.round(performance.now()-start)
    if(profile==='dev')await command('python3 --version; git --version','git version')
    else {
      await command("cat /etc/os-release | grep ^ID=; uname -m",'aarch64')
    }
    await wait(text)
    await command("echo 123 >/root/live; sync; echo wrote-$(cat /root/live)",'wrote-123')
    await page.click('#restart')
    await page.waitForFunction(()=>document.querySelector('#stop').disabled===false)
    await wait('uid=0(root)')
    await command('echo rebooted-$(cat /root/live)','rebooted-123')
    assert.ok(await page.evaluate(()=>crossOriginIsolated))
    console.log(JSON.stringify({profile,bootMs,persisted:true}))
  }
}finally{await browser.close()}
