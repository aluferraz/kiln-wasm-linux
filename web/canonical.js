import {chunkStore} from './chunks.js'

// The manifest is shipped with Kiln. The untrusted ISO provides data only.
// Every requested extent is SHA-256 checked by chunkStore before Linux sees it.
export async function ubuntuLayers(file,onProgress){
  if(!(file instanceof Blob))throw Error('Select the Ubuntu Desktop 26.10 ARM64 ISO')
  const url=new URL('./ubuntu-26.10.json',document.baseURI)
  const res=await fetch(url)
  if(!res.ok)throw Error('Missing Ubuntu installation media index')
  const {total,image,layers}=await res.json()
  if(file.size!==total)throw Error('Expected '+image+' ('+total+' bytes)')
  const stores=[]
  try{
    for(const layer of layers){
      const offsets=new Map(layer.parts.map((p,i)=>[p.hash,layer.offset+i*layer.partSize]))
      const store=await chunkStore(url,{onProgress,cacheMiB:48,async fetcher(src){
        if(src===url)return Response.json(layer)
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
