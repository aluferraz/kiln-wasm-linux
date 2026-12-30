import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {windowGPU} from './window-gpu.js'

test('the compositor validates dimensions before registering its listener',()=>{
  for(const width of [0,-1,4097,480.2,Infinity,'480']){
    assert.throws(()=>windowGPU(null,null,null,null,{width}),/Invalid X11 viewport/)
  }
})

test('portrait X11 compositor prefers WebGPU, uses hardware WebGL 2 when needed and refuses software',async t=>{
  const browser=await chromium.launch(existsSync('/Applications/Google Chrome.app')?{channel:'chrome'}:{})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  const source=await readFile(new URL('./window-gpu.js',import.meta.url))
  await page.route('http://localhost/**',route=>route.fulfill(
    route.request().url().endsWith('.js')?{body:source,contentType:'text/javascript'}:
      {body:'<html></html>',contentType:'text/html'}))
  await page.goto('http://localhost/')
  const result=await page.evaluate(async()=>{
    const {windowGPU}=await import('./window-gpu.js')
    const words=(...values)=>new Uint8Array(Uint32Array.from(values).buffer)
    const red=0x00ff0000,green=0x0000ff00,blue=0x7f0000ff
    async function run(mode,width=480){
      let accept,ack=0,closed=false
      const canvas=document.createElement('canvas')
      const errors=[],frames=[]
      if(mode==='unavailable')Object.defineProperty(navigator,'gpu',{configurable:true,value:undefined})
      if(mode==='fallback')Object.defineProperty(navigator,'gpu',{configurable:true,value:{
        requestAdapter:async()=>({info:{isFallbackAdapter:true}})
      }})
      if(mode==='software'){
        const context=canvas.getContext.bind(canvas)
        canvas.getContext=(type,opts)=>{
          const gl=context(type,opts)
          const get=gl.getParameter.bind(gl)
          const renderer=gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL??gl.RENDERER
          gl.getParameter=key=>key===renderer?'ANGLE (Google, SwiftShader Device)':get(key)
          return gl
        }
      }
      const device={listen(port,fn){accept=fn;return {close(){}}}}
      const copy=new OffscreenCanvas(4,2).getContext('2d')
      const stop=windowGPU(device,canvas,(w,h,stats)=>{
        copy.drawImage(canvas,4-width,2-h)
        frames.push({w,h,...stats,pixels:Array.from(copy.getImageData(0,0,4,2).data)})
      },e=>errors.push(e.message),{webgl:true,width,height:640})
      const x=width-4,y=638
      const data=[
        words(2,1,0,0,4,2),words(1,1,0,0,4,2),words(...Array(8).fill(red)),
        words(2,2,0,0,3,2),words(1,2,0,0,3,2),words(...Array(6).fill(blue)),
        words(5,2,0,0,2,0),words(-1,0,3,1,2,1,2,1),
        words(4,0,0,0,2,0),words(1,x,y,2,x+1,y),
        words(1,2,1,1,1,1),words(green),words(5,2,0,0,0xffffffff,0),
        words(4,0,0,0,2,0),words(1,x,y,2,x+1,y),
        words(4,0,0,0,2,0),words(1,x,y,2,width,y),
        words(3,1,0,0,0,0),words(2,2,0,0,1,1),words(1,2,0,0,1,1),words(green),
        words(4,0,0,0,1,0),words(2,width-1,y+1),
        words(1,2,-1,0,1,1)
      ]
      await accept({
        async readExactly(n){
          const bytes=data.shift()
          if(bytes?.length!==n)throw Error('Unexpected X11 read')
          return bytes
        },
        async write(bytes){ack+=bytes[0]},
        close(){closed=true}
      })
      stop()
      return {frames,ack,errors,closed}
    }
    return [await run('preferred'),await run('unavailable'),await run('fallback',1024),await run('software')]
  })
  for(const [i,run] of result.entries()){
    assert.ok(run.closed)
    if(i===3){
      assert.equal(run.ack,0)
      assert.deepEqual(run.errors,['X11 compositor requires hardware WebGL 2'])
      continue
    }
    assert.deepEqual(run.errors,['Invalid X11 damage region'])
    assert.equal(run.ack,1)
    const [frame]=run.frames
    console.log(frame.api??'WebGPU',frame.vendor,frame.architecture)
    assert.equal(frame.api,i?'WebGL2':undefined)
    assert.deepEqual([frame.w,frame.h],[i===2?1024:480,640])
    assert.deepEqual(run.frames.map(f=>[f.frames,f.windows,f.uploadedBytes]),[[1,2,56],[2,2,60],[3,1,60],[4,1,64]])
    const r=[255,0,0,255],b=[0,0,255,255],g=[0,255,0,255],k=[0,0,0,255]
    assert.deepEqual(run.frames.map(f=>f.pixels),[
      [r,b,b,r,r,r,r,b],[r,b,b,b,r,b,g,b],[r,r,r,r,r,r,r,r],[k,k,k,k,k,k,k,g]
    ].map(p=>p.flat()))
  }
})
