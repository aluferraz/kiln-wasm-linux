import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {splitAssets} from './split-assets.mjs'
import {chunkStore} from './chunks.js'
import {initialNetwork,cpuCount} from './defaults.js'

test('one CPU for OpenCode, bounded desktop and explicit overrides',()=>{
  for(const mode of ['kiln-agent','kiln-desktop']){
    assert.equal(cpuCount(null,24,mode),mode==='kiln-agent'?1:2)
    assert.equal(cpuCount('3',24,mode),3)
    assert.equal(initialNetwork({profile:mode}),'fetch')
    assert.equal(initialNetwork({profile:mode,offline:true}),'offline')
  }
})

test('Kiln chunks support sparse reads without fetching the toolchain',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'kiln-os-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'kiln.erofs')
  const unit=256*1024
  const image=Buffer.alloc(unit*12+8192)
  for(let n=0;n<13;n++)image.fill(n,n*unit,Math.min(image.length,(n+1)*unit))
  await writeFile(file,image)
  await splitAssets(dir)
  const reads=[]
  const store=await chunkStore(pathToFileURL(file+'.json'),{parallel:1,fetcher:async url=>{
    reads.push(url.pathname)
    return new Response(await readFile(url))
  }})
  try{
    const out=new Uint8Array(256)
    await store.read(12*unit-100,out)
    assert.deepEqual(out,new Uint8Array(image.subarray(12*unit-100,12*unit+156)))
    assert.equal(reads.length,3)
    await assert.rejects(store.read(store.capacity-10,out),/bounds/)
  }finally{store.close()}
})
