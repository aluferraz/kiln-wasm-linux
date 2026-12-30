// Requires kernel/disk.sh and kernel/kiln-disk.sh outputs. Serve only the
// storage modules on a new ephemeral origin, independent of a running site.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {createServer} from 'node:http'
import {gunzipSync} from 'node:zlib'
import {chromium} from 'playwright'
import {decodeTemplate, kilnSize} from './kiln-storage.js'
import {diskSizeFor,diskSize} from './storage.js'

const gzip = await readFile(new URL('../build/kiln-data.img.gz',import.meta.url))
test('template is sparse and rejects corruption, overlaps and misalignment',async()=>{
  assert.equal(diskSizeFor('kiln-agent'),kilnSize)
  assert.equal(diskSizeFor('kiln-desktop'),kilnSize)
  assert.equal(diskSizeFor('ubuntu-iso'),diskSize)
  const data=gunzipSync(gzip)
  const pages=await decodeTemplate([data.subarray(0,6),data.subarray(6)])
  assert.ok(pages.size>1 && pages.size<=512)
  await assert.rejects(decodeTemplate([data.subarray(1)]),/template/)
  await assert.rejects(decodeTemplate([data.subarray(0,-1)]),/template/)
  for(const offset of [0,1,kilnSize]){
    const invalid=Buffer.from(data)
    invalid.writeUInt32LE(offset,24+16384)
    await assert.rejects(decodeTemplate([invalid]),/offset/)
  }
  data.writeUInt16LE(0,24+1024+56)
  await assert.rejects(decodeTemplate([data]),/ext4/)
})

test('Chrome isolates both disk sizes and preserves sparse contents through import, reopen and reset',async t=>{
  const assets=new Map([['/guest/kiln-data.img.gz',gzip]])
  for(const [url,path] of [['/storage.js','storage.js'],['/kiln-storage.js','kiln-storage.js'],['/guest/data.img.gz','../build/data.img.gz']])
    assets.set(url,await readFile(new URL(path,import.meta.url)))
  const server=createServer((req,res)=>{
    if(req.url==='/')return res.end('<!doctype html><title>Storage</title>')
    if(!assets.has(req.url)){res.writeHead(404);return res.end()}
    if(req.url.endsWith('.js'))res.setHeader('Content-Type','text/javascript')
    else if(req.url.includes('kiln-data'))res.setHeader('Content-Encoding','gzip')
    res.end(assets.get(req.url))
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const browser=await chromium.launch(existsSync('/Applications/Google Chrome.app')?{channel:'chrome'}:{})
  t.after(()=>browser.close())
  const context=await browser.newContext()
  const page=await context.newPage()
  await page.goto('http://127.0.0.1:'+server.address().port+'/')
  const result=await page.evaluate(async()=>{
    const sdk=await import('/storage.js')
    const profile='kiln-agent', desktop='kiln-desktop'
    const legacy=await sdk.openDisk('persistent')
    const disk=await sdk.openDisk('persistent',profile)
    const end=disk.capacity-3, values=[]
    const peek=async d=>{
      const bytes=new Uint8Array(3)
      await d.read(end,bytes)
      return [...bytes]
    }
    const mustFail=async (op,expected)=>{
      try { await op() }
      catch(e) { if(expected.test(e.message))return; throw e }
      throw Error('Expected failure '+expected)
    }
    await mustFail(()=>sdk.resetDisk(desktop),/already in use/)
    await mustFail(()=>disk.read(end,new Uint8Array(4)),/bounds/)
    await legacy.write(4<<20,Uint8Array.of(123))
    await disk.writev(16383,[Uint8Array.of(1,2),Uint8Array.of(3,4)])
    const left=new Uint8Array(1),right=new Uint8Array(3)
    await disk.readv(16383,[left,right])
    values.push([...left,...right])
    await Promise.all([disk.write(end,Uint8Array.of(6,7,8)),disk.write(end+1,Uint8Array.of(9))])
    await disk.flush()
    // Cross the cache limit, evicting the final partial page and forcing
    // subsequent reads through IndexedDB rather than cached data.
    const block=new Uint8Array(1<<20)
    for(let i=1;i<=9;i++){
      block.fill(i)
      await disk.write((256+i)<<20,block)
    }
    values.push(await peek(disk))
    const copy=await disk.export()
    values.push(copy instanceof Blob,copy.size)
    await disk.write(end,new Uint8Array(3))
    values.push(await peek(disk))
    await disk.close()
    await mustFail(()=>disk.flush(),/closed/)
    const restored=await sdk.openDisk('persistent',desktop)
    values.push(await peek(restored))
    await restored.write(end,Uint8Array.of(8,8,8))
    await restored.close()
    await mustFail(()=>sdk.importDisk(new Blob(['x']),profile),/1 GiB/)
    await mustFail(()=>sdk.importDisk(new Blob([new Uint8Array(16384),copy.slice(16384)]),profile),/ext4/)
    // Simulate an interrupted read after a full batch of nonzero writes.
    class Broken extends Blob {
      stream(){
        const first=copy.slice(0,16384)
        return (async function*(){
          yield new Uint8Array(await first.arrayBuffer())
          yield new Uint8Array(1<<20).fill(3)
          throw Error('source disconnected')
        })()
      }
    }
    await mustFail(()=>sdk.importDisk(new Broken([copy]),profile),/disconnected/)
    const saved=await sdk.exportDisk(desktop)
    values.push([...new Uint8Array(await saved.slice(end).arrayBuffer())])
    await sdk.resetDisk(desktop)
    await sdk.importDisk(new File([copy],'kiln.img'),desktop)
    const imported=await sdk.openDisk('persistent',profile)
    values.push(await peek(imported))
    const check=new Uint8Array(2)
    await imported.read((259<<20)-1,check)
    values.push([...check])
    await imported.close()
    const temp=await sdk.openDisk('memory',desktop)
    values.push(await peek(temp))
    await temp.close()
    const marker=new Uint8Array(1)
    await legacy.close()
    const old=await sdk.openDisk('persistent','ubuntu-iso')
    await old.read(4<<20,marker)
    values.push(marker[0],old.capacity)
    await old.close()
    return values
  })
  assert.deepEqual(result,[[1,2,3,4],[6,9,8],true,kilnSize,[0,0,0],[0,0,0],[8,8,8],[6,9,8],[2,3],[0,0,0],123,diskSize])
})
