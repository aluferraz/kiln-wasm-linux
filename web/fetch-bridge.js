// Only the private guest link carries HTTP. The page makes a fresh,
// HTTPS request without ambient credentials to the actual destination, subject to CORS.
const reserved=/(?:^|\.)(?:localhost|internal|local|lan|home|onion|invalid|test|arpa|localdomain|ts\.net)$/
const ipv4=/^\d+(?:\.\d+){3}$/
const methods=new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'])
const maxUpload=8<<20

export function allowedTarget(url){
  const host=url.hostname.replace(/\.$/,'')
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
    !reserved.test(host)&&!ipv4.test(host)&&host.includes('.')&&
    host.length<=253&&host.split('.').every(part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
}
async function bounded(stream,limit){
  if(!stream)return new Uint8Array()
  const reader=stream.getReader(),chunks=[]
  let total=0
  try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      total+=value.length
      if(total>limit)throw new RangeError('Browser transfer limit exceeded')
      chunks.push(value)
    }
  }catch(e){
    await reader.cancel().catch(()=>{})
    throw e
  }finally{reader.releaseLock()}
  const data=new Uint8Array(total)
  let offset=0
  for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.length}
  return data
}

function answer(status,message){
  return new Response(message+'\n',{status,headers:{'Content-Type':'text/plain'}})
}

export function browserFetch(fetcher=fetch){
  let active=0
  return async request=>{
    const url=new URL(request.url)
    if(!allowedTarget(url))return answer(403,'Fetch mode requires a public HTTPS hostname on port 443')
    if(!methods.has(request.method))return answer(405,'Unsupported Fetch method')
    if(active>=8)return answer(429,'Too many guest requests')
    active++
    let released=false,transferred=false
    const release=()=>{if(!released){released=true;active--}}
    try{
      const headers=new Headers()
      for(const [name,value] of request.headers){
        // Never use browser cookies, referrer, client hints or connection
        // headers. In particular APT's cache validators cause preflights.
        if(['accept','accept-language','content-type','authorization','range'].includes(name)||
           (name.startsWith('x-')&&!name.startsWith('x-forwarded-')))
          headers.set(name,value)
      }
      const body=request.body?await bounded(request.body,maxUpload):undefined
      const signal=AbortSignal.any([request.signal,AbortSignal.timeout(90000)])
      const response=await fetcher(url.href,{
        method:request.method,headers,body,signal,mode:'cors',credentials:'omit',
        cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'
      })
      const empty=request.method==='HEAD'||[204,205,304].includes(response.status)
      let data=null
      if(!empty && response.body){
        const reader=response.body.getReader()
        data=new ReadableStream({
          async pull(controller){
            try{
              const {done,value}=await reader.read()
              if(done){release();controller.close()}
              else controller.enqueue(value)
            }catch(e){release();controller.error(e)}
          },
          async cancel(reason){
            release()
            await reader.cancel(reason)
          }
        })
        signal.addEventListener('abort',release,{once:true})
      }
      const out=new Headers(response.headers)
      for(const key of ['content-length','content-encoding','set-cookie','set-cookie2','transfer-encoding'])out.delete(key)
      const reply=new Response(data,{headers:out,status:response.status,
        statusText:response.statusText||(response.ok?'OK':'HTTP error')})
      transferred=!!data
      return reply
    }catch(error){
      if(request.signal.aborted)throw error
      if(error instanceof RangeError)return answer(413,error.message)
      if(error.name==='TimeoutError')return answer(504,'Fetch timeout')
      return answer(502,'Browser Fetch failed. Check CORS, TLS, redirects and connectivity.')
    }finally{if(!transferred)release()}
  }
}
