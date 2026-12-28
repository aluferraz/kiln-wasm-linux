import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {chromium} from 'playwright'

const modules=new Map()
for(const name of ['qt-menu.js','xinput.js'])
  modules.set('/'+name,await readFile(new URL(name,import.meta.url)))
const server=createServer((req,res)=>{
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'unsafe-inline'")
  if(modules.has(req.url))return res.writeHead(200,{'Content-Type':'text/javascript'}).end(modules.get(req.url))
  res.writeHead(200,{'Content-Type':'text/html'}).end(
    '<style>body{margin:0}canvas{width:600px;height:300px;object-fit:contain}</style><canvas tabindex="0"></canvas>')
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
let browser
try{
  browser=await chromium.launch(existsSync('/Applications/Google Chrome.app')?{channel:'chrome'}:{})
  const {gpu}=await (await browser.newBrowserCDPSession()).send('SystemInfo.getInfo')
  const status=gpu.featureStatus
  console.log('Qt menu browser GPU',gpu.devices[0].deviceString,{
    canvas:status['2d_canvas'],compositing:status.gpu_compositing,rasterization:status.rasterization
  })
  if(process.env.KILN_REQUIRE_GPU==='1'){
    assert.equal(status['2d_canvas'],'enabled')
    assert.equal(status.gpu_compositing,'enabled')
    assert.doesNotMatch(gpu.devices[0].deviceString,/swiftshader|llvmpipe/i)
  }
  const page=await browser.newPage()
  await page.goto('http://127.0.0.1:'+server.address().port)
  const result=await page.evaluate(async()=>{
    const {listenMenu}=await import('/qt-menu.js')
    const canvas=document.querySelector('canvas')
    const icon=document.createElement('canvas')
    icon.width=icon.height=2
    const ink=icon.getContext('2d')
    ink.fillStyle='blue'
    ink.fillRect(0,0,2,2)
    const base={m:[1,0,0,1,0,0],alpha:1,clips:[],fill:'white',stroke:null,width:1}
    const frame=[
      {...base,op:'rect',x:0,y:0,w:800,h:600},
      {...base,op:'path',d:'M0 0H80V80H0Z',m:[1,0,0,1,20,10],fill:'red',rule:'nonzero',
        clips:['M30 0H100V100H30Z','M0 0H50V100H0Z']},
      {...base,op:'image',src:icon.toDataURL(),sx:0,sy:0,sw:2,sh:2,x:120,y:0,w:20,h:20},
      {...base,op:'text',x:0,y:160,font:'24px sans-serif',text:'Qt menu',fill:'black'}
    ]
    const body=new TextEncoder().encode(JSON.stringify(frame))
    const header=new Uint8Array(4)
    new DataView(header.buffer).setUint32(0,body.length,true)
    const chunks=[header,body]
    let accept,port,resolveFrame,finish
    window.packets=[]
    window.errors=[]
    const ready=new Promise(resolve=>{resolveFrame=resolve})
    const stream={
      readExactly:n=>chunks.shift()??new Promise(resolve=>{finish=resolve}),
      write:bytes=>packets.push(Array.from(new Uint32Array(bytes.buffer))),
      close:()=>finish?.(new Uint8Array())
    }
    const device={listen:(n,fn)=>{
      port=n
      accept=fn
      return {close:()=>{window.stopped=true}}
    }}
    window.cleanup=listenMenu(device,canvas,resolveFrame,e=>errors.push(e.message))
    await accept({...stream,readExactly:()=>Uint8Array.of(255,255,255,255)})
    window.done=accept(stream)
    const info=await Promise.race([ready,done.then(()=>{throw Error(errors.join(', '))})])
    // Read a copy so the presentation canvas stays eligible for GPU raster.
    const copy=new OffscreenCanvas(800,600).getContext('2d',{willReadFrequently:true})
    copy.drawImage(canvas,0,0)
    const pixel=x=>Array.from(copy.getImageData(x,15,1,1).data)
    return {port,info,errors,pixels:[25,35,55,125].map(pixel),
      text:copy.getImageData(0,130,120,40).data.some(v=>v<100)}
  })
  assert.equal(result.port,4296)
  assert.equal(result.info.commands,4)
  assert.deepEqual(result.errors,['Invalid Qt frame length'])
  assert.deepEqual(result.pixels,[[255,255,255,255],[255,0,0,255],[255,255,255,255],[0,0,255,255]])
  assert(result.text)
  await page.mouse.click(175,75)
  await page.keyboard.press('Enter')
  const packets=await page.evaluate(()=>window.packets)
  assert.deepEqual(packets.slice(-5),[[1,306,200],[2,1,1],[2,1,0],[3,0xff0d,1],[3,0xff0d,0]])
  await page.evaluate(async()=>{cleanup();cleanup();await done})
  await page.keyboard.press('Escape')
  assert.deepEqual(await page.evaluate(()=>[stopped,window.packets]),[true,packets])
  console.log('Qt paths, clips, images, text, input and cleanup passed')
}finally{
  await browser?.close()
  server.close()
}
