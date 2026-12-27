const encoder=new TextEncoder()
const words=(...values)=>new Uint8Array(new Uint32Array(values).buffer)
const number=(bytes,index=0)=>new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getInt32(4*index,true)
function size(cols,rows){
  for(const n of [cols,rows])if(!Number.isInteger(n)||n<1||n>65535)throw RangeError('Invalid terminal size')
  return words(cols,rows)
}
function output(){
  let writer,discard=false,resume
  const readable=new ReadableStream({
    start(c){writer=c},
    pull(){resume?.();resume=null},
    cancel(){discard=true;resume?.();resume=null}
  },new ByteLengthQueuingStrategy({highWaterMark:262144}))
  return {readable,async write(b){
    if(discard)return
    writer.enqueue(b)
    if(writer.desiredSize<=0)await new Promise(resolve=>{resume=resolve})
  },close(){if(!discard)writer.close()}}
}

export function processAPI(device){
  async function spawn(file='/bin/sh',args=[],options={}){
    const {cwd='/root',env={},cols=80,rows=24,pty=true,timeout=30000,user=0}=options
    if(![0,'0','root'].includes(user))throw Error('Guest session requires root')
    if(!file||!cwd.startsWith('/')||!Array.isArray(args))throw Error('Invalid process options')
    size(cols,rows)
    const vars=Object.entries(env).map(([k,v])=>{
      if(!/^[A-Za-z_][0-9A-Za-z_]*$/.test(k)||typeof v!=='string')throw Error('Invalid environment')
      return k+'='+v
    })
    const strings=[cwd,...vars,file,...args]
    if(strings.some(x=>typeof x!=='string'||x.includes('\0')))throw TypeError('Invalid process argument')
    const bytes=encoder.encode(strings.join('\0')+'\0')
    if(bytes.length>65520)throw Error('Program arguments exceed 64 KiB')
    const body=new Uint8Array(16+bytes.length)
    body.set(words(pty?1:0,cols,rows,vars.length))
    body.set(bytes,16)
    let stream
    for(let i=0;i<6;i++){
      try {stream=await device.connect(4279,{timeoutMs:timeout});break}
      catch(e){if(i===5)throw e;await new Promise(r=>setTimeout(r,50))}
    }
    const send=(type,bytes=new Uint8Array())=>{
      const packet=new Uint8Array(bytes.length+8)
      packet.set(words(type,bytes.length));packet.set(bytes,8)
      return stream.write(packet)
    }
    const startup=Promise.withResolvers(),done=Promise.withResolvers()
    const stdout=output(),stderr=output()
    const timer=setTimeout(()=>{stream.close();startup.reject(Error('Guest launch timed out'))},timeout)
    let ended=false
    const receive=async()=>{
      try{
        while(true){
          const header=await stream.readExactly(8)
          if(header.length!==8)throw Error('Guest session closed')
          const type=number(header),length=number(header,1)
          if(length<0||length>65536)throw Error('Invalid guest packet')
          const data=await stream.readExactly(length)
          if(data.length!==length)throw Error('Short guest packet')
          if(type===6)startup.resolve(number(data))
          else if(type===7)await stdout.write(data)
          else if(type===8)await stderr.write(data)
          else if(type===9){
            const sig=number(data,1)
            done.resolve(sig?{type:'signal',signal:sig}:{type:'exit',code:number(data)})
            return
          }else if(type===10){
            const stage=['','session','chdir','exec'][number(data)]
            const errno=number(data,1)
            throw Object.assign(Error('Guest launch failed at '+stage+' (errno '+errno+')'),
              {code:'EREMOTE',stage,guestCode:({2:'ENOENT',13:'EACCES',20:'ENOTDIR'})[errno]})
          }else throw Error('Unknown guest session frame')
        }
      }catch(error){
        startup.reject(error)
        done.resolve({type:'error',message:error.message})
      }finally{
        ended=true;clearTimeout(timer);stdout.close();stderr.close();stream.close()
      }
    }
    void receive()
    try{await send(1,body)}catch(error){startup.reject(error)}
    const pid=await startup.promise
    clearTimeout(timer)
    async function write(bytes){
      if(ended)throw Error('Guest process has ended')
      if(typeof bytes==='string')bytes=encoder.encode(bytes)
      if(!(bytes instanceof Uint8Array))throw TypeError('Expected text or bytes')
      for(let i=0;i<bytes.length;i+=16384)await send(2,bytes.subarray(i,i+16384))
    }
    function kill(signal=15){
      const n=typeof signal==='number'?signal:({SIGHUP:1,SIGINT:2,SIGKILL:9,SIGTERM:15})[signal]
      if(!Number.isInteger(n)||n<1||n>64)throw RangeError('Invalid signal')
      if(!ended)return send(4,words(n))
    }
    const common={pid,ended:done.promise,kill,close:()=>kill(1)}
    if(pty)return {...common,output:stdout.readable,write,resize:(c,r)=>send(5,size(c,r))}
    return {...common,stdout:stdout.readable,stderr:stderr.readable,stdin:new WritableStream({
      write,close:()=>ended?undefined:send(3).catch(()=>done.promise),abort:()=>kill(1)
    })}
  }
  async function exec(file,args=[],options={}){
    const {input='',encoding='utf8',maxBuffer=48*1024*1024,signal}=options
    signal?.throwIfAborted()
    if(!Number.isSafeInteger(maxBuffer)||maxBuffer<1)throw RangeError('Invalid maxBuffer')
    if(typeof input!=='string'&&!(input instanceof Uint8Array))throw TypeError('Expected byte input or text')
    const proc=await spawn(file,args,{...options,pty:false})
    const stop=()=>{void proc.kill(9)?.catch(()=>{})}
    signal?.addEventListener('abort',stop,{once:true})
    const collect=async stream=>{
      const chunks=[]
      let n=0
      for await(const part of stream){
        n+=part.byteLength
        if(n>maxBuffer)throw Error('Guest output exceeds capture limit')
        chunks.push(part)
      }
      if(typeof Buffer!=='undefined'){
        const out=Buffer.concat(chunks,n)
        return encoding==='buffer'?out:out.toString(encoding)
      }
      const bytes=new Uint8Array(n)
      let offset=0
      for(const part of chunks){bytes.set(part,offset);offset+=part.length}
      return encoding==='buffer'?bytes:new TextDecoder(encoding).decode(bytes)
    }
    const supply=async()=>{
      const writer=proc.stdin.getWriter()
      try{if(input.length)await writer.write(input);await writer.close()}
      catch(error){if((await proc.ended).type==='error')throw error}
    }
    try{
      signal?.throwIfAborted()
      const [stdout,stderr,status]=await Promise.all([collect(proc.stdout),collect(proc.stderr),proc.ended,supply()])
      signal?.throwIfAborted()
      if(status.type==='error')throw Error(status.message)
      return {stdout,stderr,exitCode:status.code??null,signal:status.signal??null}
    }catch(err){stop();throw err}
    finally{signal?.removeEventListener('abort',stop)}
  }
  return {spawn,exec}
}
