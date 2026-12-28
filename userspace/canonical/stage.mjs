// Serve only verified, independently cacheable filesystem extents. No raw
// installer, bootloader or unrelated live media enters the site.
import {createHash} from 'node:crypto'
import {open,readFile,mkdir,writeFile,rename,stat,link,copyFile} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {resolve,join} from 'node:path'
const root=fileURLToPath(new URL('../../',import.meta.url))
const {image,layers}=JSON.parse(await readFile(join(root,'web/public/ubuntu-26.10.json')))
const iso=join(root,'build/canonical',image)
if(!await stat(iso).catch(()=>null))
  execFileSync('sh',[join(root,'userspace/canonical/fetch.sh')],{stdio:'inherit'})
const source=await open(iso)
const dirs=[join(root,'web/public/ubuntu/chunks'),...process.argv.slice(2).map(d=>resolve(d,'ubuntu/chunks'))]
for(const dir of dirs)await mkdir(dir,{recursive:true})
const seen=new Set()
try{
  for(const layer of layers){
    let pos=layer.offset
    for(const {size,hash} of layer.parts){
      const buf=Buffer.alloc(size)
      if((await source.read(buf,0,size,pos)).bytesRead!==size ||
        createHash('sha256').update(buf).digest('hex')!==hash)
        throw Error('Bad Ubuntu ISO data at byte '+pos)
      pos+=size
      if(seen.has(hash))continue
      seen.add(hash)
      const name=hash+'.bin',src=join(dirs[0],name)
      if(!await stat(src).catch(()=>null) || createHash('sha256').update(await readFile(src)).digest('hex')!==hash){
        await writeFile(src+'.tmp',buf)
        await rename(src+'.tmp',src)
      }
      for(const dir of dirs.slice(1)){
        const dest=join(dir,name)
        const prev=await stat(dest).catch(()=>null)
        if(prev&&prev.ino===(await stat(src)).ino&&prev.dev===(await stat(src)).dev)continue
        const tmp=dest+'.'+process.pid
        await link(src,tmp).catch(e=>{if(e.code!=='EXDEV')throw e;return copyFile(src,tmp)})
        await rename(tmp,dest)
      }
    }
  }
}finally{await source.close()}
console.log('Ubuntu desktop media:',seen.size,'verified chunks')
