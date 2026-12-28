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
const load=(off,wide)=>[...base,wide?0x29:0x28,wide?3:2,...leb(off)]
const registers=[false,true].map(wide=>Array.from({length:33},(_,n)=>
  n===31?(wide?const64(0):const32(0)):load(n===32?sp:n*8,wide)))
const reg=(n,wide,stack=false)=>registers[+wide][n===31&&stack?32:n]
const write=(n,value,wide,stack=false)=>n===31&&!stack?[]:
  [...base,...value,...(wide?[]:[0xad]),0x37,3,...leb(n===31?sp:n*8)]
const setPC=value=>[...base,...value,0x37,3,...leb(pc)]
const bits=(n,count)=>(n<<(32-count))>>(32-count)
function conditional(code){
  const bit=i=>[...load(nzcv,false),...const32(i),0x76,...const32(1),0x71]
  const n=bit(31),z=bit(30),c=bit(29),v=bit(28)
  const choices=[z,c,n,v,[...c,...z,0x45,0x71],[...n,...v,0x46],[...z,0x45,...n,...v,0x46,0x71],const32(1)]
  return [...choices[code>>1],...(code&1&&code!==15?[0x45]:[])]
}

const conditions=Array.from({length:16},(_,i)=>conditional(i))

export function emitBlock(words,address,lower) {
  const source=translate(words,address,lower)
  const {ids,body}=source
  const binary=new Uint8Array([...modulePrefix(ids),...section(10,[1,...leb(body.length),...body])])
  return {...source,binary}
}

function translate(words,address,lower) {
  const ids=[]
  const calls=[]
  const body=[1,1,I,0x03,0x40] // local 2 counts retires across loop backedges
  let direct=0
  const count=n=>[...local(2),...const32(n),0x6a]
  for(let i=0;i<words.length;i++){
    const ins=words[i], here=address+BigInt(i*4)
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
    }else if(match(0x1f000000,0x0a000000)&&((ins>>>29)&3)!==3&&(wide||!(ins&0x8000))){
      const logic=[op(0x71,0x83),op(0x72,0x84),op(0x73,0x85)][(ins>>>29)&3]
      const invert=ins&0x200000?[...constant(-1),op(0x73,0x85)]:[]
      code=write(rd,[...reg(rn,wide),...rhs((ins>>>22)&3,(ins>>>10)&63),...invert,logic],wide)
    }else if(match(0x1f800000,0x12800000)&&((ins>>>29)&3)!==1&&(wide||!(ins&0x400000))){
      const shift=BigInt(((ins>>>21)&3)*16)
      const v=BigInt((ins>>>5)&65535)<<shift
      const kind=(ins>>>29)&3
      const literal=n=>constant(wide?n:Number(BigInt.asIntN(32,n)))
      const value=kind===3?[...reg(rd,wide),...literal(~(65535n<<shift)),op(0x71,0x83),...literal(v),op(0x72,0x84)]:literal(kind===0?~v:v)
      code=write(rd,value,wide)
    }else if(match(0x7fe00000,0x1b000000)){
      code=write(rd,[...reg((ins>>>10)&31,wide),...reg(rn,wide),...reg(rm,wide),op(0x6c,0x7e),
        ins&0x8000?op(0x6b,0x7d):op(0x6a,0x7c)],wide)
    }else if(match(0x1f000000,0x10000000)){ // ADR, ADRP
      const offset=BigInt(bits(((ins>>>5)&0x7ffff)*4+((ins>>>29)&3),21))
      code=write(rd,const64(wide?(here&-4096n)+(offset<<12n):here+offset),true)
    }
    if(code!==null){body.push(...code);direct++;continue}
    let target,cond
    if(match(0x7c000000,0x14000000)){
      if(wide)body.push(...write(30,const64(here+4n),true))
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
      if(target===address){
        body.push(...count(i+1),0x21,2)
        body.push(...(cond||const32(1)),...count(i+1),...local(1),0x4d,0x71,0x0d,0)
        // Re-evaluate the branch condition at a budget boundary.
        body.push(...setPC(cond?[...const64(target),...const64(here+4n),...cond,0x1b]:const64(target)),...local(2),0x0f)
      }else{
        body.push(...setPC(cond?[...const64(target),...const64(here+4n),...cond,0x1b]:const64(target)),...count(i+1),0x0f)
      }
      body.push(0x0b,0,0x0b)
      return {direct,ids,body,calls}
    }
    if (match(0xfffffc1f,0xd61f0000)||match(0xfffffc1f,0xd63f0000)||match(0xfffffc1f,0xd65f0000)){
      body.push(...setPC(reg(rn,true)))
      if(match(0xfffffc1f,0xd63f0000))body.push(...write(30,const64(here+4n),true))
      body.push(...count(i+1),0x0f)
      direct++
      body.push(0x0b,0,0x0b)
      return {direct,ids,body,calls}
    }
    // Resolve an operation-specific Wasm intrinsic once, at compilation.
    // No instruction fetch or runtime opcode dispatch occurs at this call.
    const id=lower(ins)
    let index=ids.indexOf(id)
    if(index<0){index=ids.length;ids.push(id)}
    body.push(...setPC(const64(here)),...base,...const32(ins),0x10)
    calls.push(body.length)
    body.push(index,0x04,0x40,...count(i+1),0x0f,0x0b)
  }
  body.push(...setPC(const64(address+4n*BigInt(words.length))),...count(words.length),0x0f,0x0b,0,0x0b)
  return {direct,ids,body,calls}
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
  return address.toString(16)+':'+words.join(',')
}

function compileGroup(memory,exports,programs,page,start,length,address,tag){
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
  pack(entries,memory,exports)
  for(const entry of entries)programs.set(entry.tag,entry)
  return entries
}

// Local helper indices fit in a byte because each block is limited to
// 32 instructions. Group indices can need more than one LEB byte.
function pack(entries, memory, exports) {
  const u={memory}, names=[], functions=[], code=[], ids=new Map()
  const n=entries.length
  const count=leb(n)
  let size=0
  for(const entry of entries){
    const {body,ids:helpers,calls}=entry.source
    const fn=calls.length?[]:body
    let offset=0
    for(const at of calls){
      const id=helpers[body[at]]
      if(!ids.has(id))ids.set(id,ids.size)
      for(;offset<at;offset++)fn.push(body[offset])
      fn.push(...leb(ids.get(id)))
      offset++
    }
    if(calls.length)for(;offset<body.length;offset++)fn.push(body[offset])
    const prefix=leb(fn.length)
    code.push(prefix,fn)
    size+=prefix.length+fn.length
  }
  for(const [id,index] of ids){
    u[index]=exports.__indirect_function_table.get(id)
    names.push(1,117,...name(String(index)),0,0)
  }
  for(let i=0;i<n;i++)functions.push(...name(String(i)),0,...leb(ids.size+i))
  const header=[
    0,97,115,109,1,0,0,0,
    ...section(1,[1,...signature(I,I)]),
    ...section(2,[...leb(ids.size+1),...name('u'),...name('memory'),2,3,0,...leb(65536),...names]),
    ...section(3,[...count,...new Array(n).fill(0)]),
    ...section(7,[...count,...functions]),
    10,...leb(size+count.length),...count
  ]
  const binary=new Uint8Array(header.length+size)
  binary.set(header)
  let offset=header.length
  for(const part of code){
    binary.set(part,offset)
    offset+=part.length
  }
  const group=new WebAssembly.Instance(new WebAssembly.Module(binary),{u}).exports
  for(let i=0;i<n;i++){
    entries[i].run=group[i]
  }
}

export function compiler(memory,instance){
  const blocks=new Array(65536)
  const versions=new Int32Array(blocks.length)
  const programs=new Map()
  // Retain a short window of speculative code. Compact executed functions
  // into larger modules to bound Wasm instance overhead on large desktops.
  const recent=new Array(128), groups=new Array(512), pending=[]
  let head=0, cursor=0
  let tableBase
  function rebind(block,fn){
    if(block.slot!==undefined && blocks[block.slot]===block)
      instance().exports.__indirect_function_table.set(tableBase+block.slot,fn)
  }
  function remember(entries,exports){
    const old=recent[head]
    recent[head]=entries
    head=(head+1)%recent.length
    if(!old)return
    for(const entry of old){
      if(!entry.used){programs.delete(entry.tag);continue}
      pending.push(entry)
      if(pending.length<128)continue
      const batch=pending.splice(0)
      pack(batch,memory,exports)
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
  return (cpu,key,ptr,length,budget)=>{
    if(length&256){
      if((length&192)!==192 || (tableBase!==undefined && blocks.length!==262144))
        throw Error("Invalid desktop cache mode")
      if(blocks.length!==262144){
        blocks.length=262144
        groups.length=4096
      }
      length&=~256
    }
    const slot=key & (blocks.length-1)
    let block=versions[slot]===key?blocks[slot]:null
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
      if(!block){
        const exports=instance().exports
        const entries=compileGroup(memory,exports,programs,page,start,length,address,tag)
        block=entries[0]
        remember(entries,exports)
      }
      block.used=true
      blocks[slot]=block
      if(bind){
        const table=instance().exports.__indirect_function_table
        tableBase??=table.grow(blocks.length)
        block.slot=slot
        table.set(tableBase+slot,block.run)
        return tableBase+slot
      }
      versions[slot]=key
    }
    return block?.run ? block.run(cpu,budget) : 0
  }
}
