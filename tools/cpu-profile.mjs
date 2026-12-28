// Optional V8 stack sampling for an isolated Playwright browser. Sleeping
// Wasm workers also get sampled. Counts are observations, not CPU time.
import {mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'

const intervalUs=20000,checkpointMs=10000
const totals=()=>({active:0,wait:0,unknown:0})
function frame(name){
  if(!name)return '(anonymous)'
  if(/^wasm-function\[\d+\]$/.test(name))return '(compiled Wasm)'
  if(/^\((idle|program|garbage collector|root)\)$/.test(name))return name
  // Never serialize callFrame.url, sources, target titles or arguments.
  return /^[A-Za-z_$][\w.$-]{0,95}$/.test(name)?name:'(other)'
}
function classify(leaf){
  if(leaf==='(idle)'||/^(?:__switch_to|__schedule|schedule(?:_.*)?|arch_cpu_idle|futex_wait(?:_.*)?|Atomics\.wait|wait)$/.test(leaf))return 'wait'
  // V8 frequently reports the last native caller in a parked Wasm
  // isolate. A kernel thread entry point alone says nothing about CPU.
  if(/^(?:do_wait|wait_woken|vsock_accept|__futex_wait|do_sys_poll|schedule_timeout|do_select)$/.test(leaf))return 'wait'
  if(/^(?:rescuer_thread|worker_thread|kthread_worker_fn|smpboot_thread_fn|kthreadd|khvcd|kswapd|oom_reaper|kthread|task_entry_inner)$/.test(leaf))return 'unknown'
  if(['(program)','(root)','(other)','(unknown)'].includes(leaf))return 'unknown'
  return 'active'
}

function collect(profile,target,endedAt,stacks,bins){
  const nodes=new Map(),parents=new Map(),paths=new Map()
  for(const {id,callFrame,children} of profile.nodes){
    nodes.set(id,frame(callFrame.functionName))
    for(const child of children||[])parents.set(child,id)
  }
  let time=profile.startTime
  for(let i=0;i<profile.samples.length;i++){
    time+=profile.timeDeltas[i]
    const id=profile.samples[i]
    let path=paths.get(id)
    if(!path){
      const frames=[]
      for(let n=id;n!==undefined&&frames.length<64;n=parents.get(n)){
        const label=nodes.get(n)||'(unknown)'
        if(label!=='(root)')frames.push(label)
      }
      const state=classify(frames[0]||'(unknown)')
      const key=target.type+'|'+frames.reverse().join('|')
      path=stacks.get(key)
      if(!path){
        path={type:target.type,state,frames,samples:0,seconds:{}}
        stacks.set(key,path)
      }
      paths.set(id,path)
    }
    path.samples++
    target.counts[path.state]++
    const second=Math.floor((endedAt-(profile.endTime-time)/1000)/1000)
    path.seconds[second]=(path.seconds[second]||0)+1
    let bin=bins.get(second)
    if(!bin){
      bin={ts:second*1000,page:totals(),worker:totals()}
      bins.set(second,bin)
    }
    bin[target.type][path.state]++
  }
}

// CDP non-flat child sessions allow worker Profiler commands through the
// browser session without injecting scripts or stopping workers on creation.
export async function profileCPU(browser,outputDir){
  await mkdir(outputDir,{recursive:true})
  const cdp=await browser.newBrowserCDPSession()
  const pending=new Map(),live=new Map(),targets=[],stacks=new Map(),bins=new Map()
  const startedAt=Date.now()
  let next=0,failures=0,lostWindows=0,stopped=false
  cdp.on('Target.receivedMessageFromTarget',({message,sessionId})=>{
    const {id,result,error}=JSON.parse(message)
    const request=pending.get(id)
    if(request?.sessionId===sessionId)request.done(error?null:result)
  })
  cdp.on('Target.detachedFromTarget',({sessionId})=>{
    for(const p of pending.values())if(p.sessionId===sessionId)p.done(null)
  })
  function command(sessionId,method,params={}){
    const id=++next
    return new Promise(resolve=>{
      const done=value=>{
        clearTimeout(timer)
        pending.delete(id)
        resolve(value)
      }
      const timer=setTimeout(()=>done(null),3000)
      pending.set(id,{sessionId,done})
      const message=JSON.stringify({id,method:'Profiler.'+method,params})
      cdp.send('Target.sendMessageToTarget',{sessionId,message}).catch(()=>done(null))
    })
  }
  async function begin(targetId,type){
    const target={type,counts:totals(),windows:0}
    targets.push(target)
    const entry={target}
    live.set(targetId,entry)
    try{
      const {sessionId}=await cdp.send('Target.attachToTarget',{targetId,flatten:false})
      entry.sessionId=sessionId
      if(await command(sessionId,'enable')&&
         await command(sessionId,'setSamplingInterval',{interval:intervalUs})&&
         await command(sessionId,'start')){
        entry.start=Date.now()
        return
      }
    }catch{} // a short-lived worker can exit while attaching
    failures++
  }
  async function checkpoint(entry,final){
    const {sessionId,target}=entry
    if(!entry.start)return
    const endedAt=Date.now()
    const result=await command(sessionId,'stop')
    entry.start=0
    if(result?.profile?.samples){
      collect(result.profile,target,endedAt,stacks,bins)
      target.windows++
    }else lostWindows++
    if(!final&&!stopped){
      if(await command(sessionId,'start'))entry.start=Date.now()
      else failures++
    }
  }
  async function scan(){
    const {targetInfos}=await cdp.send('Target.getTargets')
    const found=new Set(),work=[]
    for(const {targetId,type} of targetInfos){
      if(type!=='worker'&&type!=='page')continue
      found.add(targetId)
      const entry=live.get(targetId)
      if(!entry)work.push(begin(targetId,type))
      else if(entry.start&&Date.now()-entry.start>=checkpointMs)work.push(checkpoint(entry,false))
    }
    for(const [id,entry] of live)if(!found.has(id)){
      if(entry.start)lostWindows++
      live.delete(id)
    }
    await Promise.all(work)
  }
  // Poll instead of pausing each newly created worker. Very short-lived
  // targets can disappear between scans or before their next checkpoint.
  let timer,current
  function poll(){
    current=scan().catch(()=>{failures++}).finally(()=>{
      if(!stopped)timer=setTimeout(poll,500)
    })
  }
  poll()
  await current
  return async function stop(){
    stopped=true
    clearTimeout(timer)
    await current
    await Promise.all([...live.values()].map(entry=>checkpoint(entry,true)))
    await cdp.detach().catch(()=>{})
    const counts=totals()
    for(const target of targets)for(const key in counts)counts[key]+=target.counts[key]
    const result={
      startedAt,endedAt:Date.now(),intervalUs,checkpointMs,counts,failures,lostWindows,
      note:'Root-to-leaf stacks capped at 64 frames. Wait is inferred from idle or known blocking leaves. Counts are V8 samples, including parked workers. Approximate Unix ms bins. Targets shorter than polling or collection windows may be missed.',
      targets,bins:[...bins.values()].sort((a,b)=>a.ts-b.ts),
      stacks:[...stacks.values()].sort((a,b)=>b.samples-a.samples)
    }
    await writeFile(join(outputDir,'cpu-profile.json'),JSON.stringify(result)+'\n')
    return result
  }
}
