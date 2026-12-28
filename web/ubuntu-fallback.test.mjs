// The compositor must release XComposite ownership before switching to the
// independent XDamage root reader. Never label that path as accelerated.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
const browser=await chromium.launch({channel:'chrome'})
try {
  const page=await browser.newPage()
  await page.addInitScript(()=>Object.defineProperty(navigator,'gpu',{value:undefined}))
  await page.goto(new URL('/?distro=ubuntu-gui&data=0&net=0',process.env.KILN_URL||'http://localhost:4173/').href)
  await page.locator('#ubuntuCPU').waitFor({timeout:70000})
  assert.equal(await page.locator('#gpuStatus').textContent(),'Software display')
  assert.ok(await page.locator('#ubuntuOutput').isHidden())
  await page.waitForFunction(()=>Number(document.querySelector('#ubuntuCPU').dataset.frames)>5)
  console.log('Software fallback rendered with no WebGPU adapter')
}finally{await browser.close()}
