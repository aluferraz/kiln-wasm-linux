import { chromium } from '../web/node_modules/playwright/index.mjs'
import {existsSync} from 'node:fs'
import assert from 'node:assert/strict'
const browser=await chromium.launch(existsSync('/Applications/Google Chrome.app')?{channel:'chrome'}:{})
try{
  const page=await browser.newPage({viewport:{width:1480,height:930}})
  await page.goto(process.env.KILN_URL||'http://127.0.0.1:4173/')
  const rows=page.locator('#terminal .xterm-rows')
  const wait=text=>rows.getByText(text,{exact:false}).first().waitFor({state:'attached',timeout:30000})
  await wait('uid=0(root)')
  await page.click('#apps')
  await page.fill('#findApp','OpenGL ES')
  await page.locator('#appList button').first().click()
  await wait('GLES readback passed')
  await page.click('#hidePreview')
  await page.locator('#terminal').click()
  await page.keyboard.type('export KILN_JIT_STATS=1; /opt/arm64/hot; /opt/arm64/share; /opt/arm64/threads')
  await page.keyboard.press('Enter')
  await wait('tls=99,21,24')
  const log=await rows.innerText()
  assert.ok(log.includes('748b1260ef498e34')&&log.includes('retired=8000074')&&log.includes('shared anonymous and file mappings passed'))
  console.log(log.slice(-800))
  await page.screenshot({path:'build/production-jit.png'})
}finally{await browser.close()}
