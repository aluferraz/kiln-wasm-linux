import test from 'node:test'
import assert from 'node:assert/strict'
import {readKernelTrace} from '../web/kernel-trace.js'
import {analyze} from '../tools/trace-report.mjs'

test('trace reader waits for publication, strips unsafe names and accounts for wrap',()=>{
  const ptr=32,capacity=32768
  const memory=new WebAssembly.Memory({initial:32,maximum:32,shared:true})
  const head=new Uint32Array(memory.buffer,ptr,514)
  head[1]=capacity|65536
  const events=[]
  const read=readKernelTrace({memory,profileAddress:()=>ptr},(name,args)=>events.push({name,...args}))
  const record=new Uint32Array(memory.buffer,ptr+2312,14)
  record.set([0,1,7,7,1,9,5000000,0])
  new Uint8Array(memory.buffer,ptr+2312+32,16).set(new TextEncoder().encode('/secret/path'))
  Atomics.store(head,0,1)
  read(true)
  assert.equal(events.at(-1).unpublished,1)
  Atomics.store(record,0,1)
  Atomics.store(head,256,42)
  new Uint32Array(memory.buffer,ptr+2056,64)[2]=21
  read(true)
  const published=events.find(e=>e.name==='kernel')
  assert.deepEqual(published.records,[[5,1,7,7,1,9,0]])
  assert.deepEqual(published.labels,[[1,7,7,'guest']])
  assert.equal(events.at(-1).calls[254],42)
  assert.deepEqual(events.at(-2).ops[2],[21,0,0,0])
  assert.ok(!JSON.stringify(events).includes('secret'))
  Atomics.store(head,0,capacity+5)
  read(true)
  assert.equal(events.at(-1).lost,4)
})
test('phase attribution clips CPU slices and distinguishes wake delay from runtime',()=>{
  const {summary,traceEvents}=analyze([
    {ts:100,name:'navigation'}, {ts:105,name:'panel-visible'},
    {ts:106,name:'open-request',cycle:0},
    {ts:110,name:'jit',worker:'a',task:'files',compileMs:1,bindMs:0.5,durationMs:3},
    {ts:114,name:'gpu-readback',durationMs:2},
    {ts:116,name:'open-visible',cycle:0,durationMs:10},
    {ts:119,name:'kernel',lost:0,labels:[[0,8,8,'files'],[0,7,7,'shell']],records:[
      [101,1,0,0,0,7,0],[103,2,8,8,0,7,0],[108,1,7,7,0,8,1],
      [117,1,8,8,0,0,1],[118,3,8,8,0,98,5]]},
    {ts:120,name:'timing-end'}
  ])
  assert.deepEqual(summary.phases[1].scheduledMs,{files:8,shell:2})
  assert.equal(summary.phases[1].readbackMs,2)
  assert.equal(summary.phases[1].jit.compileMs,1)
  assert.equal(traceEvents.find(e=>e.cat==='queue').dur,5000)
  assert.equal(summary.slowSyscalls,1)
  assert.equal(summary.lost.discontinuities,0)
})
