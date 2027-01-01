import {readFileSync,writeFileSync,mkdirSync,renameSync,rmSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {gunzipSync} from 'node:zlib'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

const out='build/portable'
mkdirSync(out+'/modules',{recursive:true})
function leb(n){
  const bytes=[]
  do { bytes.push((n&127)|(n>127?128:0)); n>>>=7 } while(n)
  return Buffer.from(bytes)
}
// Read original binary sections before Binaryen renumbers any indices.
function* sections(b){
  let p=8
  while(p<b.length){
    const id=b[p++],start=p
    let length=0
    for(let shift=0; ;shift+=7){
      assert(shift<35)
      const byte=b.readUInt8(p++)
      length+=(byte&127)*2**shift
      if(byte<128)break
    }
    const end=p+length
    assert(end<=b.length)
    yield {id,start,offset:p,end,bytes:b.subarray(p,end)}
    p=end
  }
}

function expose(b){
  let p=8
  function n(){
    let x=0
    for(let k=0;k<=28;k+=7){
      const v=b.readUInt8(p++)
      x|=(v&127)<<k
      if(v<128)return x>>>0
    }
    throw Error('invalid LEB')
  }
  const extra=[]
  for(const {id,start,offset,end} of sections(b)){
    p=offset
    if(id===6){
      const count=n()
      for(let i=0;i<count;i++){
        const type=b[p++],mutable=b[p++],op=b[p++]
        assert([0x7f,0x7e].includes(type)&&[0x41,0x42].includes(op))
        while(b.readUInt8(p++)&128){}
        assert.equal(b[p++],11)
        if(mutable){
          const name=Buffer.from('__kp'+extra.length)
          extra.push(Buffer.concat([leb(name.length),name,Buffer.from([3]),leb(i)]))
        }
      }
      assert.equal(p,end)
    }
    if(id===7){
      const count=n()
      const data=Buffer.concat([leb(count+extra.length),b.subarray(p,end),...extra])
      return {bytes:Buffer.concat([b.subarray(0,start),leb(data.length),data,b.subarray(end)]),globals:extra.length}
    }
  }
  throw Error('no exports')
}
// The linker emits passive data segments and a start function guarded by
// atomics. A second worker sharing the same memory must not undo writes.
function initialized(module){
  const memory=new WebAssembly.Memory({initial:256,maximum:256,shared:true})
  const imports={env:{memory}}
  for(const {module:ns,name,kind} of WebAssembly.Module.imports(module)){
    if(kind==='function')
      (imports[ns]??={})[name]=()=>{throw Error('unexpected start import '+ns+'.'+name)}
    else assert(kind==='memory' && ns==='env' && name==='memory')
  }
  const first=new WebAssembly.Instance(module,imports)
  const live=Buffer.from(memory.buffer)
  const original=Buffer.from(live)
  // Perturb initialized pages, keeping the last page (initialization guard)
  // untouched. Never call into these disposable instances after the check.
  const last=live.findLastIndex(x=>x!==0)
  for(let i=4096;i<last-4096;i+=4096)if(live[i])live[i]^=17
  const before=Buffer.from(live)
  new WebAssembly.Instance(module,imports)
  assert(live.equals(before),'second worker reset shared state')
  return {original,exports:first.exports}
}

function validate(source,bytes,globals){
  const before=new WebAssembly.Module(source)
  const after=new WebAssembly.Module(bytes)
  const names=WebAssembly.Module.exports(after)
  for(const item of WebAssembly.Module.exports(before)){
    assert(names.some(x=>x.name===item.name && x.kind===item.kind),'lost export '+item.name)
  }
  for(const name of ['.linux.sections','.linux.initramfs']){
    assert.deepEqual(WebAssembly.Module.customSections(after,name),
                     WebAssembly.Module.customSections(before,name))
  }
  const data=b=>Array.from(sections(b)).find(x=>x.id===11)?.bytes
  assert(data(source).equals(data(bytes)),'changed data section')
  const result=initialized(after)
  assert(result.original.equals(initialized(before).original),'initial memory changed')
  assert.equal(result.exports.asyncify_get_state(),0)
  for(const fn of ['start_unwind','stop_unwind','start_rewind','stop_rewind'])
    assert.equal(typeof result.exports['asyncify_'+fn],'function')
  for(let i=0;i<globals;i++){
    const slot=result.exports['__kp'+i]
    assert(slot instanceof WebAssembly.Global)
    slot.value=slot.value
  }
}

function transform(b,dest,imports){
  const {bytes,globals}=expose(b)
  const input=dest+'.'+process.pid+'.in',temp=dest+'.'+process.pid+'.tmp'
  try{
    writeFileSync(input,bytes)
    execFileSync('node_modules/.bin/wasm-opt',[
      input,'--all-features','--disable-custom-descriptors','--disable-compact-imports',
      '--asyncify','--pass-arg=asyncify-imports@'+imports,'-o',temp
    ],{stdio:'inherit'})
    const result=readFileSync(temp)
    validate(b,result,globals)
    renameSync(temp,dest)
    console.log(dest,globals,'globals',result.length,'bytes')
  } finally {rmSync(input,{force:true});rmSync(temp,{force:true})}
}
if(process.argv.includes('--activate')){
  const b=readFileSync(out+'/activate')
  transform(b,out+'/modules/'+createHash('sha256').update(b).digest('hex')+'.wasm','linux.syscall')
  process.exit(0)
}
if(!process.argv.includes('--users-only'))
  transform(readFileSync('web/public/guest/vmlinux.wasm'),out+'/kernel.wasm',
            'kernel.park32,kernel.park64,user.call')

function* programs(archive) {
  let cursor=0
  const aligned=n=>Math.ceil(n/4)*4
  for(;;) {
    assert.equal(archive.toString('ascii',cursor,cursor+6),'070701')
    function field(off) {
      const value=archive.toString('ascii',cursor+off,cursor+off+8)
      assert.match(value,/^[\da-fA-F]{8}$/)
      return parseInt(value,16)
    }
    const size=field(54),namesize=field(94),mode=field(14)
    cursor+=110
    assert(namesize && archive[cursor+namesize-1]===0)
    const name=archive.toString('utf8',cursor,cursor+namesize-1)
    if(name==='TRAILER!!!')return
    cursor=aligned(cursor+namesize)
    assert(cursor+size<=archive.length)
    const bytes=archive.subarray(cursor,cursor+size)
    cursor=aligned(cursor+size)
    if((mode&0xf000)===0x8000 && size>=8 && bytes.readUInt32LE()===0x6d736100)
      yield [name,bytes]
  }
}
const files=new Map(programs(gunzipSync(readFileSync('build/kiln.cpio'))))
const priority=['usr/bin/a64','bin/curl','bin/busybox']
for(const name of new Set([...priority,...files.keys()])){
  const bytes=files.get(name)
  assert(bytes,'missing '+name)
  const digest=createHash('sha256').update(bytes).digest('hex')
  // Binaryen 134 cannot flatten try_table. Preserve native Wasm EH for
  // these programs and let the host use the unmodified initrd executable.
  if(Array.from(sections(bytes)).some(s=>s.id===13)){
    console.log(name,'pass-through (Wasm exception handlers)')
    continue
  }
  console.log(name)
  transform(bytes,out+'/modules/'+digest+'.wasm','linux.syscall')
}
