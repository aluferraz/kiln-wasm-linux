import test from 'node:test'
import assert from 'node:assert/strict'
import {gdmProgress} from './gdm-progress.js'

test('short serial lines can be split and never mark the desktop ready',()=>{
  const labels=[], p=gdmProgress(([title])=>labels.push(title))
  const bytes=new TextEncoder()
  p.start()
  for(const part of ['Reached target gra…aphical Interface.\nStar','tup finished in 32.076s.'])p.output(bytes.encode(part))
  p.graphics()
  p.output(bytes.encode('Startup finished in 32.076s.'))
  p.input()
  p.finish()
  p.failed()
  assert.deepEqual(labels,['Starting Ubuntu services','Waiting for GNOME Shell','Starting the desktop','GNOME input connected'])
})
test('graphics failure survives unrelated service output',()=>{
  let heading
  const p=gdmProgress(([title])=>heading=title)
  p.failed()
  p.output(new TextEncoder().encode('Startup finished in 1s.'))
  p.graphics()
  assert.equal(heading,'Graphics unavailable')
})

test('hardware context creation failures reach the monitor',async t=>{
  // The graphics module imports its Vulkan shader translator via Vite's ?url.
  const {createServer}=await import('vite')
  const server=await createServer({root:import.meta.dirname,configFile:false,
    server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true}})
  t.after(()=>server.close())
  const {context}=await server.ssrLoadModule('/gl.js')
  const {api}=await import('./gl-api.js')
  const header=new Uint32Array(12)
  header.set([0,Object.keys(api).indexOf('initialize'),800,600,0,1])
  const events=[]
  const monitor={canvas:{width:800,height:600},event:kind=>events.push(kind)}
  const previous=globalThis.OffscreenCanvas
  t.after(()=>{
    if(previous===undefined)delete globalThis.OffscreenCanvas
    else globalThis.OffscreenCanvas=previous
  })
  for(const fn of [()=>null,()=>{throw Error('no context')},()=>({
    getExtension:()=>null,getParameter:()=>'SwiftShader'
  })]){
    globalThis.OffscreenCanvas=class {getContext=fn}
    assert.equal(context(null,monitor).execute(new Uint8Array(header.buffer),new Uint8Array()),0)
  }
  assert.deepEqual(events,['context failed','context failed','context failed'])
})
