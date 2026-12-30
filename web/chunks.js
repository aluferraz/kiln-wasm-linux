// Immutable, independently compressed objects. Offsets are always in raw bytes.
const MiB = 1024*1024

async function bytes(response,limit,gzip=false){
  if(!response.ok || !response.body)throw Error('Asset request failed: HTTP '+response.status)
  const stream=gzip?response.body.pipeThrough(new DecompressionStream('gzip')):response.body
  const reader=stream.getReader()
  const result=new Uint8Array(limit)
  let used=0
  try {
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      if(used+value.length>limit)throw Error('Oversized chunk')
      result.set(value,used)
      used+=value.length
    }
  } finally {await reader.cancel().catch(()=>{})}
  return result.subarray(0,used)
}

export async function chunkStore(url,{fetcher=fetch,parallel=6,cacheMiB=96,onProgress}={}){
  if(!Number.isInteger(parallel)||parallel<1||parallel>12)throw RangeError('Invalid concurrency')
  const response=await fetcher(url,{cache:'no-cache'})
  const manifest=JSON.parse(new TextDecoder().decode(await bytes(response,MiB)))
  const {parts,size,partSize}=manifest
  if(manifest.version!==1 || !Number.isSafeInteger(size)||size<=0||size>4*1024*MiB||
     ![MiB/4,MiB/2,2*MiB,8*MiB].includes(partSize)||!Array.isArray(parts)||parts.length!==Math.ceil(size/partSize)||
     parts.some(p=>typeof p.hash!=='string'||!(/^[a-f0-9]{64}$/).test(p.hash)||
       !Number.isInteger(p.size)||p.size<1||p.size>partSize||typeof p.gzip!=='boolean'))
    throw Error('Invalid chunk index')
  const rawSize=i=>Math.min(partSize,size-i*partSize)
  const limit=Math.max(parallel,Math.floor(cacheMiB*MiB/partSize))
  const cache=new Map(),requests=new Map(),queue=[],loaded=new Set()
  const cancel=new AbortController()
  let active=0,received=0
  async function download(i){
    const p=parts[i]
    const src=new URL('chunks/'+p.hash+'.bin',url)
    for(let attempt=0;;attempt++){
      cancel.signal.throwIfAborted()
      try {
        const trace=globalThis.__kilnTrace
        const started=trace?performance.now():0
        const signal=AbortSignal.any([cancel.signal,AbortSignal.timeout(30000)])
        const packed=await bytes(await fetcher(src,{signal,cache:attempt?'reload':'force-cache'}),p.size)
        if(packed.length!==p.size)throw Error('Incomplete chunk')
        const downloaded=trace?performance.now():0
        const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',packed))
        if(Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')!==p.hash)
          throw Error('Chunk checksum mismatch')
        const data=p.gzip?await bytes(new Response(packed),rawSize(i),true):packed
        if(data.length!==rawSize(i))throw Error('Incorrect expanded chunk size')
        trace?.('disk-chunk',{index:i,bytes:packed.length,cachedBefore:loaded.has(i),attempt,
          durationMs:performance.now()-started,verifyAndExpandMs:performance.now()-downloaded})
        if(!loaded.has(i)){
          loaded.add(i)
          received+=packed.length
          onProgress?.({received,loaded:loaded.size,total:parts.length})
        }
        return data
      }catch(e){
        if(attempt>=2||cancel.signal.aborted)throw e
        await new Promise(r=>setTimeout(r,150*(attempt+1)))
      }
    }
  }
  function pump(){
    while(queue.length && active<parallel){
      const {i,resolve,reject}=queue.shift()
      active++
      download(i).then(data=>{
        if(!cancel.signal.aborted){
          cache.set(i,data)
          if(cache.size>limit)cache.delete(cache.keys().next().value)
        }
        resolve(data)
      },reject).finally(()=>{active--;requests.delete(i);pump()})
    }
  }
  function part(i,priority=true){
    if(cancel.signal.aborted)return Promise.reject(cancel.signal.reason)
    if(cache.has(i)){
      const data=cache.get(i)
      cache.delete(i);cache.set(i,data)
      return Promise.resolve(data)
    }
    if(requests.has(i))return requests.get(i)
    const task=Promise.withResolvers()
    requests.set(i,task.promise)
    if(priority)queue.unshift({i,...task})
    else queue.push({i,...task})
    pump()
    return task.promise
  }
  function prefetch(i,count){
    for(let j=i;j<parts.length && j<i+count && requests.size<parallel;j++)
      if(!cache.has(j)&&!requests.has(j))part(j,false).catch(()=>{})
  }
  let previousEnd=-1,sequential=0
  return {
    capacity:size,
    async read(offset,target){
      if(!Number.isSafeInteger(offset)||offset<0||offset+target.length>size)throw RangeError('Disk read out of bounds')
      globalThis.__kilnBlockRead?.(offset,target.length)
      let copied=0
      while(copied<target.length){
        const at=offset+copied,i=Math.floor(at/partSize),start=at%partSize
        const miss=!cache.has(i)
        const data=part(i)
        if(miss && i===0)prefetch(1,parallel-1)
        const n=Math.min(rawSize(i)-start,target.length-copied)
        sequential=at===previousEnd?sequential+n:n
        previousEnd=at+n
        // Random metadata reads should not pull in unrelated packages.
        if(sequential>=65536 && start+n>partSize/2 && start<=partSize/2)
          prefetch(i+1,2)
        target.set((await data).subarray(start,start+n),copied)
        copied+=n
      }
      return copied
    },
    async whole(){
      const output=new Uint8Array(size)
      let next=0
      await Promise.all(Array.from({length:parallel},async()=>{
        while(next<parts.length){
          const i=next++
          output.set(await part(i,false),i*partSize)
        }
      }))
      return output
    },
    close(){
      cancel.abort()
      cache.clear()
      for(const request of queue.splice(0))request.reject(cancel.signal.reason)
    }
  }
}

export async function fetchParts(name){
  const store=await chunkStore(new URL('./guest/'+name+'.json',document.baseURI))
  try{return await store.whole()}finally{store.close()}
}

export function sourceLinks(){
  for(const link of document.querySelectorAll('a[download][href$=".tar.gz"]')){
    link.onclick=async e=>{
      e.preventDefault()
      if(link.dataset.busy)return
      link.dataset.busy='true'
      const text=link.textContent
      link.textContent='Downloading…'
      try {
        const name=new URL(link.href).pathname.split('/').pop()
        const a=document.createElement('a')
        a.href=URL.createObjectURL(new Blob([await fetchParts(name)],{type:'application/gzip'}))
        a.download=name
        a.click()
        setTimeout(()=>URL.revokeObjectURL(a.href),60000)
      }catch(error){alert(error.message)}
      finally{delete link.dataset.busy;link.textContent=text}
    }
  }
}
