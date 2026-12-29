import test from 'node:test'
import assert from 'node:assert/strict'
import {compiler} from '../web/recompiler.js'

// Model the translator-private row table in arm64/jit.c. The run functions
// under test are real Wasm exports and the helpers record their operands.
function fixture(t,{slots=2048,hits=0}={}){
  const memory=new WebAssembly.Memory({initial:3,maximum:65536,shared:true})
  const page=new Uint32Array(memory.buffer,4096,1024)
  const calls=[],rows=new Uint32Array(slots),table=[]
  const shared=new Map()
  const helpers=Array.from({length:16},(_,id)=>(cpu,word)=>{
    calls.push([id,word>>>0])
    return (word&65535)===65535
  })
  const events=[]
  globalThis.__kilnTrace=(_,data)=>events.push(data)
  t.after(()=>{delete globalThis.__kilnTrace;delete globalThis.__kilnFlushJit})
  const exports={
    kiln_link:word=>word>>>28,kiln_reused:()=>hits,kiln_slots:()=>slots,
    kiln_lower:word=>word>>>28,kiln_miss:()=>0,
    kiln_shape(index,row){
      assert.ok(row>=0 && row<=(slots===65536?1536:768))
      return rows[index]=row===0?0:16384+(row-1)*32
    },
    __indirect_function_table:{
      grow:n=>{assert.equal(n,slots);return 16},
      get:id=>helpers[id],set:(slot,fn)=>{table[slot-16]=fn}
    }
  }
  const run=compiler(memory,()=>({exports}))
  function bind(index,address,words){
    new BigUint64Array(memory.buffer)[31]=BigInt(address)*4096n
    page.set(words)
    const slot=run(0,index,4096,192|(slots===65536?256:0)|words.length,32)
    assert.equal(slot,index+16)
    page.fill(0,0,words.length)
    if(rows[index])shared.set(index,table[index])
    return table[index]
  }
  function execute(index){
    calls.length=0
    return table[index](0,rows[index]||32)
  }
  function counter(key){
    globalThis.__kilnFlushJit()
    return events.reduce((n,data)=>n+(data[key]||0),0)
  }
  return {bind,execute,counter,calls,shared,rows,table,memory,exports}
}

test('straight-line Wasm shapes share code and keep immutable operands across page reuse',t=>{
  const v=fixture(t)
  for(let i=0;i<180;i++)v.bind(i,i,[0x10000000+i,0x20000000+i])
  assert.equal(v.counter('shapesCompiled'),1)
  assert.ok(v.counter('shapeHits')>100)
  assert.equal(v.table[120],v.table[121])
  assert.notEqual(v.rows[120],v.rows[121])
  v.memory.grow(1)
  for(const i of [121,120,121]){
    assert.equal(v.execute(i),2)
    assert.deepEqual(v.calls,[[1,0x10000000+i],[2,0x20000000+i]])
  }
  v.bind(120,120,[0x1000ffff,0x20000009])
  assert.equal(v.execute(120),1)
  assert.deepEqual(v.calls,[[1,0x1000ffff]])
  assert.equal(v.execute(121),2)
  assert.deepEqual(v.calls,[[1,0x10000079],[2,0x20000079]])
})

test('cold eviction recycles private operand rows and preserves replacement ownership',t=>{
  const v=fixture(t)
  for(let i=0;i<2400;i++){
    const slot=i%128
    v.bind(slot,i,[0x10000000+i,0x20000000+i])
    assert.equal(v.execute(slot),2)
    assert.equal(v.calls[1][1],0x20000000+i)
  }
  assert.ok(v.counter('shapeHits')>2200)
  assert.equal(new Set(v.rows.slice(0,128)).size,128)
  assert.ok(Math.max(...v.rows)<16384+257*32)
})

test('desktop admission promotes reusable shapes, releases rows and preserves table budget',t=>{
  const v=fixture(t,{slots:65536,hits:4})
  for(let i=0;i<1600;i++)v.bind(i,i,[0x14000002])
  assert.ok(v.shared.has(100))
  assert.equal(v.rows[100],0)
  assert.notEqual(v.table[100],v.shared.get(100))
  assert.equal(v.execute(100),1)
  assert.equal(new BigUint64Array(v.memory.buffer)[31],409608n)
  assert.equal(v.counter('compactions'),1)
  assert.equal(v.counter('compactedBlocks'),1024)
})

test('recurring code outside the cold window is promoted and unique shapes stay bounded',t=>{
  const v=fixture(t)
  for(let round=0;round<3;round++){
    for(let i=0;i<900;i++)v.bind(i,i,[0x14000002])
  }
  assert.ok(v.counter('compactions')>=1)
  for(let i=0;i<4096;i++){
    const kind=i%512
    v.bind(i%2048,4096+i,[(kind&15)<<28,((kind>>4)&15)<<28,(kind>>8)<<28])
  }
  assert.equal(v.counter('shapesCompiled'),128)
})
