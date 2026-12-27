import {chromium} from '../web/node_modules/playwright/index.mjs'
import {existsSync} from 'node:fs'
import assert from 'node:assert/strict'
const browser=await chromium.launch(existsSync('/Applications/Google Chrome.app')?{channel:'chrome'}:{})
try{
  const page=await browser.newPage({viewport:{width:1480,height:930}})
  page.on('dialog',d=>d.accept())
  page.on('pageerror',error=>console.error(error.message))
  page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,180))})
  const wait=async text=>{
    try{await page.locator('#terminal .xterm-rows').getByText(text,{exact:false}).first().waitFor({state:'attached',timeout:80000})}
    catch(e){console.error((await page.locator('body').innerText()).slice(-1300));throw e}
  }
  const cmd=async(input,result)=>{
    await page.locator('#terminal').click()
    await page.keyboard.type(input)
    await page.keyboard.press('Enter')
    await wait(result)
  }
  await page.goto(process.env.KILN_URL||'http://127.0.0.1:4173/')
  for(const profile of ['base','alpine','debian']){
    if(profile!=='base')await page.selectOption('#profile',profile)
    await page.locator('#stop:enabled').waitFor({timeout:90000})
    await wait('uid=0(root)')
    const suffix={base:'',alpine:'-arm64',debian:'-gnu'}[profile]
    await cmd('gl-demo'+suffix,'GLES readback passed')
    await cmd('gl-demo'+suffix+' --desktop','Desktop GL readback passed')
    await cmd('vk-demo'+suffix+' 259','SPIR-V verified 256 values')
    console.log(profile,'GL, GLES, Vulkan compute verified')
    const canvas=page.locator('#gpuOutput')
    assert.ok((await canvas.screenshot()).length>1500)
    await page.screenshot({path:'build/live-graphics-'+profile+'.png'})
  }
}finally{await browser.close()}
