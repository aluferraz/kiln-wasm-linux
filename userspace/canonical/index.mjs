// Generate read-only per-layer integrity metadata only after checking the
// complete release ISO. No ISO data is placed in the web distribution.
import {createHash} from 'node:crypto'
import {open,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
const image='ubuntu-26.10-desktop-arm64.iso'
const digest='9242a38c47eb53a5beb153c249d4843e4366f8955e9b972663e4ab7989311e9f'
const file=await open(resolve('build/canonical',image))
const total=(await file.stat()).size
const hash=createHash('sha256')
for await(const chunk of file.createReadStream({autoClose:false}))hash.update(chunk)
if(hash.digest('hex')!==digest)throw Error('Ubuntu Desktop image did not match the pinned release')
async function read(offset,size){
  const buf=Buffer.alloc(size)
  if((await file.read(buf,0,size,offset)).bytesRead!==size)throw Error('Short ISO extent')
  return buf
}
function extent(b,i){return {offset:2048*b.readUInt32LE(i+2),size:b.readUInt32LE(i+10)}}
async function entry(parent,filename){
  const buf=await read(parent.offset,parent.size)
  for(let i=0;i<buf.length;){
    if(!buf[i]){i+=2048-i%2048;continue}
    if(buf.subarray(i+33,i+33+buf[i+32]).toString()===filename)return extent(buf,i)
    i+=buf[i]
  }
  throw Error('Missing '+filename)
}
const pvd=await read(16*2048,2048)
if(pvd.subarray(1,6).toString()!=='CD001')throw Error('Not an ISO9660 image')
const casper=await entry(extent(pvd,156),'CASPER')
const layers=[]
for(const name of ['MINIMAL.SQUASHFS;1','MINIMAL_STANDARD.SQUASHFS;1']){
  const {offset,size}=await entry(casper,name)
  if((await read(offset,4)).toString()!=='hsqs'||size%512)throw Error('Bad squashfs extent')
  const parts=[],partSize=2097152
  for(let pos=0;pos<size;pos+=partSize){
    const buf=await read(offset+pos,Math.min(partSize,size-pos))
    parts.push({hash:createHash('sha256').update(buf).digest('hex'),size:buf.length,gzip:false})
  }
  console.log(name,offset,size,parts.length)
  layers.push({offset,version:1,size,partSize,parts})
}
await file.close()
await writeFile('web/public/ubuntu-26.10.json',JSON.stringify({image,digest,total,layers})+'\n')
