import {createHash,randomFillSync,randomUUID} from 'node:crypto'
import {lstatSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {isAbsolute,join} from 'node:path'
import {globals,withExports} from './exports.mjs'

const page=65536, version='kiln-early-linux-v2'
const sha=(...parts)=>parts.reduce((h,v)=>h.update(v),createHash('sha256')).digest()
let resources
async function load(url){
  const bytes=withExports(await readFile(url))
  return {bytes,module:await WebAssembly.compile(bytes),digest:sha(bytes)}
}

// init_task and the bootstrap CPU are the context in which Linux normally
// consumes rng-seed. Supply independent host entropy AFTER serialization,
// while still single threaded. No seed or initialized CRNG is cloned.
function seed(e,memory,task){
  const sp=e.__stack_pointer.value
  const buf=Buffer.from(memory.buffer,sp-64,64)
  e.__stack_pointer.value=sp-64
  e.current_task.value=task
  e.current_cpu.value=0
  try{
    randomFillSync(buf)
    e.add_bootloader_randomness(sp-64,64)
  }finally{
    buf.fill(0)
    e.current_task.value=0
    e.current_cpu.value=-2
    e.__stack_pointer.value=sp
  }
}

function save(file,metadata,data){
  const header=Buffer.from(JSON.stringify(metadata)+'\n')
  const bytes=Buffer.concat([sha(header,...data),header,...data])
  const tmp=file+'.'+randomUUID()
  try{
    writeFileSync(tmp,bytes,{flag:'wx',mode:0o600})
    renameSync(tmp,file)
  }finally{rmSync(tmp,{force:true})}
  return bytes.length
}
function read(file,key){
  let bytes
  try{ bytes=readFileSync(file) }
  catch(e){ if(e.code==='ENOENT')return; throw e }
  const split=bytes.indexOf(10,32)
  if(split<0||!sha(bytes.subarray(32)).equals(bytes.subarray(0,32)))throw Error('Damaged Kiln checkpoint')
  const state=JSON.parse(bytes.toString('utf8',32,split))
  if(state.key!==key||bytes.length-split-1!==state.changed.length*page)
    throw Error('Mismatched Kiln checkpoint')
  return {state,data:bytes.subarray(split+1),sizeBytes:bytes.length}
}

export function checkpoint(directory){
  if(!isAbsolute(directory))throw Error('Expected absolute checkpoint directory')
  mkdirSync(directory,{recursive:true,mode:0o700})
  const info=lstatSync(directory)
  if(!info.isDirectory()||info.uid!==process.getuid()||(info.mode&0o077))
    throw Error('Checkpoint directory must be private and owned by this process user')
  let digest
  return {
    async read(url){
      const loaded=await (resources??=load(url).catch(e=>{resources=null;throw e}))
      digest=loaded.digest
      return loaded
    },
    prepare({imports,tree,initrd,maxPages}){
      const start=performance.now()
      const key=sha(version,digest,sha(tree),sha(initrd),String(maxPages)).toString('hex')
      const file=join(directory,key+'.kcp')
      let cached=read(file,key)
      const memory=imports.env.memory
      const spawn=imports.kernel.spawn_worker
      const initial=memory.buffer.byteLength/page
      let e,task,worker,initrdOffset
      const getTree=imports.boot.get_devicetree, getInitrd=imports.boot.get_initrd
      imports.boot.get_devicetree=(ptr,len)=>{
        task=e.current_task.value
        return getTree(ptr,len)
      }
      imports.boot.get_initrd=(ptr,len)=>{
        if(len)initrdOffset=ptr>>>0
        return getInitrd(ptr,len)
      }
      // This is the only runnable entry at the boundary. Hold it until
      // _start returns, all globals are captured and entropy is installed.
      let released=false
      imports.kernel.spawn_worker=(...args)=>{
        if(released)return spawn(...args)
        if(worker||args[4]!==0||args[5]!==0)throw Error('Unexpected early Linux task')
        worker=args
        return 0
      }
      for(const name of Object.keys(imports.virtio)){
        const call=imports.virtio[name]
        imports.virtio[name]=(...args)=>{
          if(!released)throw Error('Early Linux boot accessed virtio')
          return call(...args)
        }
      }
      // Linux arch/wasm/kernel/time.c initializes sched_clock's static
      // origin when the early console logs. Keep those timestamps at zero
      // and clear the origin so the first worker sets its own on first read.
      const origin=Buffer.alloc(8)
      randomFillSync(origin)
      const marker=origin.readBigUInt64LE()||1n
      origin.writeBigUInt64LE(marker)
      const now=imports.kernel.get_now_nsec
      imports.kernel.get_now_nsec=()=>released?now():marker
      return instance=>{
        e=instance.exports
        let state,sizeBytes
        if(!cached){
          const baseline=Buffer.from(new Uint8Array(memory.buffer))
          e.boot()
          if(!task||!worker||!initrdOffset||e.current_task.value||e.current_cpu.value!==-2)
            throw Error('Unexpected Linux bootstrap state')
          const pages=memory.buffer.byteLength/page
          state={key,pages,worker,task,initrdOffset,values:globals.map(name=>e[name].value),changed:[]}
          const mem=Buffer.from(memory.buffer)
          const clock=mem.indexOf(origin)
          if(clock<0||clock%8||mem.indexOf(origin,clock+1)!==-1)
            throw Error('Unexpected Linux scheduler clock layout')
          mem.writeBigUInt64LE(0n,clock)
          // A fresh instance already has the kernel data segments. Restore
          // the unmodified initrd directly from the hash-bound input file.
          const data=[], zero=Buffer.alloc(page)
          if(!mem.subarray(initrdOffset,initrdOffset+initrd.length).equals(initrd))
            throw Error('Unexpected Linux initrd layout')
          for(let i=0;i<pages;i++){
            const pos=i*page, chunk=mem.subarray(pos,pos+page)
            if(pos>=initrdOffset&&pos+page<=initrdOffset+initrd.length)continue
            if(chunk.equals(i<initial?baseline.subarray(pos,pos+page):zero))continue
            state.changed.push(i)
            data.push(chunk)
          }
          sizeBytes=save(file,state,data)
        }else{
          ;({state,sizeBytes}=cached)
          if(state.pages<initial||state.pages>maxPages)throw Error('Invalid checkpoint size')
          memory.grow(state.pages-initial)
          const mem=Buffer.from(memory.buffer)
          mem.set(initrd,state.initrdOffset)
          state.changed.forEach((p,i)=>mem.set(cached.data.subarray(i*page,(i+1)*page),p*page))
          globals.forEach((name,i)=>{e[name].value=state.values[i]})
        }
        released=true
        seed(e,memory,state.task)
        this.metrics={mode:cached?'restored':'captured',key,sizeBytes,
          changedPages:state.changed.length,memoryPages:state.pages,elapsedMs:performance.now()-start}
        cached=null
        spawn(...state.worker)
      }
    }
  }
}
