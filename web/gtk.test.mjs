// The stock Nautilus executable, GL renderer, GTK and Wayland compositor
// run in an ARM64 container. Only the transport differs from the Wasm test.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawn,execFileSync} from 'node:child_process'
import {mkdirSync,symlinkSync,existsSync} from 'node:fs'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {WebSocketServer} from 'ws'
import {createServer} from 'vite'

const root=resolve(import.meta.dirname,'..')
const dir=resolve(root,'build/gtk/test-driver')
mkdirSync(dir,{recursive:true})
execFileSync('docker',['run','--rm','--network','none','--entrypoint','clang',
  '-v',root+'/graphics:/src:ro','-v',root+'/build/gl:/work:ro',
  '-v',root+'/build/gtk/usr/include:/headers:ro','-v',dir+':/output','kiln-arm64-build:llvm22',
  '-I/work','-I/work/usr/include','-I/headers','-DKILN_WAYLAND','-DKILN_GL_TEST','-D_GNU_SOURCE',
  '-O2','-fPIC','-shared','-fuse-ld=lld','-Wl,-Bsymbolic-functions','-Wall','-Werror',
  '/src/client.c','-o','/output/libEGL.so.1'],{stdio:'inherit'})
if(!existsSync(dir+'/libGLESv2.so.2'))symlinkSync('libEGL.so.1',dir+'/libGLESv2.so.2')
const server=await createServer({root:import.meta.dirname,server:{host:'127.0.0.1',port:0,hmr:false},
  plugins:[{name:'gtk-test',configureServer(s){
    s.middlewares.use('/probe',(_,res)=>{res.setHeader('Content-Type','text/html');res.end('<canvas></canvas>')})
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
  page.on('console',m=>{if(/INVALID_|GL error|shader ERROR/.test(m.text()))errors.push(m.text())})
  await page.goto(base+'probe')
  wss.once('connection',socket=>{
    child=spawn('docker',['run','--rm','-i','--network','none',
      '-v',root+'/graphics/tests:/test:ro','-v',dir+':/driver:ro',
      '-v',root+'/userspace/gnome:/gnome:ro','kiln-ubuntu-gui:compiler','sh','/test/wayland.sh'])
    child.stderr.on('data',data=>{stderr=(stderr+data).slice(-8192)})
    child.on('error',done.reject)
    child.on('close',()=>done.resolve())
    let pending=Buffer.alloc(0)
    child.stdout.on('data',data=>{
      pending=Buffer.concat([pending,data])
      while(pending.length>=48){
        const n=pending.readUInt32LE(0)+48
        if(n>8388656)return done.reject(Error('Bad GL packet'))
        if(pending.length<n)break
        socket.send(pending.subarray(0,n))
        pending=pending.subarray(n)
        calls++
      }
    })
    socket.on('message',data=>child.stdin.write(data))
    child.stdin.on('error',()=>{})
  })
  await page.evaluate(async path=>{
    const {context}=await import('/gl.js')
    window.framesSeen=[]
    const session=context(()=>{throw Error('Unexpected pbuffer')},{
      event(type,data){
        if(type==='GTK context')window.renderer=data
        if(type==='GTK frame')window.framesSeen.push(data)
        if(['GL error','shader','program'].includes(type))console.error('GL error',data)
      }})
    const socket=new WebSocket('ws://'+location.host+path)
    socket.binaryType='arraybuffer'
    socket.onmessage=({data})=>{
      const reply=session.execute(new Uint8Array(data,0,48),new Uint8Array(data,48))
      const n=reply.byteLength||0
      if(n>100000)window.colors=new Set(reply.slice(100000,350000)).size
      const packet=new Uint8Array(8+n)
      new Uint32Array(packet.buffer,0,2).set([typeof reply==='number'?reply:0,n])
      if(n)packet.set(reply,8)
      socket.send(packet)
    }
  },path)
  await Promise.race([done.promise,page.waitForFunction(()=>window.framesSeen.length>=2,null,{timeout:35000})])
  const state=await page.evaluate(()=>({renderer:window.renderer,frames:window.framesSeen,colors:window.colors}))
  console.log({calls,...state})
  assert.match(stderr,/Using renderer 'GskGLRenderer'/,stderr.slice(-1000))
  assert.ok(state.renderer&&!/swiftshader|llvmpipe|software/i.test(state.renderer))
  assert.ok(state.frames.length&&state.frames.every(f=>f.draws>0&&f.width>100&&f.height>100))
  assert.ok(state.colors>16)
  assert.deepEqual(errors,[])
}finally{
  if(child&&!child.killed)child.kill('SIGTERM')
  await browser.close()
  wss.close()
  await server.close()
}
