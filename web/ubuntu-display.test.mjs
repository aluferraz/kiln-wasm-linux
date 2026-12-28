import assert from 'node:assert/strict'
import {test} from 'node:test'
import {ubuntuDisplay} from './ubuntu-display.js'
const words=(...a)=>new Uint8Array(Uint32Array.from(a).buffer)
test('X11 viewer converts only damaged BGRX pixels and rejects overflowing regions',async()=>{
  let accept,fail,ended=false,listener=false
  const device={listen(port,fn){assert.equal(port,4291);accept=fn;return{close(){listener=true}}}}
  const frames=[]
  const canvas={getContext(){return{putImageData(image,x,y){frames.push({x,y,bytes:Array.from(image.data)})}}}}
  const stop=ubuntuDisplay(device,canvas,()=>{},e=>{fail=e})
  const data=[words(1024,640),words(12,17,2,1),Uint8Array.of(3,2,1,0,255,0,1,0),words(1023,2,2,1)]
  const prev=globalThis.ImageData
  globalThis.ImageData=class{constructor(data,w,h){assert.equal(data.length,w*h*4);this.data=data}}
  try{
    await accept({readExactly:async()=>data.shift(),close(){ended=true}})
    assert.deepEqual(frames,[{x:12,y:17,bytes:[1,2,3,255,1,0,255,255]}])
    assert.match(fail.message,/damage region/)
    stop()
    assert.ok(ended&&listener)
  }finally{globalThis.ImageData=prev}
})
