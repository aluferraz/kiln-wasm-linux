// Preserve the Wasm atomic.wait result codes. waitAsync compares and
// registers atomically on the same shared backing store as atomic.notify.
function status(result){
  if(result==='ok')return 0
  if(result==='not-equal')return 1
  if(result==='timed-out')return 2
  throw Error('Unexpected atomic wait result')
}
export function waits(memory,pooled){
  function bind(Type){
    function park(address,expected,ns){
      const cell=new Type(memory.buffer,address>>>0,1)
      const ms=ns<0n?Infinity:Number(ns)/1e6
      if(!pooled)return status(Atomics.wait(cell,0,expected,ms))
      // Infinite wait32 sites are guarded by Linux predicate loops (the
      // scheduler, cancelled bootstrap and contended locks). Recheck them
      // periodically, even if an engine fails to deliver a notification.
      const duration=Type===Int32Array && ns<0n?500:ms
      const result=Atomics.waitAsync(cell,0,expected,duration)
      if(result.async)return result.value.then(status)
      // cpu_relax polls an IRQ summary while waiting for another task.
      // If an IRQ is already pending the comparison fails immediately.
      // Always give siblings a turn here, including a queued wakeup on
      // the same worker. A resolved Promise alone can starve the task queue.
      if(Type===BigInt64Array){
        const turn=new Promise(resolve=>setTimeout(resolve,0))
        return turn.then(()=>status(result.value))
      }
      return status(result.value)
    }
    return pooled?new WebAssembly.Suspending(park):park
  }
  return {park32:bind(Int32Array),park64:bind(BigInt64Array)}
}

export function laneCount(module,cpus,override){
  if(!WebAssembly.Suspending||!WebAssembly.promising||!Atomics.waitAsync||
     !WebAssembly.Module.imports(module).some(x=>x.module==='kernel'&&x.name==='park32'))return 0
  if(override==null&&typeof document==="undefined"&&typeof process!=="undefined")override=process.env?.KILN_LANES
  if(override!=null && /^[0-8]$/.test(override))return Number(override)
  return Math.min(8,Math.max(2,cpus*2))
}

// Keep only stateless modules. The fingerprint narrows the search, never
// authorizes a hit. Exact equality covers instructions, imports, ABI and PC.
export function codeStore(limit=6<<20,maxEntries=256){
  const entries=new Map()
  let bytes=0,hits=0,misses=0
  function compile(raw){
    if(raw.byteLength>limit)return new WebAssembly.Module(raw)
    const data=new Uint8Array(raw.buffer,raw.byteOffset,raw.byteLength)
    let key=data.length
    const stride=Math.max(1,data.length>>>7)
    for(let i=0;i<data.length;i+=stride)key=Math.imul(key^data[i],16777619)
    const previous=entries.get(key)
    if(previous){
      entries.delete(key)
      const saved=previous.data
      let equal=saved.length===data.length
      for(let i=0;equal&&i<data.length;i++)equal=saved[i]===data[i]
      if(equal){
        entries.set(key,previous)
        hits++
        return previous.module
      }
      bytes-=saved.length
    }
    const copy=data.slice()
    const module=new WebAssembly.Module(copy)
    misses++
    while(entries.size && (bytes+copy.length>limit || entries.size>=maxEntries)){
      const first=entries.keys().next().value
      bytes-=entries.get(first).data.length
      entries.delete(first)
    }
    entries.set(key,{data:copy,module})
    bytes+=copy.length
    return module
  }
  return {compile,stats:()=>({hits,misses,bytes,entries:entries.size})}
}

// Structured cloning creates new JS wrappers for the same compiled image.
// Canonicalize one translator per lane by its *entire* executable. A private
// read-only-by-construction copy is shared by exec and clone messages, never
// mapped into the guest. An unrecognized image continues with its own module.
export function translatorRegistry(){
  let pinned
  let joined=0
  function accept(module,bytes){
    if(!bytes || !bytes.byteLength || bytes.byteLength>1048576)return {module}
    if(pinned){
      if(pinned.imageBytes.length!==bytes.length)return {module}
      for(let i=0;i<bytes.length;i++)if(pinned.imageBytes[i]!==bytes[i])return {module}
      joined++
      return pinned
    }
    if(!WebAssembly.Module.exports(module).some(e=>e.kind==='function'&&e.name==='kiln_slots'))return {module}
    let imageBytes=bytes
    if(!(bytes.buffer instanceof SharedArrayBuffer)){
      imageBytes=new Uint8Array(new SharedArrayBuffer(bytes.byteLength))
      imageBytes.set(bytes)
    }
    return pinned={module,imageBytes}
  }
  return {accept,stats:()=>joined}
}
