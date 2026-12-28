// Measure a real JWM window move. Never modify or sample the user's guest disk.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
const browser=await chromium.launch({channel:'chrome'})
try{
  const p=await browser.newPage({viewport:{width:1460,height:960}})
  await p.goto(new URL('/?distro=ubuntu-gui&data=0&net=0',process.env.KILN_URL||'http://localhost:4173/').href)
  const screen=p.locator('#ubuntuOutput')
  await p.waitForFunction(()=>+document.querySelector('#ubuntuOutput').dataset.windows>=3,null,{timeout:90000})
  await p.waitForTimeout(4000)
  const r=await screen.boundingBox(),s=Math.min(r.width/1024,r.height/640)
  const move=(x,y)=>p.mouse.move(r.x+r.width/2+(x-512)*s,r.y+r.height/2+(y-320)*s)
  const stats=()=>screen.evaluate(c=>({...c.dataset}))
  async function terminalLeft(name){
    const png=await screen.screenshot({path:'build/window-'+name+'.png'})
    return p.evaluate(async encoded=>{
      const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],{type:'image/png'}))
      const ctx=new OffscreenCanvas(bitmap.width,bitmap.height).getContext('2d')
      ctx.drawImage(bitmap,0,0)
      const {data,width,height}=ctx.getImageData(0,0,bitmap.width,bitmap.height)
      bitmap.close()
      for(let x=0;x<width;x++){
        let matches=0
        for(let y=0;y<height;y++){
          const i=4*(y*width+x)
          if(data[i]===48&&data[i+1]===10&&data[i+2]===36)matches++
        }
        if(matches>height*.25)return x
      }
      throw Error('Terminal not visible')
    },png.toString('base64'))
  }
  const start=await stats()
  const before=await terminalLeft('before')
  await move(240,116)
  await p.mouse.down()
  await p.waitForTimeout(200)
  await move(340,176)
  await p.waitForTimeout(250)
  await move(400,196)
  await p.waitForTimeout(300)
  await p.mouse.up()
  await p.waitForTimeout(1000)
  const end=await stats()
  const dx=(await terminalLeft('after')-before)/s
  assert.ok(Math.abs(dx-160)<4, 'Unexpected movement '+dx)
  console.log({start,end,dx})
  assert.ok(+end.frames>+start.frames)
  assert.ok(+end.windows>=3)
}finally{await browser.close()}
