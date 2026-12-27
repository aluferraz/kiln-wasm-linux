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
const const64=n=>[0x42,...signed(BigInt.asIntN(64,BigInt(n)))]
const local=n=>[0x20,n]
const base=local(0)
const pc=248, nzcv=256, sp=272
const load=(off,wide)=>[...base,wide?0x29:0x28,wide?3:2,...leb(off)]
const reg=(n,wide,stack=false)=>n===31&&!stack?(wide?const64(0):const32(0)):load(n===31?sp:n*8,wide)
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

export function emitBlock(words,address,lower) {
  const ids=[]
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
      cond=conditional(ins&15)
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
      break
    }
    if (match(0xfffffc1f,0xd61f0000)||match(0xfffffc1f,0xd63f0000)||match(0xfffffc1f,0xd65f0000)){
      body.push(...setPC(reg(rn,true)))
      if(match(0xfffffc1f,0xd63f0000))body.push(...write(30,const64(here+4n),true))
      body.push(...count(i+1),0x0f)
      direct++
      break
    }
    // Resolve an operation-specific Wasm intrinsic once, at compilation.
    // No instruction fetch or runtime opcode dispatch occurs at this call.
    const id=lower(ins)
    let index=ids.indexOf(id)
    if(index<0){index=ids.length;ids.push(id)}
    body.push(...setPC(const64(here)),...base,...const32(ins),0x10,index,0x04,0x40,...count(i+1),0x0f,0x0b)
  }
  body.push(...setPC(const64(address+4n*BigInt(words.length))),...count(words.length),0x0f,0x0b,0,0x0b)
  const binary=new Uint8Array([...modulePrefix(ids),...section(10,[1,...leb(body.length),...body])])
  return {binary,direct,ids}
}

export function compiler(memory,instance){
  // Each worker retains Wasm instances for its own hot blocks. Bound
  // aggregate browser memory when Qt starts many guest threads.
  const browserWorker=typeof WorkerGlobalScope!=='undefined'
  const blocks=new Array(browserWorker?8192:32768)
  const versions=new Int32Array(blocks.length)
  const tags=new Array(blocks.length/2)
  let insertion=0
  // A mapping change invalidates the in-process PC cache. Reuse a compiled
  // module only when the complete block and its location match byte for byte.
  const programs=new Map()

  return (cpu,key,ptr,length,budget)=>{
    const slot=key & (blocks.length-1)
    let block=versions[slot]===key?blocks[slot]:null
    if(ptr){
      if(!length||length>32||length>budget)throw Error("Invalid block length")
      const view=new DataView(memory.buffer)
      const address=view.getBigUint64((cpu>>>0)+pc,true)
      const words=new Uint32Array(memory.buffer,ptr>>>0,length).slice()
      const tag=address.toString(16)+':'+words.join(',')
      block=programs.get(tag)
      if(!block){
      const exports=instance().exports
      const {binary,ids}=emitBlock(words,address,exports.kiln_lower)

      const module=new WebAssembly.Module(binary)
      const imports={u:{memory}}
      for (const [index,id] of ids.entries())imports.u[index]=exports.__indirect_function_table.get(id)
      block=new WebAssembly.Instance(module,imports).exports.run
      const victim=insertion++ & (tags.length-1)
      if(tags[victim]!==undefined)programs.delete(tags[victim])
      tags[victim]=tag
      programs.set(tag,block)
      }
      blocks[slot]=block
      versions[slot]=key
    }
    return block?block(cpu,budget):0
  }
}
