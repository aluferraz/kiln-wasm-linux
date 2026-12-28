import {chunkStore} from './chunks.js'

// The manifest is shipped with Kiln. The untrusted ISO provides data only.
// Every requested extent is SHA-256 checked by chunkStore before Linux sees it.
export async function ubuntuLayers(file,onProgress){
  if(file!==true && !(file instanceof Blob))throw Error('Select the Ubuntu Desktop 26.10 ARM64 ISO')
  const url=new URL('./ubuntu-26.10.json',document.baseURI)
  const res=await fetch(url)
  if(!res.ok)throw Error('Missing Ubuntu installation media index')
  const {total,image,layers}=await res.json()
  if(file!==true&&file.size!==total)throw Error('Expected '+image+' ('+total+' bytes)')
  const stores=[]
  const base=new URL('./ubuntu/',url)
  let received=0,loaded=0
  const count=layers.reduce((n,layer)=>n+layer.parts.length,0)
  try{
    for(const layer of layers){
      const offsets=file===true?null:new Map(layer.parts.map((p,i)=>[p.hash,layer.offset+i*layer.partSize]))
      let previous=0
      const store=await chunkStore(base,{onProgress(progress){
        received+=progress.received-previous
        previous=progress.received
        onProgress?.({received,loaded:++loaded,total:count})
      },cacheMiB:96,async fetcher(src,options){
        if(src===base)return Response.json(layer)
        if(file===true)return fetch(src,options)
        const hash=src.pathname.split('/').pop().slice(0,-4)
        const pos=offsets.get(hash)
        if(pos===undefined)throw Error('Unindexed ISO region')
        return new Response(file.slice(pos,Math.min(layer.offset+layer.size,pos+layer.partSize)))
      }})
      stores.push(store)
      await store.read(0,new Uint8Array(4096))
    }
    return stores
  }catch(e){
    for(const store of stores)store.close()
    throw e
  }
}
