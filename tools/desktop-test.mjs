import { chromium } from '../web/node_modules/playwright/index.mjs'
import {existsSync} from 'node:fs'
const browser=await chromium.launch(existsSync('/Applications/Google Chrome.app')?{channel:'chrome'}:{})
try{
 const p=await browser.newPage({viewport:{width:1600,height:1000}})
 p.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,220))})
 p.on('pageerror',e=>console.log(e.message))
 const url=new URL(process.env.KILN_URL||'http://127.0.0.1:4173/')
 url.searchParams.set('distro','desktop')
 await p.goto(url.href)
 const text=()=>p.locator('#terminal .xterm-rows').innerText()
 await p.locator('#stop:enabled').waitFor({timeout:90000})
 console.log((await text()).slice(-500))
 const canvas=p.locator('#gpuOutput')
 for(let i=0;i<36;i++){
   await p.waitForTimeout(5000)
   if(await canvas.isVisible()){
     const screen=await canvas.screenshot()
     console.log('Frame size',screen.length)
     if(screen.length>5000){
       await p.screenshot({path:'build/live-x11.png'})
       await canvas.click({position:{x:105,y:125}})
       await p.keyboard.type('echo X11-connected')
       await p.keyboard.press('Enter')
       await p.waitForTimeout(2500)
       await p.screenshot({path:'build/live-x11-input.png'})
       break
     }
   }
   if(i%6===2){
     await p.locator('#terminal').click()
     await p.keyboard.type('tail /run/desktop.log /run/kiln-x11/*.log')
     await p.keyboard.press('Enter')
     await p.waitForTimeout(1500)
     console.log((await text()).slice(-800))
   }
 }
 if(!(await canvas.isVisible()))throw Error('No X display')
}finally{await browser.close()}
