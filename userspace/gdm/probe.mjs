// Require a managed Ubuntu session and a visible, updating compositor.
import {chromium} from '../../web/node_modules/playwright/index.mjs'
import {mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {verifyManaged} from './observe.mjs'

const output=process.env.KILN_EVIDENCE||'build/gdm'
await mkdir(output,{recursive:true})
const url=new URL('/?distro=ubuntu-iso&gdm=1&data=0&net=0',process.env.KILN_URL||'http://127.0.0.1:4173/')
if(process.env.KILN_ISO)url.searchParams.set('media','local')
if(process.env.KILN_CPUS)url.searchParams.set('cpus',process.env.KILN_CPUS)
const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage({viewport:{width:1420,height:910}})
  for(const [file,path] of [['init.cpio',process.env.KILN_TEST_INIT],['vmlinux.wasm',process.env.KILN_TEST_KERNEL]]){
    if(path)await page.route('**/guest/'+file,r=>r.fulfill({path:resolve(path)}))
  }
  await page.goto(url.href)
  if(process.env.KILN_ISO)await page.locator('#isoFile').setInputFiles(process.env.KILN_ISO)
  const display=page.locator('#gnomeOutput')
  const start=Date.now()
  await page.waitForFunction(()=>{
    const text=document.querySelector('#terminal .xterm-rows').innerText
    if(/KILN_DISK_FAILED|Kernel panic|Machine failed/.test(text))throw Error('Guest failed to boot')
    return Number(document.querySelector('#gnomeOutput').dataset.frames)>=2
  },null,{timeout:900000,polling:500})
  await display.waitFor({state:'visible'})
  console.log('Second compositor frame ms',Date.now()-start)
  await display.screenshot({path:output+'/session.png'})
  const report=await verifyManaged(page)
  console.log('GDM Ubuntu session and compositor verified',JSON.stringify(report,null,2))
}finally{await browser.close()}
