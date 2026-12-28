import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'

const server=await createServer({root:fileURLToPath(new URL('.',import.meta.url)),server:{host:'127.0.0.1',port:0}})
await server.listen()
const browser=await chromium.launch({channel:'chrome'})
try{
  const p=await browser.newPage()
  await p.route('**/offscreen.html',r=>r.fulfill({contentType:'text/html',headers:{
    'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'
  },body:'<input type=file><canvas width="1024" height="640"></canvas>'}))
  await p.goto(server.resolvedUrls.local[0]+'offscreen.html')
  if(process.env.KILN_ISO)await p.locator('input').setInputFiles(process.env.KILN_ISO)
  const result=await p.evaluate(async()=>{
    const {createKernel}=await import('/kernel.js')
    const {listenGL}=await import('/gl.js')
    const {vsockDevice}=await import('/.lowland/machine/index.ts')
    const device=vsockDevice(),canvas=document.querySelector('canvas'),frames=[],events=[]
    const listener=listenGL(device,()=>{throw Error('unexpected pbuffer')},{
      canvas,event:(...args)=>events.push(args),frame:stats=>frames.push(stats)
    })
    const ubuntuISO=document.querySelector('input').files[0]
    if(ubuntuISO){
      const {ubuntuLayers}=await import('/canonical.js')
      const {layers}=await (await fetch('/ubuntu-26.10.json')).json()
      const pos=layers[0].offset
      const damaged=new Blob([ubuntuISO.slice(0,pos),new Uint8Array([0]),ubuntuISO.slice(pos+1)])
      for(const [file,expected] of [[new Blob(),'Expected ubuntu'],[damaged,'Chunk checksum mismatch']]){
        try{await ubuntuLayers(file);throw Error('Accepted invalid ISO')}
        catch(e){if(!e.message.includes(expected))throw e}
      }
    }
    const start=performance.now()
    const vm=await createKernel({ubuntuISO,profile:'ubuntu-gui',vsock:device,cpus:2,memoryMiB:2048})
    try{
      const bootMs=performance.now()-start
      if(ubuntuISO){
        const check=await vm.exec('/bin/sh',['-ec',`
          . /etc/os-release
          test "$VERSION_ID" = 26.10
          test -x /usr/bin/gnome-shell
          test -x /usr/bin/nautilus
          /run/busybox grep -q 'lowerdir=/standard:/lower' /proc/mounts
        `])
        if(check.exitCode!==0)throw Error('ISO desktop check failed '+JSON.stringify(check))
      }
      const r=await vm.exec('/opt/kiln-gl/bin/gl-demo-gnu',['--surfaceless','--stress'],{
        env:{LD_LIBRARY_PATH:'/opt/kiln-gl/lib'},signal:AbortSignal.timeout(30000)})
      const ctx=new OffscreenCanvas(1024,640).getContext('2d')
      ctx.drawImage(canvas,0,0)
      return {bootMs,r,frames,events,pixel:[...ctx.getImageData(512,320,1,1).data]}
    }finally{listener.close();await vm.stop()}
  })
  console.log(result)
  assert.equal(result.r.exitCode,0)
  assert.equal(result.frames.length,1)
  assert.equal(result.frames[0].draws,129)
  assert.deepEqual(result.pixel.slice(0,3),[255,102,51])
}finally{await browser.close();await server.close()}
