import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {splitAssets} from './split-assets.mjs'
import {chunkStore} from './chunks.js'

test('Touch disk reads across the 512 KiB split and a short final part',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'kiln-touch-'))
  t.after(()=>rm(folder,{recursive:true,force:true}))
  const file=join(folder,'ubuntu-touch.erofs')
  const unit=512*1024
  const image=Buffer.alloc(2*unit+4096,17)
  image.fill(28,unit,2*unit)
  image.fill(93,2*unit)
  await writeFile(file,image)
  await splitAssets(folder)
  const manifest=JSON.parse(await readFile(file+'.json','utf8'))
  assert.equal(manifest.partSize,unit)
  assert.equal(manifest.parts.length,3)
  const device=await chunkStore(pathToFileURL(file+'.json'),{
    fetcher:async src=>new Response(await readFile(src))
  })
  t.after(()=>device.close())
  const result=Buffer.alloc(unit+4100)
  await device.read(unit-4,result)
  assert.deepEqual(result,image.subarray(unit-4))
})
