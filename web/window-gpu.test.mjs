import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'

test('hardware X11 composition, XShape, damage, move, resize and release',async t=>{
  const browser=await chromium.launch(existsSync('/Applications/Google Chrome.app')?{channel:'chrome'}:{})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  const source=await readFile(new URL('./window-gpu.js',import.meta.url))
  await page.route('http://localhost/**',route=>route.fulfill(
    route.request().url().endsWith('.js')?{body:source,contentType:'text/javascript'}:
      {body:'<canvas></canvas>',contentType:'text/html'}))
  await page.goto('http://localhost/')
  const result=await page.evaluate(async()=>{
    const {windowGPU}=await import('./window-gpu.js')
    let accept,port,stopped=false
    const device={listen(p,fn){port=p;accept=fn;return{close(){stopped=true}}}}
    const canvas=document.querySelector('canvas')
    const copy=new OffscreenCanvas(4,2).getContext('2d')
    const frames=[],errors=[],acks=[]
    const stop=windowGPU(device,canvas,(width,height,stats)=>{
      copy.drawImage(canvas,0,0)
      frames.push({width,height,...stats,pixels:Array.from(copy.getImageData(0,0,4,2).data)})
    },err=>errors.push(err.message))
    const words=(...values)=>new Uint8Array(Uint32Array.from(values).buffer)
    const run=async(...data)=>{
      let closed=false
      await accept({
        readExactly:async n=>{
          const block=data.shift()
          if(block?.length!==n)throw Error('Unexpected read '+n)
          return block
        },
        write:async b=>acks.push(...b),
        close(){closed=true}
      })
      if(!closed)throw Error('Stream left open')
    }
    const red=0x00ff0000,blue=0x7f0000ff,green=0x0000ff00
    await run(
      words(2,1,0,0,4,2),words(1,1,0,0,4,2),words(...Array(8).fill(red)),
      words(2,2,0,0,3,2),words(1,2,0,0,3,2),words(...Array(6).fill(blue)),
      words(5,2,0,0,2,0),words(-1,0,3,1,2,1,2,1),
      words(4,0,0,0,2,0),words(1,0,0,2,-1,0),
      words(1,2,1,1,1,1),words(green),words(5,2,0,0,0xffffffff,0),
      words(4,0,0,0,2,0),words(1,0,0,2,1,0),
      words(4,0,0,0,2,0),words(2,1,0,1,0,0),
      words(3,1,0,0,0,0),words(2,2,0,0,1,1),words(1,2,0,0,1,1),words(green),
      words(4,0,0,0,1,0),words(2,3,1),
      words(1,2,-1,0,1,1))
    await run(words(2,1,0,0,4097,1))
    await run(words(4,0,0,0,257,0))
    await run(words(2,1,0,0,1,1),words(3,1,0,0,0,0),words(4,0,0,0,1,0),words(1,0,0))
    Object.defineProperty(navigator,'gpu',{value:{requestAdapter:async()=>({info:{isFallbackAdapter:true}})}})
    await run()
    stop()
    stop()
    return {port,stopped,errors,frames,acks}
  })
  assert.equal(result.port,4292)
  assert.ok(result.stopped)
  assert.deepEqual(result.errors,['Invalid X11 damage region','Invalid X11 texture allocation',
    'Invalid X11 stack size','Unknown X11 window in stack','X11 compositor requires hardware WebGPU'])
  assert.deepEqual(result.acks,[1,1,1,1])
  const [first]=result.frames
  console.log('Hardware WebGPU',first.vendor,first.architecture)
  assert.deepEqual([first.width,first.height],[1024,640])
  assert.deepEqual(result.frames.map(f=>[f.frames,f.windows,f.uploadedBytes]),[[1,2,56],[2,2,60],[3,2,60],[4,1,64]])
  const r=[255,0,0,255],b=[0,0,255,255],g=[0,255,0,255],k=[0,0,0,255]
  assert.deepEqual(result.frames.map(f=>f.pixels),[
    [b,r,r,r,r,b,r,r],[r,b,b,b,r,b,g,b],[r,r,r,r,r,r,r,r],[k,k,k,k,k,k,k,g]
  ].map(frame=>frame.flat()))
})
