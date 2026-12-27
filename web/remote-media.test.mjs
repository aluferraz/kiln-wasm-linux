import {chromium} from 'playwright'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'

const fixture = (...args) => [...execFileSync('ffmpeg',['-v','error','-f','lavfi','-i',...args,'pipe:1'])]
const h264=fixture('color=red:size=1280x720:rate=30','-frames:v','1','-c:v','libx264','-colorspace','smpte170m','-color_primaries','smpte170m','-color_trc','smpte170m','-tune','zerolatency','-f','h264')
const opus=fixture('anullsrc=r=48000:cl=stereo','-frames:a','1','-c:a','libopus','-f','data','-map','0:a')
const browser=await chromium.launch({channel:'chrome',args:['--autoplay-policy=no-user-gesture-required']})
try {
  const page=await browser.newPage()
  await page.route('http://localhost/**',route=>route.request().url().endsWith('.js') ?
    route.fulfill({contentType:'text/javascript',body:readFileSync(new URL('./remote.js',import.meta.url))}):
    route.fulfill({contentType:'text/html',body:'<canvas width="1280" height="720"></canvas>'}))
  await page.goto('http://localhost/')
  const result=await page.evaluate(async({h264,opus})=>{
    const {media}=await import('./remote.js')
    const canvas=document.querySelector('canvas')
    const decoded=Promise.withResolvers()
    const timer=setTimeout(()=>decoded.reject(Error('Decoder timeout')),5000)
    let played=0
    const start=AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start=function(...args){
      played+=this.buffer.length
      return start.apply(this,args)
    }
    const sink=media(canvas,decoded.reject,decoded.resolve)
    const boundary=h264.findIndex((b,i)=>i>4 && b===1 && !h264[i-1] && !h264[i-2] && (h264[i+1]&31)===5)-2
    sink.video(Uint8Array.from(h264.slice(0,boundary)))
    sink.video(Uint8Array.from(h264.slice(boundary)))
    sink.audio(Uint8Array.from(opus))
    await decoded.promise
    clearTimeout(timer)
    await new Promise(r=>setTimeout(r,200))
    sink.close()
    return {pixel:[...canvas.getContext('2d').getImageData(0,0,1,1).data],played}
  },{h264,opus})
  console.log(result)
  assert.ok(result.pixel[0]>240 && result.pixel[1]<10 && result.played>0)
} finally {await browser.close()}
