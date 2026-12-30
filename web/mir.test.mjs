// Run the packaged ARM64 Lomiri shell and QtMir against Chrome WebGL.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawn,execFileSync} from 'node:child_process'
import {writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {WebSocketServer} from 'ws'
import {createServer} from 'vite'
import {api} from './gl-api.js'
const methods=Object.keys(api), packets=[]

const root=resolve(import.meta.dirname,'..')
const dir=resolve(root,'build/touch/test-egl')
execFileSync('bash',['graphics/mir-build.sh'],{cwd:root,stdio:'inherit',env:{...process.env,KILN_GL_TEST:'1',KILN_MIR_DEST:dir}})
const nativeApp=process.env.KILN_MIR_BACKEND==='webgl'
const appDir=resolve(root,'build/touch/test-app-egl')
if(nativeApp)execFileSync('bash',['graphics/mir-app-build.sh'],{cwd:root,stdio:'inherit',env:{...process.env,KILN_GL_TEST:'1',KILN_MIR_APP_DEST:appDir}})
const name='kiln-mir-'+randomUUID()
const server=await createServer({root:import.meta.dirname,server:{host:'127.0.0.1',port:0,hmr:false},
  plugins:[{name:'mir-test',configureServer(s){
    s.middlewares.use('/probe',(_,res)=>{res.setHeader('Content-Type','text/html');res.end('<canvas width="360" height="720"></canvas>')})
  }}]})
await server.listen()
const browser=await chromium.launch({channel:'chrome'})
const base=server.resolvedUrls.local[0]
const path='/test-'+randomUUID()
const wss=new WebSocketServer({server:server.httpServer,path,verifyClient:i=>i.origin===new URL(base).origin})
let child,stderr='',calls=0
const done=Promise.withResolvers(),errors=[]
try{
  const page=await browser.newPage()
  page.on('pageerror',e=>done.reject(e))
  page.on('console',m=>{if(/INVALID_|GL error|shader ERROR/.test(m.text())&&errors.length<20)errors.push(m.text())})
  await page.goto(base+'probe')
  wss.once('connection',socket=>{
    child=spawn('docker',['run','--rm','-i','--network','none',
      '-v',root+'/graphics/tests:/test:ro','-v',dir+':/driver:ro',
      ...(nativeApp?['-v',appDir+':/app-driver:ro']:[]),
      '--name',name,'--entrypoint','bash','kiln-touch:base','/test/mir.sh'])
    child.stderr.on('data',data=>{stderr=(stderr+data).slice(-500000)})
    child.on('error',done.reject)
    child.on('close',()=>done.resolve())
    forward(socket,child)
  })
  function forward(socket,child){
    let pending=Buffer.alloc(0)
    child.stdout.on('data',data=>{
      pending=Buffer.concat([pending,data])
      while(pending.length>=48){
        const n=pending.readUInt32LE(0)+48
        if(n>8388656)return done.reject(Error('Bad GL packet'))
        if(pending.length<n)break
        if(process.env.KILN_MIR_PACKETS && packets.length<80000){
          const u=Array.from({length:12},(_,i)=>pending.readUInt32LE(i*4))
          packets.push(methods[u[1]]+' '+u.slice(2).map(v=>v.toString(16)).join(' '))
        }
        socket.send(pending.subarray(0,n))
        pending=pending.subarray(n)
        calls++
      }
    })
    socket.on('message',data=>child.stdin.write(data))
    child.stdin.on('error',()=>{})
  }
  await page.evaluate(async path=>{
    const {context}=await import('/gl.js')
    window.framesSeen=[]
    window.connectGL=()=>{
      const session=context(()=>{throw Error('Unexpected pbuffer')},{
        canvas:document.querySelector('canvas'),touch:true,
        event(type,data){
          if(type==='context')window.renderer=data
          if(type==='GTK context')window.appRenderer=data
          if(type==='GTK frame')window.appFrame=data
          if(['GL error','shader','program','context failed'].includes(type))console.error('GL error',data)
        },
        frame(state){window.framesSeen.push(state.draws)}
      })
      const socket=new WebSocket('ws://'+location.host+path)
      socket.binaryType='arraybuffer'
      socket.onmessage=({data})=>{
        const reply=session.execute(new Uint8Array(data,0,48),new Uint8Array(data,48))
        const n=reply.byteLength||0
        const packet=new Uint8Array(8+n)
        new Uint32Array(packet.buffer,0,2).set([typeof reply==='number'?reply:0,n])
        if(n)packet.set(reply,8)
        socket.send(packet)
      }
    }
    window.connectGL()
  },path)
  await Promise.race([done.promise,page.waitForFunction(()=>window.framesSeen.length>=2,null,{timeout:20000})])
  await page.waitForTimeout(3500)
  const state=await page.evaluate(()=>({
    renderer:window.renderer,frames:window.framesSeen,
    colors:new Set(new Uint32Array(document.querySelector('canvas').getContext('2d').getImageData(0,0,360,720).data.buffer)).size
  }))
  await page.locator('canvas').screenshot({path:dir+'/mir.png'})
  console.log({calls,...state})
  assert.match(stderr,/MirServer created|Selected display driver: mir:x11/)
  assert.ok(state.renderer&&!/swiftshader|llvmpipe|software/i.test(state.renderer))
  assert.ok(state.frames.some(n=>n>0))
  assert.ok(state.colors>32)
  if(process.env.KILN_TEST_CALCULATOR==='1'){
    if(nativeApp){
      const connected=new Promise(resolve=>wss.once('connection',socket=>{
        forward(socket,spawn('docker',['exec','-i',name,'python3','/test/wayland-relay.py','--app']))
        resolve()
      }))
      await page.evaluate(()=>window.connectGL())
      await Promise.race([connected,page.waitForTimeout(5000).then(()=>{throw Error('App GL relay timed out')})])
      execFileSync('docker',['exec',name,'bash','-ec','for i in {1..100};do test ! -S /tmp/testgl-app || exit 0;sleep .05;done;exit 1'])
    }
    const app=spawn('docker',['exec','-u','ubuntu',name,'bash','-ec',`
      export XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-0
      export DBUS_SESSION_BUS_ADDRESS=$(cat "$XDG_RUNTIME_DIR/guest-bus")
      export XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=Lomiri
      export GRID_UNIT_PX=8 NATIVE_ORIENTATION=Portrait QT_WAYLAND_FORCE_DPI=96 UITK_ICON_THEME=suru
      export QT_QPA_PLATFORM=wayland QT_WAYLAND_DISABLE_WINDOWDECORATION=1 LP_NUM_THREADS=1
      ${nativeApp?'export LD_LIBRARY_PATH=/app-driver QSG_RENDER_LOOP=basic QSG_INFO=1':process.env.KILN_MIR_BACKEND==="software"?"export QT_QUICK_BACKEND=software":"export LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=softpipe"}
      exec lomiri-calculator-app`])
    app.stderr.on('data',data=>{stderr=(stderr+data).slice(-500000)})
    app.on('error',done.reject)
    await page.waitForTimeout(4000)
    await page.locator('canvas').screenshot({path:dir+'/calculator.png'})
    if(nativeApp){
      const info=await page.evaluate(()=>({renderer:window.appRenderer,frame:window.appFrame}))
      console.log(info)
      assert.ok(info.renderer&&!/swiftshader|llvmpipe|software/i.test(info.renderer))
      assert.ok(info.frame?.draws>0,'Expected hardware-rendered Wayland frame')
    }
    assert.match(stderr,/lomiri-calculator-app.qml/)
    assert.equal(app.exitCode,null)
    const bright=await page.evaluate(()=>{
      const pixels=document.querySelector('canvas').getContext('2d').getImageData(90,150,240,170).data
      let sum=0
      for(let i=0;i<pixels.length;i+=4)if(Math.min(pixels[i],pixels[i+1],pixels[i+2])>200)sum++
      return sum
    })
    console.log({bright})
    assert.ok(bright>10000,'Expected the bright Calculator window')
  }
  assert.deepEqual(errors,[])
}finally{
  writeFileSync(dir+'/mir.log',stderr)
  if(packets.length)writeFileSync(dir+'/packets.log',packets.join('\n'))
  if(errors.length)console.error(errors)
  if(child&&child.exitCode===null)try{execFileSync('docker',['rm','-f',name],{stdio:'ignore'})}catch{}
  await browser.close()
  wss.close()
  await server.close()
}
