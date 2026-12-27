// Opt-in end-to-end test. Supply a real ARM64 Debian image, Linux display,
// and the same input transport as the browser. No host X server is needed.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {displayDevice} from '../web/display.js'
import {distroDevice} from '../web/distro.js'
import {bootMachine, consoleDevice, entropyDevice, vsockDevice} from '../web/.lowland/machine/index.ts'

test('X11 clients reach Linux scanout and accept keyboard events', {timeout:300000}, async t => {
  const asset = file => readFile(new URL('../build/'+file,import.meta.url))
  const initcpio = await asset(process.env.KILN_TEST_INIT || 'init.cpio')
  const vsock = vsockDevice()
  const input = Promise.withResolvers()
  const windows = Promise.withResolvers()
  const changed = Promise.withResolvers()
  let initial = 0, sent = false, log = ''
  const listener = vsock.listen(4290,async stream=>{
    input.resolve(stream)
    await stream.readExactly(1)
  })
  const display = displayDevice(({width,height,rgba})=>{
    if (width!==800 || height!==600) return
    // Match the interiors of two different X clients. Exclude the
    // window manager's title bars from the terminal glyph count.
    let terminal = 0, clock = 0, glyphs = 0
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=(y*width+x)*4
      const rgb=(rgba[i]<<16)|(rgba[i+1]<<8)|rgba[i+2]
      if(x<540 && rgb===0x101c2a) terminal++
      if(x>540 && rgb===0xf3ece0) clock++
      if(x<540 && y<160 && rgb===0xf3ece0) glyphs++
    }
    if(terminal<100000 || clock<12000 || glyphs<100) return
    if (!sent) {
      initial=glyphs
      windows.resolve()
    } else if (glyphs>initial+32) changed.resolve(rgba)
  })
  const port = consoleDevice(new ReadableStream(),new WritableStream({write(data) {
    log += Buffer.from(data).toString()
    if (process.env.KILN_BOOT_LOG) process.stdout.write(data)
  }}))
  const vm = await bootMachine({cpus:1,maxPages:1200*16,initcpio,
    args:['quiet','kiln.distro=desktop'],
    plugins:[port,entropyDevice(),vsock,display,distroDevice(await asset('desktop.erofs'))]})
  const stop=()=>vm.close()
  t.signal.addEventListener('abort', stop)
  try {
    const ended=vm.closed.then(()=>{ throw Error(log.slice(-2000)) })
    const [stream]=await Promise.race([Promise.all([input.promise,windows.promise]),ended])
    assert.ok(log.includes('KILN_READY'),log)
    t.diagnostic('Xvfb, xterm and xclock reached the 800x600 scanout')
    const events=[1,150,120,2,1,1,2,1,0]
    for(const c of 'kilnkiln')events.push(3,c.charCodeAt(0),1,3,c.charCodeAt(0),0)
    sent=true
    await stream.write(new Uint8Array(new Uint32Array(events).buffer))
    const pixels=await Promise.race([changed.promise,ended])
    if(process.env.KILN_SCREEN_DUMP)await writeFile(process.env.KILN_SCREEN_DUMP,pixels)
    assert.equal(pixels.byteLength,800*600*4)
  }finally{
    t.signal.removeEventListener('abort',stop)
    listener.close()
    stop()
  }
})
