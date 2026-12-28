// Records are published with a release store after their fields are written.
// A second sequence check catches wraparound during a read. No guest text
// except the kernel comm field (restricted below), paths, buffers or arguments.
export function readKernelTrace(machine,emit){
  let cursor=0,previous=[],vmPrevious=[],last=0,lost=0
  const tasks=new Map(), decoder=new TextDecoder()
  return function drain(final=false){
    const ptr=machine.profileAddress?.()>>>0
    if(!ptr)return
    const buf=machine.memory.buffer
    const head=new Uint32Array(buf,ptr,514)
    const end=Atomics.load(head,0),capacity=head[1]&65535,extended=head[1]===98304
    if(capacity!==32768)throw Error('Unexpected kernel trace format')
    if(end-cursor>capacity){
      lost+=end-cursor-capacity
      cursor=end-capacity
    }
    const words=new Uint32Array(buf,ptr+(extended?2312:2056),capacity*14)
    let records=[],labels=[]
    for(;cursor<end;cursor++){
      const offset=(cursor%capacity)*14,seq=cursor+1
      if(Atomics.load(words,offset)!==seq)break
      const [kind,tid,tgid,cpu,arg,lo,hi]=words.subarray(offset+1,offset+8)
      const taskId=cpu+':'+tid
      const ns=(i)=>words[offset+i+1]*4294967296+words[offset+i]
      const ts=(hi*4294967296+lo)/1e6
      const duration=kind===3?ns(12)/1e6:0
      let label
      const nameKey=words[offset+8]
      if(tasks.get(taskId)!==nameKey){
        const bytes=new Uint8Array(buf,words.byteOffset+(offset+8)*4,16).slice()
        const name=decoder.decode(bytes).split('\0')[0]
        label=/^[a-z0-9_:.+-]{1,16}$/i.test(name)?name:'guest'
      }
      if(Atomics.load(words,offset)!==seq){lost++;continue}
      if(label){tasks.set(taskId,nameKey);labels.push([cpu,tid,tgid,label])}
      records.push([ts,kind,tid,tgid,cpu,arg,duration])
      if(records.length>=512){
        emit('kernel',{records,labels,lost})
        records=[];labels=[]
      }
    }
    if(records.length)emit('kernel',{records,labels,lost})
    const now=performance.now()
    if(now-last>=1000||final){
      const calls={}
      for(let i=0;i<512;i++){
        const count=Atomics.load(head,i+2)
        const delta=(count-(previous[i]||0))>>>0
        if(delta)calls[i]=delta
        previous[i]=count
      }
      if(extended){
        const counters=new Uint32Array(buf,ptr+2056,64),ops={}
        for(let op=0;op<16;op++){
          const delta=[0,16,32,48].map(offset=>{
            const idx=op+offset
            const value=Atomics.load(counters,idx)
            const diff=(value-(vmPrevious[idx]||0))>>>0
            vmPrevious[idx]=value
            return diff
          })
          if(delta.some(Boolean))ops[op]=delta
        }
        emit('vm-operations',{ops,durationMs:now-last})
      }
      emit('syscalls',{calls,lost,unpublished:end-cursor,durationMs:now-last})
      last=now
    }
  }
}
