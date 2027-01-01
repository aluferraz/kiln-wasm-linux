// Expose the kernel's existing globals and entropy entry point to the host.
// No instruction changes. Refuse stripped modules or an unfamiliar global ABI.
export const globals = ['__stack_pointer','__tls_base','current_cpu','current_task','thread_done']
const entropy = 'add_bootloader_randomness'
function leb(n){
  const bytes=[]
  do { bytes.push((n&127)|(n>127?128:0)); n>>>=7 } while(n)
  return Buffer.from(bytes)
}
export function withExports(bytes){
  let pos=8, exports, globalCount, mix
  function u32(){
    let n=0
    for(let shift=0;shift<35;shift+=7){
      const b=bytes.readUInt8(pos++)
      n|=(b&127)<<shift
      if(b<128)return n>>>0
    }
    throw Error('Invalid Wasm integer')
  }
  function end(){ const size=u32(); return pos+size }
  const names=[]
  while(pos<bytes.length){
    const start=pos, id=bytes[pos++], next=end()
    if(id===6)globalCount=u32()
    if(id===7)exports={start,next,count:u32(),offset:pos}
    if(id===0){
      const limit=end()
      if(bytes.toString('utf8',pos,limit)==='name'){
        pos=limit
        while(pos<next){
          const kind=bytes[pos++], stop=end()
          if(kind===1||kind===7){
            for(let count=u32();count>0;count--){
              const i=u32(), last=end()
              if(kind===7)names[i]=bytes.toString('utf8',pos,last)
              else if(last-pos===entropy.length&&bytes.toString('utf8',pos,last)===entropy)mix=i
              pos=last
            }
          }
          pos=stop
        }
      }
    }
    pos=next
  }
  if(!exports||mix===undefined||globalCount!==globals.length||names.join()!==globals.join())
    throw Error('Unsupported Kiln kernel checkpoint ABI')
  const {start,next,count,offset}=exports
  const extra=[...globals,entropy].flatMap((name,i)=>[
    leb(name.length), Buffer.from(name),Buffer.from([name===entropy?0:3]),leb(name===entropy?mix:i)
  ])
  const payload=Buffer.concat([leb(count+globals.length+1),bytes.subarray(offset,next),...extra])
  return Buffer.concat([bytes.subarray(0,start+1),leb(payload.length),payload,bytes.subarray(next)])
}
