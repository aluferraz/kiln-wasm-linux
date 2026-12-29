// Translate A64 basic blocks into bounded, validated WebAssembly functions.
// One cache per user instance. Only that instance's linear memory is imported.
function leb(n) {
  const bytes=[]
  do {
    let b=n & 127
    n>>>=7
    bytes.push(b|(n?128:0))
  }while(n)
  return bytes
}
function signed(n) {
  if(typeof n==='number'){
    const bytes=[]
    for(;;){
      const b=n&127
      n>>=7
      if((n===0&&!(b&64))||(n===-1&&(b&64))){bytes.push(b);return bytes}
      bytes.push(b|128)
    }
  }
  let v=BigInt(n)
  const bytes=[]
  for(;;){
    const b=Number(v&127n)
    v>>=7n
    if((v===0n&&!(b&64))||(v===-1n&&(b&64)))return [...bytes,b]
    bytes.push(b|128)
  }
}
const name=s=>[s.length,...Array.from(s,c=>c.charCodeAt(0))]
const section=(n,bytes)=>[n,...leb(bytes.length),...bytes]
const I=0x7f
const signature=(...params)=>[0x60,params.length,...params,1,I]
function modulePrefix(ids){
  const imports=ids.flatMap((_,i)=>[...name('u'),...name(String(i)),0,0])
  return [
    0,97,115,109,1,0,0,0,
    ...section(1,[1,...signature(I,I)]),
    ...section(2,[1+ids.length,...name('u'),...name('memory'),2,3,0,...leb(65536),...imports]),
    ...section(3,[1,0]),
    ...section(7,[1,...name('run'),0,ids.length])
  ]
}
const const32=n=>[0x41,...signed(n|0)]
const const64=n=>[0x42,...signed(typeof n==="number"?n:BigInt.asIntN(64,n))]
const local=n=>[0x20,n]
const base=local(0)
const pc=248, nzcv=256, sp=272
const storePC=[0x37,3,...leb(pc)]
const load=(off,wide)=>[...base,wide?0x29:0x28,wide?3:2,...leb(off)]
const registers=[false,true].map(wide=>Array.from({length:33},(_,n)=>
  n===31?(wide?const64(0):const32(0)):load(n===32?sp:n*8,wide)))
const reg=(n,wide,stack=false)=>registers[+wide][n===31&&stack?32:n]
const write=(n,value,wide,stack=false)=>n===31&&!stack?[]:
  [...base,...value,...(wide?[]:[0xad]),0x37,3,...leb(n===31?sp:n*8)]
const setPC=value=>[...base,...value,...storePC]
// Most guest addresses fit exactly in a positive JS safe integer. Encode
// them directly, preserving the full signed i64 path for other addresses.
function emitAddress(body,address){
  body.push(0x42)
  let n=Number(address)
  if(!Number.isSafeInteger(n)||n<0){
    body.push(...signed(BigInt.asIntN(64,address)))
    return
  }
  while(n>=64){
    body.push((n&127)|128)
    n=Math.floor(n/128)
  }
  body.push(n)
}
const bits=(n,count)=>(n<<(32-count))>>(32-count)
function conditional(code){
  const bit=i=>[...load(nzcv,false),...const32(i),0x76,...const32(1),0x71]
  const n=bit(31),z=bit(30),c=bit(29),v=bit(28)
  const choices=[z,c,n,v,[...c,...z,0x45,0x71],[...n,...v,0x46],[...z,0x45,...n,...v,0x46,0x71],const32(1)]
  return [...choices[code>>1],...(code&1&&code!==15?[0x45]:[])]
}

// Decode logical immediates at translation time. A rotated run of ones
// fills one power-of-two element, then repeats to the operand width.
function logicalMask(ins,wide){
  const s=(ins>>>10)&63
  const n=(ins>>>22)&1
  const log=31-Math.clz32((n<<6)|(~s&63))
  if(log<1||(!wide&&n))return null
  const size=1<<log
  const ones=(s&(size-1))+1
  if(ones===size)return null
  const r=(ins>>>16)&(size-1)
  const low=(1n<<BigInt(ones))-1n
  let value=BigInt.asUintN(size,(low>>BigInt(r))|(low<<BigInt(size-r)))
  for(let i=size;i<(wide?64:32);i*=2)value|=value<<BigInt(i)
  return wide?const64(value):const32(Number(value))
}

const conditions=Array.from({length:16},(_,i)=>conditional(i))

export function emitBlock(words,address,lower) {
  const source=translate(words,address,lower)
  const {ids,body}=source
  const binary=new Uint8Array([...modulePrefix(ids),...section(10,[1,...leb(body.length),...body])])
  return {...source,binary}
}

// Reuse arithmetic lowering for repeated opcodes. Branches, PC-relative
// constants and imported calls depend on the block or instance.
const operations=new Array(8192)

// Only a branch back to the start needs a Wasm loop and a running count.
// All other exits can return the number of instructions as one constant.
function backedge(words){
  const i=words.length-1,ins=words[i]
  if((ins&0x7c000000)===0x14000000)return bits(ins,26)===-i
  if((ins&0x7e000000)===0x34000000||(ins&0xff000010)===0x54000000)return bits(ins>>>5,19)===-i
  if((ins&0x7e000000)===0x36000000)return bits(ins>>>5,14)===-i
  return false
}
function translate(words,address,lower,relative=false) {
  const ids=[]
  const calls=[]
  const loop=backedge(words)
  // A shared block captures the validated entry PC once. Helpers may
  // change c->pc, including on a trap and inside a backedge.
  const entry=loop?3:2
  const body=relative?[...(loop?[2,1,I]:[1]),1,0x7e,...load(pc,true),0x21,entry]:loop?[1,1,I]:[0]
  if(loop)body.push(0x03,0x40)
  const location=target=>relative?
    (address===target?local(entry):[...local(entry),...const64(target-address),0x7c]):const64(target)
  const emit=target=>relative?body.push(...location(target)):emitAddress(body,target)
  let direct=0
  const count=n=>[...local(2),...const32(n),0x6a]
  const retire=n=>{
    if(loop)body.push(0x20,2,0x41,n,0x6a)
    else body.push(0x41,n)
    body.push(0x0f)
  }
  const finish=()=>{
    if(loop)body.push(0x0b,0)
    body.push(0x0b)
    return {direct,ids,body,calls}
  }
  for(let i=0;i<words.length;i++){
    const ins=words[i]
    const hash=Math.imul(ins,0x9e3779b1)>>>19
    const cached=operations[hash]
    if(cached?.ins===ins){
      body.push(...cached.code)
      direct++
      continue
    }
    const here=address+BigInt(i*4)
    const wide=!!(ins>>>31),rd=ins&31,rn=(ins>>>5)&31,rm=(ins>>>16)&31
    const match=(mask,key)=>((ins&mask)>>>0)===key
    const op=(small,big)=>wide?big:small
    const constant=wide?const64:const32
    const rhs=(shift,amount)=>{
      const r=reg(rm,wide)
      return amount?[...r,...constant(amount),[op(0x74,0x86),op(0x76,0x88),op(0x75,0x87),op(0x78,0x8a)][shift]]:r
    }
    let code=null
    if(ins===0xd503201f)code=[] // NOP
    else if(match(0x1f800000,0x11000000)||(
      match(0x1f200000,0x0b000000)&&((ins>>>22)&3)!==3&&(wide||!(ins&0x8000)))){
      const imm=!!(ins&0x10000000)
      const x=reg(rn,wide,imm)
      const y=imm?constant(((ins>>>10)&4095)*((ins>>>22)&1?4096:1)):rhs((ins>>>22)&3,(ins>>>10)&63)
      const minus=!!(ins&0x40000000)
      const result=[...x,...y,minus?op(0x6b,0x7d):op(0x6a,0x7c)]
      if(ins&0x20000000){
        const xor=op(0x73,0x85)
        const sign=v=>[...v,...constant(wide?63:31),op(0x76,0x88),...(wide?[0xa7]:[])]
        const bit=(v,i)=>[...v,...const32(i),0x74]
        const carry=minus?[...x,...y,op(0x4f,0x5a)]:[...result,...x,op(0x49,0x54)]
        const overflow=sign([...x,...y,xor,...(minus?[]:[...constant(-1),xor]),...x,...result,xor,op(0x71,0x83)])
        // Compute all four flags before committing an aliased destination.
        code=[...base,...bit(sign(result),31),...bit([...result,op(0x45,0x50)],30),0x72,
              ...bit(carry,29),0x72,...bit(overflow,28),0x72,0x36,2,...leb(nzcv),
              ...write(rd,result,wide)]
      }else code=write(rd,result,wide,imm)
    }else if(match(0x7fe0ffe0,0x2a0003e0)){ // MOV register (ORR with zero)
      code=write(rd,reg(rm,wide),wide)
    }else if(match(0x1f800000,0x12000000)||(match(0x1f000000,0x0a000000)&&(wide||!(ins&0x8000)))){
      const imm=!!(ins&0x10000000)
      const kind=(ins>>>29)&3
      const y=imm?logicalMask(ins,wide):rhs((ins>>>22)&3,(ins>>>10)&63)
      if(y){
        const logic=[op(0x71,0x83),op(0x72,0x84),op(0x73,0x85),op(0x71,0x83)][kind]
        const invert=!imm&&(ins&0x200000)?[...constant(-1),op(0x73,0x85)]:[]
        const result=[...reg(rn,wide),...y,...invert,logic]
        code=write(rd,result,wide,imm&&kind!==3)
        if(kind===3){
          const sign=wide?[...const64(32),0x88,0xa7]:[]
          code=[...base,...result,...sign,...const32(0x80000000),0x71,
            ...result,op(0x45,0x50),...const32(30),0x74,0x72,0x36,2,...leb(nzcv),...code]
        }
      }
    }else if(match(0x1f800000,0x12800000)&&((ins>>>29)&3)!==1&&(wide||!(ins&0x400000))){
      const shift=BigInt(((ins>>>21)&3)*16)
      const v=BigInt((ins>>>5)&65535)<<shift
      const kind=(ins>>>29)&3
      const literal=n=>constant(wide?n:Number(BigInt.asIntN(32,n)))
      const value=kind===3?[...reg(rd,wide),...literal(~(65535n<<shift)),op(0x71,0x83),...literal(v),op(0x72,0x84)]:literal(kind===0?~v:v)
      code=write(rd,value,wide)
    }else if(match(0x3fe00800,0x1a800000)){ // CSEL, CSINC, CSINV, CSNEG
      const m=reg(rm,wide)
      const invert=!!(ins&0x40000000)
      const inc=!!(ins&0x400)
      const alt=invert
        ?(inc?[...constant(0),...m,op(0x6b,0x7d)]:[...m,...constant(-1),op(0x73,0x85)])
        :(inc?[...m,...constant(1),op(0x6a,0x7c)]:m)
      code=write(rd,[...reg(rn,wide),...alt,...conditions[(ins>>>12)&15],0x1b],wide)
    }else if(match(0x3f800000,0x13000000)&&!!(ins&0x400000)===wide&&(wide||!(ins&0x208000))){
      // SBFM/UBFM (including shifts, sign/zero extends and extracts).
      // Left-align the selected top bit, then shift the field into place.
      const width=wide?64:32,r=(ins>>>16)&63,s=(ins>>>10)&63
      const left=width-1-s,right=(left+r)%width
      const value=[...reg(rn,wide)]
      if(left)value.push(...constant(left),op(0x74,0x86))
      if(right)value.push(...constant(right),ins&0x40000000?op(0x76,0x88):op(0x75,0x87))
      code=write(rd,value,wide)
    }else if(match(0x7fe00000,0x1b000000)){
      code=write(rd,[...reg((ins>>>10)&31,wide),...reg(rn,wide),...reg(rm,wide),op(0x6c,0x7e),
        ins&0x8000?op(0x6b,0x7d):op(0x6a,0x7c)],wide)
    }else if(match(0x1f000000,0x10000000)){ // ADR, ADRP
      const offset=BigInt(bits(((ins>>>5)&0x7ffff)*4+((ins>>>29)&3),21))
      code=write(rd,wide&&relative?
        [...local(entry),...const64(-4096n),0x83,...const64(offset<<12n),0x7c]:
        location(wide?(here&-4096n)+(offset<<12n):here+offset),true)
    }
    if(code!==null){
      if(!match(0x1f000000,0x10000000))operations[hash]={ins,code}
      body.push(...code)
      direct++
      continue
    }
    let target,cond
    if(match(0x7c000000,0x14000000)){
      if(wide)body.push(...write(30,location(here+4n),true))
      target=here+BigInt(bits(ins,26)*4)
    }else if(match(0xff000010,0x54000000)){
      cond=conditions[ins&15]
      target=here+BigInt(bits(ins>>>5,19)*4)
    }else if(match(0x7e000000,0x34000000)){
      cond=[...reg(rd,wide),op(0x45,0x50),...(ins&0x01000000?[0x45]:[])]
      target=here+BigInt(bits(ins>>>5,19)*4)
    }else if(match(0x7e000000,0x36000000)){
      const mask=1n<<BigInt((wide?32:0)+((ins>>>19)&31))
      cond=[...reg(rd,true),...const64(mask),0x83,0x50,...(ins&0x01000000?[0x45]:[])]
      target=here+BigInt(bits(ins>>>5,14)*4)
    }
    if(target!==undefined){
      direct++
      if(loop&&target===address){
        body.push(...count(i+1),0x21,2)
        body.push(...(cond||const32(1)),...count(i+1),...local(1),0x4d,0x71,0x0d,0)
        // Re-evaluate the branch condition at a budget boundary.
        body.push(...setPC(cond?[...location(target),...location(here+4n),...cond,0x1b]:location(target)),...local(2),0x0f)
      }else{
        body.push(0x20,0)
        emit(target)
        if(cond){
          emit(here+4n)
          body.push(...cond,0x1b)
        }
        body.push(...storePC)
        retire(i+1)
      }
      return finish()
    }
    if (match(0xfffffc1f,0xd61f0000)||match(0xfffffc1f,0xd63f0000)||match(0xfffffc1f,0xd65f0000)){
      body.push(...setPC(reg(rn,true)))
      if(match(0xfffffc1f,0xd63f0000))body.push(...write(30,location(here+4n),true))
      retire(i+1)
      direct++
      return finish()
    }
    // Resolve an operation-specific Wasm intrinsic once, at compilation.
    // No instruction fetch or runtime opcode dispatch occurs at this call.
    const id=lower(ins)
    let index=ids.indexOf(id)
    if(index<0){index=ids.length;ids.push(id)}
    body.push(0x20,0)
    emit(here)
    body.push(...storePC,0x20,0,0x41,...signed(ins|0),0x10)
    calls.push(body.length)
    body.push(index,0x04,0x40)
    retire(i+1)
    body.push(0x0b)
  }
  body.push(0x20,0)
  emit(address+4n*BigInt(words.length))
  body.push(...storePC)
  retire(words.length)
  return finish()
}

// Discover successors only inside the same resident executable page. The
// execution lock remains held during translation. No successor runs until
// the guest dispatcher checks execution permission, budget and code version.
function successors(queue,offset,word){
  if((word&0x7c000000)===0x14000000){
    if(word>>>31)queue.add(offset+1)
    queue.add(offset+bits(word,26))
  }else if((word&0x7e000000)===0x34000000 || (word&0xff000010)===0x54000000){
    queue.add(offset+1)
    queue.add(offset+bits(word>>>5,19))
  }else if((word&0x7e000000)===0x36000000){
    queue.add(offset+1)
    queue.add(offset+bits(word>>>5,14))
  }else if((word&0x1c000000)!==0x14000000 || (word>>>10)===(0xd63f0000>>>10)){
    queue.add(offset+1)
  }
}

function blockLength(page,start){
  let end=start
  while(end<page.length && end<start+32){
    const word=page[end]
    if(end>start && word>>>20===0xd53)break
    end++
    if((word&0x1c000000)===0x14000000)break
  }
  return end-start
}

function tagFor(address,words){
  let key=address.toString(16)+':'
  for(let i=0;i<words.length;i++)key+=String.fromCharCode(words[i],words[i]>>>16)
  return key
}

// A cold block links a straight-line Wasm function to the exact operation
// intrinsics selected for its words. The length fixes the call sites and
// all exits. No guest memory, register files or imports live in this cache.
function compileModule(binary){
  // A host can deduplicate immutable code. Instances, imports, operands and
  // tables always stay private to the compiling user context.
  return globalThis.__kilnCompile?.(binary) ?? new WebAssembly.Module(binary)
}

const templates = new Map()
function template(length) {
  let module=templates.get(length)
  if(module)return module
  const imports=[],body=[0]
  for(let i=0;i<length;i++){
    imports.push(1,117,...name(String(i)),0,0,1,117,...name(String(i+32)),3,I,0)
    // op(cpu, immutableOperand); return the retired prefix on a trap,
    // taken branch, changed executable page, or architecture halt.
    body.push(0x20,0,0x23,i,0x10,i,0x04,0x40,0x41,i+1,0x0f,0x0b)
  }
  body.push(0x41,length,0x0b)
  module=compileModule(Uint8Array.from([
    0,97,115,109,1,0,0,0,
    ...section(1,[1,...signature(I,I)]),
    ...section(2,[2*length,...imports]),
    ...section(3,[1,0]),
    ...section(7,[1,...name('run'),0,length]),
    ...section(10,[1,...leb(body.length),...body])
  ]))
  templates.set(length,module)
  return module
}

// One generated function per exact sequence of intrinsics. All calls are
// direct and unrolled. Only operands vary by block. Rows are in private
// translator storage, never in guest virtual memory. The C side enforces
// both execution budget and the 8-word bound (arm64/jit.c).
const shapeWidth=8
function shapeSource(key){
  const body=[0],ids=[],calls=[]
  for(let i=0;i<key.length;i++){
    ids.push(key.charCodeAt(i))
    body.push(0x20,0,0x20,1,0x28,2,4*i,0x10)
    calls.push(body.length)
    body.push(i,0x04,0x40,0x41,i+1,0x0f,0x0b)
  }
  body.push(0x41,key.length,0x0b)
  return {body:new Uint8Array(body),ids,calls}
}

function shapeCache(memory,exports,capacity){
  // Cap generated modules and candidate storage per user instance. A
  // collision can only admit a candidate sooner, never select its code.
  const limit=capacity===2048?128:capacity===16384?512:1536
  const frequency=new Uint8Array(limit*8)
  const shapes=new Map(),pending=[]
  const free=[]
  let allocated=0,observed=0
  return {
    ids:new Uint32Array(shapeWidth),
    find(ids,length,stats){
      let key='',hash=length
      for(let i=0;i<length;i++){
        if(ids[i]>65535)return null
        key+=String.fromCharCode(ids[i])
        hash=Math.imul(hash^ids[i],16777619)
      }
      let shape=shapes.get(key)
      if(shape?.run)return shape.run
      if(!shape){
        if(shapes.size===limit)return null
        const bucket=hash&(frequency.length-1)
        if(frequency[bucket]<2){frequency[bucket]++;return null}
        shape={run:null,key}
        shapes.set(key,shape)
        pending.push(shape)
      }
      // Compile at most one small warm-up group. A simple repetitive
      // workload can benefit even if only one shape is observed.
      const first=shapes.size===pending.length
      if(shapes.size!==limit && pending.length<(first?16:64) &&
          !(first && ++observed>=64))return null
      pending.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)
      for(const candidate of pending)candidate.source=shapeSource(candidate.key)
      pack(pending,memory,exports,stats)
      if(stats)stats.shapesCompiled=(stats.shapesCompiled||0)+pending.length
      for(const candidate of pending)candidate.source=null
      pending.length=0
      return shape.run
    },
    bind(block,slot){
      if(!block.row)block.row=free.pop()||++allocated
      const ptr=exports.kiln_shape(slot,block.row)>>>0
      if(!ptr || block.words.length>shapeWidth)throw Error('Invalid JIT shape row')
      new Uint32Array(memory.buffer,ptr,block.words.length).set(block.words)
    },
    release(block){
      if(block.row){
        free.push(block.row)
        block.row=0
        block.shaped=false
      }
    }
  }
}

function linkCold(memory,exports,programs,page,start,length,address,tag,shapes,stats) {
  const begin=stats?performance.now():0
  const words=page.slice(start,start+length)
  const ids=shapes&&length<=shapeWidth?shapes.ids:null
  if(ids)for(let i=0;i<length;i++)ids[i]=exports.kiln_link(words[i])
  let run=ids&&shapes.find(ids,length,stats)
  const shaped=!!run
  if(!run){
    const u={},table=exports.__indirect_function_table
    for(let i=0;i<length;i++){
      u[i]=table.get(ids?ids[i]:exports.kiln_link(words[i]))
      u[i+32]=words[i]|0
    }
    const prepared=stats?performance.now():0
    const module=template(length)
    const compiled=stats?performance.now():0
    run=new WebAssembly.Instance(module,{u}).exports.run
    if(stats){
      const installed=performance.now()
      stats.packMs+=prepared-begin
      stats.moduleMs+=compiled-prepared
      stats.instanceMs+=installed-compiled
      stats.maxModuleMs=Math.max(stats.maxModuleMs,compiled-prepared)
      stats.maxInstanceMs=Math.max(stats.maxInstanceMs,installed-compiled)
    }
  }else if(stats){
    stats.shapeHits=(stats.shapeHits||0)+1
    stats.shapeWords=(stats.shapeWords||0)+length
  }
  // Retain only an immutable copy of the instruction words until the
  // batch is translated. The original executable page may be gone by then.
  const block={tag,run,source:null,words,address,used:true,shaped,row:0}
  programs.set(tag,block)
  return [block]
}

function compileGroup(memory,exports,programs,page,start,length,address,tag,stats){
  const queue=new Set([start]), entries=[]
  let instructions=0
  for(const at of queue){
    if(at<0 || at>=page.length)continue
    const size=at===start?length:blockLength(page,at)
    const words=page.subarray(at,at+size)
    const pc=address+BigInt((at-start)*4)
    const key=at===start?tag:tagFor(pc,words)
    if(programs.has(key))continue
    const source=translate(words,pc,exports.kiln_lower)
    entries.push({tag:key,source,run:null,used:false})
    instructions+=size
    if(entries.length===16 || instructions>=48)break
    successors(queue,at+size-1,words[size-1])
  }
  pack(entries,memory,exports,stats)
  for(const entry of entries)programs.set(entry.tag,entry)
  return entries
}

// The module layout depends only on the number of imports and functions.
// Cache small headers per worker. The code section length follows the header.
const headers=new Map()
function headerFor(helpers,n){
  const key=helpers*2048+n
  let header=headers.get(key)
  if(header)return header
  const names=[], functions=[]
  for(let i=0;i<helpers;i++)names.push(1,117,...name(String(i)),0,0)
  for(let i=0;i<n;i++)functions.push(...name(String(i)),0,...leb(helpers+i))
  const count=leb(n)
  header=new Uint8Array([
    0,97,115,109,1,0,0,0,
    ...section(1,[1,...signature(I,I)]),
    ...section(2,[...leb(helpers+1),...name('u'),...name('memory'),2,3,0,...leb(65536),...names]),
    ...section(3,[...count,...new Array(n).fill(0)]),
    ...section(7,[...count,...functions]),
    10
  ])
  if(headers.size<512)headers.set(key,header)
  return header
}

// Copy each body once. Only the larger compaction groups can require a
// second byte for helper indices (at most 1024 blocks x 32 instructions).
function pack(entries,memory,exports,stats){
  const begin=stats?performance.now():0
  const u={memory},ids=new Map()
  let size=0
  const count=leb(entries.length)
  for(const entry of entries){
    const {body,ids:helpers,calls}=entry.source
    let length=body.length
    for(const id of helpers){
      if(!ids.has(id)){
        u[ids.size]=exports.__indirect_function_table.get(id)
        ids.set(id,ids.size)
      }
    }
    if(ids.size>128)for(const at of calls)if(ids.get(helpers[body[at]])>=128)length++
    entry.source.length=length
    size+=length+(length<128?1:2)
  }
  const header=headerFor(ids.size,entries.length)
  const sectionSize=leb(size+count.length)
  let offset=header.length+sectionSize.length+count.length
  const binary=new Uint8Array(offset+size)
  binary.set(header)
  binary.set(sectionSize,header.length)
  binary.set(count,header.length+sectionSize.length)
  for(const entry of entries){
    const {body,ids:helpers,calls,length}=entry.source
    if(length<128)binary[offset++]=length
    else{
      binary[offset++]=length|128
      binary[offset++]=length>>>7
    }
    if(length===body.length){
      binary.set(body,offset)
      for(const at of calls)binary[offset+at]=ids.get(helpers[body[at]])
      offset+=length
    }else{
      let i=0
      for(const at of calls){
        while(i<at)binary[offset++]=body[i++]
        const id=ids.get(helpers[body[i++]])
        if(id>=128){
          binary[offset++]=id|128
          binary[offset++]=id>>>7
        }else binary[offset++]=id
      }
      while(i<body.length)binary[offset++]=body[i++]
    }
  }
  const packed=stats?performance.now():0
  const module=compileModule(binary)
  const compiled=stats?performance.now():0
  const group=new WebAssembly.Instance(module,{u}).exports
  if(stats){
    const installed=performance.now()
    stats.packMs+=packed-begin
    stats.moduleMs+=compiled-packed
    stats.instanceMs+=installed-compiled
    stats.maxModuleMs=Math.max(stats.maxModuleMs,compiled-packed)
    stats.maxInstanceMs=Math.max(stats.maxInstanceMs,installed-compiled)
  }
  for(let i=0;i<entries.length;i++)entries[i].run=group[i]
  return {module,ids:[...ids.keys()]}
}

// A worker may replace its user instance on exec. Keep only numeric
// counters here, never a reference to an instance, a program or a page.
let workerTrace
function traceBucket(report,observer){
  if(workerTrace?.report===report)return workerTrace
  const empty=()=>({
    requests:0,tableBinds:0,cacheHits:0,cacheMisses:0,
    packMs:0,moduleMs:0,instanceMs:0,maxModuleMs:0,maxInstanceMs:0,
    compileMs:0,bindMs:0,compactMs:0,compiledBlocks:0,
    directInstructions:0,helperInstructions:0,compactions:0,
    compactedBlocks:0,discardedBlocks:0,evictedBlocks:0,
    cacheSize:0,tableSlots:0
  })
  const trace={report,start:performance.now(),counts:empty()}
  trace.flush=(end=performance.now())=>{
    const durationMs=end-trace.start
    const counts=trace.counts
    trace.start=end
    if(!counts.requests)return
    trace.counts=empty()
    // A failing trace sink must never interrupt guest execution.
    try{report('jit',{durationMs,elapsedMs:durationMs,...counts})}catch{}
  }
  if(observer)observer.bindJit(()=>trace.flush())
  else globalThis.__kilnFlushJit=()=>trace.flush()
  workerTrace=trace
  return trace
}

// Per scheduler lane and exact translator module. Store closed code only:
// no page pointers, guest memory, function imports or previous instances.
// A binding requires all instruction words, including the exact length.
// C checks execution permission, version and slice budget before dispatch.
const libraries=new WeakMap()
function sharedLibrary(runtime){
  if(!libraries.has(runtime))libraries.set(runtime,{index:new Map(),bundles:[]})
  return libraries.get(runtime)
}
function publish(library,descriptor,batch,owner){
  const {bundles,index}=library
  if(bundles.length>=12){
    const oldest=bundles.shift()
    for(const key of oldest.keys)if(index.get(key)?.bundle===oldest)index.delete(key)
  }
  const bundle={...descriptor,keys:[],owner}
  bundles.push(bundle)
  for(let i=0;i<batch.length;i++){
    const key=batch[i].tag.indexOf(':')
    const words=batch[i].tag.slice(key+1)
    if(index.has(words))continue
    bundle.keys.push(words)
    index.set(words,{bundle,i})
  }
}

export function compiler(memory,instance,runtime,metrics,observer){
  const library=runtime&&sharedLibrary(runtime)
  const owner=Symbol()
  const bindings=new WeakMap()
  function lookup(tag){
    const match=library.index.get(tag.slice(tag.indexOf(':')+1))
    if(!match)return
    const {bundle,i}=match
    let state=bindings.get(bundle)
    if(!state){
      state={hits:0}
      bindings.set(bundle,state)
    }
    if(!state.functions){
      // Do not instantiate a large group to run a single common RET.
      if(++state.hits<24)return
      const u={memory},table=instance().exports.__indirect_function_table
      bundle.ids.forEach((id,index)=>{u[index]=table.get(id)})
      state.functions=new WebAssembly.Instance(bundle.module,{u}).exports
      if(metrics)metrics.bindings++
    }
    if(metrics){
      metrics.reuses++
      if(bundle.owner!==owner)metrics.shared=(metrics.shared||0)+1
    }
    return state.functions[i]
  }
  // No table or version vector for workers that never enter guest code.
  const blocks=[]
  let versions,shapes,history,configured=false,adaptive=false,batchSize=128
  const programs=new Map()
  // Retain a short window of speculative code. Compact executed functions
  // into larger modules to bound Wasm instance overhead on large desktops.
  const recent=new Array(128), groups=new Array(512), pending=[]
  function configure(bind,large){
    const capacity=bind?instance().exports.kiln_slots?.():0
    if(capacity){
      if(![2048,16384,65536].includes(capacity)||large!==(capacity===65536))
        throw Error("Invalid JIT cache geometry")
      adaptive=true
      if(instance().exports.kiln_shape){
        shapes=shapeCache(memory,instance().exports,capacity)
        history=new Uint32Array(Math.min(16384,capacity))
      }
      blocks.length=capacity
      recent.length=large?512:256
      batchSize=large?1024:512
      groups.length=large?128:capacity/batchSize
    }else{
      blocks.length=large?262144:65536
      groups.length=large?4096:512
    }
    configured=true
  }
  let head=0, cursor=0
  let tableBase
  function rebind(block,fn){
    if(block.slot!==undefined && blocks[block.slot]===block){
      const exports=instance().exports
      if(block.row)exports.kiln_shape(block.slot,0)
      exports.__indirect_function_table.set(tableBase+block.slot,fn)
      if(fn===exports.kiln_miss)blocks[block.slot]=undefined
    }
    if(block.row)shapes.release(block)
  }
  function worthKeeping(entry,exports){
    const hits=exports.kiln_reused(entry.slot)
    if(!history)return !!hits
    // Remember prior discarded blocks across the short window so a loop
    // just larger than the window cannot keep relinking indefinitely.
    // This fingerprint controls promotion only. Execution always uses the
    // exact current PC, words and page generation.
    const pc=Number(entry.address)
    const hash=(Math.imul(pc,0x9e3779b1)^entry.words[0]^entry.words.length)>>>0 || 1
    const bucket=(hash>>>16)&(history.length-1)
    const repeated=history[bucket]===hash
    history[bucket]=hash
    // Require more work before specializing a short, shared chain. A
    // later recurrence still gets promoted, independent of chain length.
    return repeated || hits*entry.words.length>=(entry.shaped?4:1)
  }
  function remember(entries,exports){
    const old=recent[head]
    recent[head]=entries
    head=(head+1)%recent.length
    if(!old)return
    for(const entry of old){
      if(!entry.used){programs.delete(entry.tag);continue}
      // Guest hits stay entirely in Wasm. Consult the slot only once,
      // when the cold window expires, and never evict its replacement.
      if(adaptive && (blocks[entry.slot]!==entry || !worthKeeping(entry,exports))){
        programs.delete(entry.tag)
        rebind(entry,exports.kiln_miss)
        entry.run=null
        entry.words=null
        continue
      }
      pending.push(entry)
      if(pending.length<batchSize)continue
      const batch=pending.splice(0)
      if(batch[0].words){
        for(const b of batch){
          b.source=translate(b.words,b.address,exports.kiln_lower,!!library)
          b.words=null
        }
      }
      const descriptor=pack(batch,memory,exports)
      if(library && adaptive)publish(library,descriptor,batch,owner)
      for(const block of batch){
        rebind(block,block.run)
        block.source=null
      }
      const expired=groups[cursor]
      if(expired)for(const retired of expired){
        programs.delete(retired.tag)
        rebind(retired,exports.kiln_miss)
        retired.run=null
      }
      groups[cursor]=batch
      cursor=(cursor+1)%groups.length
    }
  }
  const generate=(memory,exports,programs,page,start,length,address,tag,stats)=>exports.kiln_link?
    linkCold(memory,exports,programs,page,start,length,address,tag,shapes,stats):
    compileGroup(memory,exports,programs,page,start,length,address,tag,stats)
  let build=generate,retain=remember
  function dispatch(cpu,key,ptr,length,budget){
    const large=!!(length&256)
    if(large && (length&192)!==192)throw Error("Invalid desktop cache mode")
    if(!configured)configure(!!(length&128),large)
    if(large && blocks.length!==(adaptive?65536:262144))throw Error("Invalid desktop cache mode")
    length&=~256
    const slot=key & (blocks.length-1)
    let block=versions?.[slot]===key?blocks[slot]:null
    if(ptr){
      // Bit 6 identifies a pointer into a full executable page (arm64/jit.c).
      // Older callers provide only the requested instruction words.
      const resident=!!(length&64)
      const bind=!!(length&128)
      if(bind && (!resident||key!==slot))throw Error("Invalid block slot")
      length&=~192
      if(length<1||length>32||length>budget)throw Error("Invalid block length")
      const buffer=memory.buffer
      const address=new DataView(buffer).getBigUint64((cpu>>>0)+pc,true)
      const start=resident?Number(address&4095n)>>>2:0
      const page=new Uint32Array(buffer,(ptr>>>0)-start*4,resident?1024:length)
      if(start+length>page.length)throw Error("Block crosses page")
      const tag=tagFor(address,page.subarray(start,start+length))
      block=programs.get(tag)
      if(!block&&library&&adaptive&&bind){
        const run=lookup(tag)
        if(run)block={run}
      }
      if(!block){
        const exports=instance().exports
        const entries=build(memory,exports,programs,page,start,length,address,tag)
        block=entries[0]
        retain(entries,exports)
      }
      block.used=true
      blocks[slot]=block
      if(bind){
        const table=instance().exports.__indirect_function_table
        tableBase??=table.grow(blocks.length)
        if(block.shaped){
          if(block.slot!==undefined && block.slot!==slot && blocks[block.slot]===block){
            table.set(tableBase+block.slot,instance().exports.kiln_miss)
            blocks[block.slot]=undefined
          }
          shapes.bind(block,slot)
        }
        block.slot=slot
        table.set(tableBase+slot,block.run)
        return tableBase+slot
      }
      versions??=new Int32Array(blocks.length)
      versions[slot]=key
    }
    return block?.run ? block.run(cpu,budget) : 0
  }

  // Install wrappers only in a traced worker. Table hits execute entirely
  // in Wasm. Cache hits here mean an exact program-tag hit on a JS request.
  const report=observer?.emit??globalThis.__kilnTrace
  if(typeof report!=='function')return dispatch
  const trace=traceBucket(report,observer)
  build=(...args)=>{
    const c=trace.counts
    const start=performance.now()
    const entries=generate(...args,c)
    c.compileMs+=performance.now()-start
    c.cacheMisses++
    c.compiledBlocks+=entries.length
    for(const {source,words} of entries){
      if(words){c.helperInstructions+=words.length;continue}
      c.directInstructions+=source.direct
      c.helperInstructions+=source.calls.length
    }
    return entries
  }
  retain=(entries,exports)=>{
    const c=trace.counts
    const size=programs.size,index=cursor,expired=groups[index]
    const start=performance.now()
    remember(entries,exports)
    c.compactMs+=performance.now()-start
    // A speculative group contributes at most 16 entries, so a single
    // insertion can displace at most one compaction batch.
    const evicted=cursor!==index&&expired?expired.length:0
    if(cursor!==index){
      c.compactions++
      c.compactedBlocks+=groups[index].length
    }
    c.evictedBlocks+=evicted
    c.discardedBlocks+=size-programs.size-evicted
  }
  return (cpu,key,ptr,length,budget)=>{
    if(!ptr)return dispatch(cpu,key,ptr,length,budget)
    const c=trace.counts
    const misses=c.cacheMisses,prior=c.compileMs+c.compactMs
    const start=performance.now()
    const result=dispatch(cpu,key,ptr,length,budget)
    const end=performance.now()
    c.requests++
    if(c.cacheMisses===misses)c.cacheHits++
    if(length&128){
      c.tableBinds++
      c.bindMs+=Math.max(0,end-start-(c.compileMs+c.compactMs-prior))
    }
    // Last-observed gauges, all other counters are deltas for the bucket.
    c.cacheSize=programs.size
    c.tableSlots=tableBase===undefined?0:blocks.length
    if(end-trace.start>=1000)trace.flush(end)
    return result
  }
}
