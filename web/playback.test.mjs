import {chromium} from 'playwright'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const origin=process.env.KILN_URL||'http://127.0.0.1:14182'
const generate=(...args)=>execFileSync('ffmpeg',['-v','error','-f','lavfi','-i',...args,'pipe:1'],{maxBuffer:20<<20})
const h264=generate('testsrc2=size=1280x720:rate=60','-frames:v','180','-c:v','libx264','-preset','veryfast','-tune','zerolatency','-b:v','6M','-x264-params','aud=1:keyint=60','-f','h264')
const opus=generate('anullsrc=r=48000:cl=stereo','-frames:a','1','-c:a','libopus','-f','data','-map','0:a')
const offsets=[]
for(let i=0;i<h264.length-5;i++)if(h264.readUInt32BE(i)===1 && (h264[i+4]&31)===9)offsets.push(i)
assert.equal(offsets.length,180)
const parts=[]
function record(type,bytes){
  const header=Buffer.alloc(5)
  header.write(type)
  header.writeUInt32LE(bytes.length,1)
  parts.push(header,bytes)
}
for(let i=0;i<offsets.length;i++){
  record('V',h264.subarray(offsets[i],offsets[i+1]))
  if(i%6!==5)record('A',opus)
}
const footage=Buffer.concat([Buffer.alloc(4),...parts])
footage.writeUInt32LE(footage.length-4,0)
const browser=await chromium.launch({channel:'chrome',args:['--autoplay-policy=no-user-gesture-required']})
try{
  const p=await browser.newPage()
  p.on('console',m=>console.log(m.text().slice(0,180)))
  p.on('pageerror',e=>console.log(e.message))
  for(const file of ['remote.js','playback.js'])await p.route('**/'+file,r=>r.fulfill({contentType:'text/javascript',body:readFileSync(new URL(file,import.meta.url))}))
  await p.route('**/fixture',r=>r.fulfill({body:footage}))
  await p.route('**/probe',r=>r.fulfill({body:readFileSync('build/chiaki/playback-probe')}))
  await p.goto(new URL('/healthz',origin).href)
  const run=p.evaluate(async desktop=>{
    const {createKernel}=await import('/kernel.js')
    const {listenPlayback}=await import('/playback.js')
    const vm=await createKernel({profile:desktop?'chiaki':'base',cpus:2,memoryMiB:desktop?2048:512,network:desktop})
    const canvas=document.createElement('canvas')
    canvas.width=1280;canvas.height=720;canvas.tabIndex=0
    document.body.replaceChildren(canvas)
    let count=0,samples=0,first,last
    let mediaFrame=false
    const texture=GPUDevice.prototype.importExternalTexture
    GPUDevice.prototype.importExternalTexture=function(desc){
      mediaFrame=desc.source.displayWidth===1280 && desc.source.displayHeight===720
      return texture.call(this,desc)
    }
    const submit=GPUQueue.prototype.submit
    GPUQueue.prototype.submit=function(...args){
      if(mediaFrame){count++;last=performance.now();first??=last;mediaFrame=false}
      return submit.apply(this,args)
    }
    const audioStart=AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start=function(...args){
      samples+=this.buffer.length
      return audioStart.apply(this,args)
    }
    const close=listenPlayback(vm.vsock,canvas,(s,active)=>{
      console.log(s)
      if(active)canvas.dataset.ready='yes'
    })
    const read=async url=>new Uint8Array(await (await fetch(url)).arrayBuffer())
    try {
      const cp=await vm.exec('/bin/sh',['-c','cat >/tmp/probe && chmod 755 /tmp/probe'],{input:await read('/probe')})
      if(cp.exitCode)throw Error(cp.stderr)
      const result=await vm.exec('/tmp/probe',[],{input:await read('/fixture'),signal:AbortSignal.timeout(45000)})
      return {count,samples,fps:(count-1)*1000/(last-first),result}
    } finally{close();await vm.stop()}
  },process.env.KILN_DESKTOP==='1')
  const ready=p.waitForSelector('[data-ready=yes]',{timeout:100000})
  if(await Promise.race([ready,run.then(()=>null)])){
    await p.keyboard.down('x')
    await p.waitForTimeout(120)
    await p.keyboard.up('x')
    await p.waitForTimeout(900)
    await p.locator('canvas').screenshot({path:'build/chiaki/gpu-frame.png'})
  }
  const result=await run
  console.log(result,footage.length)
  assert.equal(result.result.exitCode,0)
  assert.equal(result.count,180)
  assert.ok(result.samples>0 && result.fps>=55)
}finally{await browser.close()}
