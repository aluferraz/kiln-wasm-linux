// Opt-in GNOME diagnostic. The test only succeeds after a real guest GL
// drawing operation reaches the virtual monitor. Use a disposable disk.
import {chromium} from '../../web/node_modules/playwright/index.mjs'
import assert from 'node:assert/strict'

const browser=await chromium.launch({channel:'chrome'})
try{
  const p=await browser.newPage({viewport:{width:1420,height:910}})
  const url=new URL('/',process.env.KILN_URL||'http://127.0.0.1:4173/')
  url.search='distro=ubuntu-gui&data=0&mem=3072&gnome=1&net=0'
  url.searchParams.set('distro','ubuntu-iso')
  if(process.env.KILN_ISO)url.searchParams.set('media','local')
  url.searchParams.set('cpus',process.env.KILN_CPUS||'1')
  const start=Date.now()
  p.on('console',m=>{if(m.text().startsWith('Mutter'))console.log(m.text().slice(0,300))})
  p.on('pageerror',e=>console.error(e.message.slice(0,200)))
  await p.goto(url.href)
  if(process.env.KILN_ISO)await p.locator('#isoFile').setInputFiles(process.env.KILN_ISO)
  await p.locator('#stop:enabled').waitFor({timeout:90000})
  const display=p.locator('#gnomeOutput')
  const terminal=p.locator('#terminal')
  while(!(await display.isVisible())){
    const text=await terminal.locator('.xterm-rows').innerText()
    if(text.includes('Machine failed')||text.includes('detected stalls')||Date.now()-start>720000)
      throw Error('GNOME did not render: '+text.slice(-1000))
    await terminal.click()
    await p.keyboard.type('/run/busybox tail -c 500 /run/desktop.log')
    await p.keyboard.press('Enter')
    await display.waitFor({timeout:20000}).catch(()=>{})
    console.log((await terminal.locator('.xterm-rows').innerText()).slice(-520))
  }
  assert.ok(Number(await display.getAttribute('data-draws'))>0)
  await display.screenshot({path:'build/gnome-shell.png'})
  console.log('First detected GNOME frame ms',Date.now()-start)
  const frames=()=>display.evaluate(canvas=>Number(canvas.dataset.frames))
  const before=await frames()
  const moved=Date.now()
  await display.hover({position:{x:295,y:150}})
  await p.waitForFunction(n=>Number(document.querySelector('#gnomeOutput').dataset.frames)>n,before,{timeout:300000})
  console.log('Next frame after pointer motion ms',Date.now()-moved)
  await display.screenshot({path:'build/gnome-next.png'})
  // A scheduled repaint can race the pointer. Require repeated live draws.
  for(const x of [140,255,375]){
    const n=await frames()
    await display.hover({position:{x,y:180}})
    await p.waitForFunction(prev=>Number(document.querySelector('#gnomeOutput').dataset.frames)>prev,n,{timeout:1000})
  }
}finally{await browser.close()}
