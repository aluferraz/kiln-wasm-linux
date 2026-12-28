import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {splitAssets} from './split-assets.mjs'
import {chunkStore} from './chunks.js'
const unit=2**21
test('parallel range reads, deduplicated requests, eviction and corruption retry',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'kiln-part-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const bytes=Buffer.alloc(unit*7+12)
  for(let i=0;i<8;i++)bytes.fill(i,i*unit,Math.min(bytes.length,(i+1)*unit))
  await writeFile(join(dir,'sample.erofs'),bytes)
  await splitAssets(dir)
  const url=pathToFileURL(join(dir,'sample.erofs.json'))
  let active=0,peak=0,bad=1,calls=0
  const store=await chunkStore(url,{parallel:3,cacheMiB:6,async fetcher(src){
    if(src.href===url.href)return new Response(await readFile(url))
    calls++
    peak=Math.max(peak,++active)
    await delay(5)
    const response=await readFile(fileURLToPath(src))
    active--
    if(bad-->0)response[0]^=1
    return new Response(response)
  }})
  const a=new Uint8Array(50),b=new Uint8Array(50)
  await Promise.all([store.read(unit-20,a),store.read(unit-20,b)])
  assert.deepEqual(a,b)
  assert.deepEqual(Buffer.from(a),bytes.subarray(unit-20,unit+30))
  assert.equal(peak,3)
  assert.equal(calls,4)
  assert.ok(bytes.equals(await store.whole()))
  await assert.rejects(store.read(bytes.length-1,a),/bounds/)
  store.close()
  await assert.rejects(store.read(0,a))
})
test('permanent integrity error rejects without exposing bytes',async()=>{
  let attempts=0
  const store=await chunkStore('https://example.invalid/test.json',{fetcher:async()=>{
    if(++attempts===1)return Response.json({version:1,size:1,partSize:unit,parts:[{hash:'a'.repeat(64),gzip:false,size:1}]})
    return new Response(Uint8Array.of(14))
  }})
  const b=Uint8Array.of(42)
  await assert.rejects(store.read(0,b),/checksum/)
  assert.equal(attempts,4)
  assert.equal(b[0],42)
  store.close()
})
test('reject path injection before any chunk request',async()=>{
  const fetcher=async()=>Response.json({version:1,size:1,partSize:unit,parts:[{hash:'../foo',size:1,gzip:false}]})
  await assert.rejects(chunkStore('https://example.invalid/test.json',{fetcher}),/Invalid chunk index/)
})
