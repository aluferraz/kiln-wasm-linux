import {open,writeFile,mkdir,readdir,rename,rm} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {gzip} from 'node:zlib'
import {promisify} from 'node:util'
import {join} from 'node:path'
const compress=promisify(gzip)
const hash=data=>createHash('sha256').update(data).digest('hex')
export async function splitAssets(dir){
  const chunks=join(dir,'chunks')
  await mkdir(chunks,{recursive:true})
  const used=new Set()
  const files=(await readdir(dir)).filter(f=>f.endsWith('.erofs')||f==='dev.cpio'||f.endsWith('.tar.gz'))
  for(const file of files){
    const partSize=file==='kiln.erofs'?262144:file==='ubuntu-touch.erofs'?524288:file.endsWith('.erofs')?2097152:8388608
    const fd=await open(join(dir,file),'r')
    const {size}=await fd.stat()
    const parts=new Array(Math.ceil(size/partSize))
    let next=0
    try{
      await Promise.all(Array.from({length:5},async()=>{
        while(next<parts.length){
          const i=next++, offset=i*partSize
          const raw=Buffer.alloc(Math.min(partSize,size-offset))
          const {bytesRead}=await fd.read(raw,0,raw.length,offset)
          if(bytesRead!==raw.length)throw Error('Short read: '+file)
          const packed=file.endsWith('.tar.gz')?raw:await compress(raw,{level:4})
          const data=packed.length<raw.length?packed:raw
          const key=hash(data)
          parts[i]={hash:key,size:data.length,gzip:data!==raw}
          if(!used.has(key)){
            used.add(key)
            const path=join(chunks,key+'.bin')
            const tmp=path+'.part'
            await writeFile(tmp,data)
            await rename(tmp,path)
          }
        }
      }))
    }finally{await fd.close()}
    await writeFile(join(dir,file+'.json'),JSON.stringify({version:1,size,partSize,parts}))
    console.log(file,parts.length,'parts',parts.reduce((n,p)=>n+p.size,0),'bytes')
  }
  for(const f of await readdir(chunks))if(/^[0-9a-f]{64}\.bin$/.test(f)&&!used.has(f.slice(0,-4)))await rm(join(chunks,f))
  for(const f of await readdir(dir))if(/\.(erofs|tar\.gz|cpio)\.json$/.test(f)&&!files.includes(f.slice(0,-5)))await rm(join(dir,f))
}
