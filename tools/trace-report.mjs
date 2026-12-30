// Convert one diagnostic capture to a trace-event timeline and a summary.
// Epoch-based ms are shared by the page, workers and Wasm clock import.
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

const inc=(map,key,n=1)=>{map[key]=(map[key]||0)+n}
const top=(map,n=12)=>Object.fromEntries(Object.entries(map).sort((a,b)=>b[1]-a[1]).slice(0,n))
const callNames={22:'epoll_pwait',25:'fcntl',29:'ioctl',56:'openat',57:'close',63:'read',64:'write',
  67:'pread64',72:'pselect6',73:'ppoll',98:'futex',101:'nanosleep',113:'clock_gettime',
  124:'sched_yield',178:'gettid',211:'sendmsg',212:'recvmsg',220:'clone',221:'execve',
  253:'guest pages',254:'Sv48',422:'futex_time64'}
const micros=n=>Math.round(n*1000)
export function analyze(events,cpu){
  const start=events.find(e=>e.name==='navigation').ts
  const end=events.find(e=>e.name==='timing-end')?.ts??events.at(-1).ts
  const traceEvents=[],intervals=[],running=new Map(),runnable=new Map(),workers=new Map()
  const labels=new Map(),calls={},phases=[],pauses=[],lost={overwritten:0,unpublished:0,discontinuities:0,clockCorrections:0,clockCorrectionMs:0,maxClockCorrectionMs:0}
  const meta=(pid,tid,name)=>traceEvents.push({ph:'M',pid,tid,ts:0,name:tid?'thread_name':'process_name',args:{name}})
  for(const [i,name] of ['Browser','Linux CPUs','Guest scheduling delay','Slow syscalls','Worker lifecycle','JIT buckets','Stack samples'].entries())meta(i+1,0,name)
  for(const [i,n] of ['Actions','Disk chunks','GPU stream','Presentation','Browser long tasks','Runtime'].entries())meta(1,i+1,n)
  const add=(pid,tid,name,at,duration,args={},cat='kiln')=>{
    const ts=micros(at-start)
    traceEvents.push({name,pid,tid,ts,args,cat,...(duration>0?{ph:'X',dur:micros(duration)}:{ph:'i',s:'t'})})
  }
  let switches=0,wakes=0,slow=0
  for(const e of events){
    if(e.name==='kernel'){
      if(e.lost>lost.overwritten){running.clear();runnable.clear()}
      lost.overwritten=e.lost
      for(const [core,tid,tgid,name] of e.labels)labels.set(core+':'+tid,name)
      for(const [stamp,kind,tid,tgid,core,arg,value] of e.records){
        // Distinct worker clocks can differ by fractions of a millisecond.
        // Keep the kernel's sequence order within each CPU.
        let at=stamp
        if(kind===1 && running.get(core)?.at>at){
          lost.clockCorrections++
          lost.clockCorrectionMs+=running.get(core).at-at
          lost.maxClockCorrectionMs=Math.max(lost.maxClockCorrectionMs,running.get(core).at-at)
          at=running.get(core).at
        }
        const name=labels.get(core+':'+tid)||'guest'
        const task=name+' ['+tid+']'
        const tag={tid,tgid,core}
        if(kind===2){
          wakes++
          runnable.set(tid,at)
        }else if(kind===1){
          switches++
          const before=running.get(core)
          if(before&&before.tid===tid&&at>=before.at){
            const duration=at-before.at
            add(2,core+1,task,before.at,duration,{...tag,state:value},'scheduled')
            intervals.push({start:before.at,end:at,name,tid,tgid})
            if(duration>100)pauses.push({at:before.at-start,task,duration})
          }else if(before)lost.discontinuities++
          if(tid&&value===0)runnable.set(tid,at)
          const since=runnable.get(arg)
          if(arg&&since!==undefined&&since<=at){
            add(3,arg,'Runnable to scheduled',since,at-since,{tid:arg,core},'queue')
            runnable.delete(arg)
          }
          running.set(core,{tid:arg,at})
        }else if(kind===3){
          slow++
          add(4,tid||1,task+' '+(callNames[arg]||'syscall '+arg),at-value,value,{...tag,nr:arg},'syscall')
        }
      }
      continue
    }
    if(e.name==='vm-operations'){
      traceEvents.push({ph:'C',cat:'memory',pid:2,tid:1,ts:micros(e.ts-start),name:'Sv48 calls / bucket',
        args:Object.fromEntries(Object.entries(e.ops).map(([key,v])=>[key,v[0]]))})
      continue
    }
    if(e.name==='syscalls'){
      lost.unpublished=e.unpublished
      for(const [nr,n] of Object.entries(e.calls))inc(calls,nr+': '+(callNames[nr]||'other'),n)
      continue
    }
    const {ts,name,durationMs=0,worker,...args}=e
    if(worker){
      if(!workers.has(worker)){
        workers.set(worker,workers.size+1)
        for(const pid of [5,6])meta(pid,workers.size,e.task+' '+workers.size)
      }
      add(name==='jit'?6:5,workers.get(worker),name,ts-durationMs,durationMs,args)
    }else{
      const track=name==='disk-chunk'?2:name==='gl-stream'||name==='gpu-readback'?3:
        name==='mutter-frame'||name.startsWith('graphics-')?4:name.startsWith('main-')?5:
        name.startsWith('boot-')||name==='guest-ready'?6:1
      add(1,track,name,ts-durationMs,durationMs,args)
    }
  }
  const unfinished=[]
  for(const [core,last] of running){
    if(last.at>=end)continue
    const task=labels.get(core+':'+last.tid)||'unidentified'
    unfinished.push({core,tid:last.tid,task,ms:end-last.at})
    // Preserve unclosed intervals as a dedicated track annotation. Do
    // not silently add them to measured, paired scheduling intervals.
    add(2,core+1,task+' ['+last.tid+'] (no switch-out)',last.at,end-last.at,
      {tid:last.tid,unclosed:true},'incomplete')
  }
  for(const bin of cpu?.bins||[]){
    for(const type of ['page','worker']){
      traceEvents.push({ph:'C',cat:'samples',pid:7,tid:1,name:type,ts:micros(bin.ts-start),args:bin[type]})
    }
  }
  const phase=(name,from,to)=>{
    const scheduled={},jit={},gl={},vm={},eventTimes=[]
    let slices=0,readbackMs=0,longTaskMs=0,diskBytes=0
    for(const r of intervals){
      const ms=Math.min(r.end,to)-Math.max(from,r.start)
      if(ms<=0)continue
      inc(scheduled,r.tid?r.name:'idle',ms);slices++
    }
    for(const e of events){
      if(e.ts<from||e.ts>to)continue
      if(e.name==='jit'){
        for(const k of ['compileMs','moduleMs','packMs','instanceMs','compactMs','bindMs','tableBinds','cacheMisses','cacheHits','evictedBlocks'])inc(jit,k,e[k]||0)
      }
      if(e.name==='vm-operations')for(const [key,v] of Object.entries(e.ops)){
        const op=['init','map','load','store','unmap','protect','mapShared','unmapShared','commit','mapPrivate'][key]||key
        const row=vm[op]??={calls:0,wallMs:0,subpage:0,errors:0}
        row.calls+=v[0];row.wallMs+=v[1]/1000;row.subpage+=v[2];row.errors+=v[3]
      }
      if(e.name==='gl-stream'){
        const x=gl[e.client]??={}
        for(const k of ['commands','upload','download','executeMs','sendMs'])inc(x,k,e[k])
      }
      if(e.name==='gpu-readback')readbackMs+=e.durationMs
      if(e.name==='main-long-task')longTaskMs+=e.durationMs
      if(e.name==='disk-chunk')diskBytes+=e.bytes
      if(/^(guest-ready|graphics-(GTK-|context)|files-|input-|mutter-frame|panel-visible|open-visible|close-visible)/.test(e.name))
        eventTimes.push([e.name,Math.round(e.ts-from)])
    }
    phases.push({name,startMs:from-start,ms:to-from,scheduledMs:top(scheduled),accountedMs:Object.values(scheduled).reduce((a,b)=>a+b,0),slices,jit,gl,vm,readbackMs,longTaskMs,diskBytes,eventTimes})
  }
  const panel=events.find(e=>e.name==='panel-visible')
  phase(panel?'Boot':'Boot incomplete',start,panel?.ts||end)
  for(const e of events.filter(e=>/^(open|close)-request$/.test(e.name))){
    const op=e.name.split('-')[0]
    const finish=events.find(x=>x.name===op+'-visible'&&x.cycle===e.cycle)
    phase(op+' '+(e.cycle+1)+(finish?'':' incomplete'),e.ts,finish?.ts||end)
  }
  // Attribute samples only to seconds fully contained in the phase. V8
  // cannot identify sleep reliably; use Linux events for CPU accounting.
  for(const p of phases){
    const leaf=Object.create(null)
    const from=start+p.startMs,to=from+p.ms
    for(const stack of cpu?.stacks||[]){
      if(stack.type!=='worker'||stack.state!=='active')continue
      const count=Object.entries(stack.seconds||{}).reduce((n,[sec,v])=>
        sec*1000>=from&&sec*1000+1000<=to?n+v:n,0)
      if(count)inc(leaf,stack.frames.at(-1),count)
    }
    p.workerLeaves=top(leaf,8)
  }
  const markers=events.filter(e=>['scheduler-stall','kernel-panic','watchdog','systemd-graphical','benchmark-failed'].includes(e.name))
    .map(e=>({event:e.name,atMs:e.ts-start}))
  const bins=new Map()
  for(const e of events)if(e.name==='jit'){
    const bucket=Math.floor((e.ts-start)/20000)*20
    const bin=bins.get(bucket)||{second:bucket,groups:0,ms:0}
    bin.groups+=e.cacheMisses
    bin.ms+=e.compileMs
    if(e.moduleMs!==undefined){
      inc(bin,'moduleMs',e.moduleMs)
      inc(bin,'instanceMs',e.instanceMs)
      inc(bin,'packMs',e.packMs)
      bin.maxModuleMs=Math.max(bin.maxModuleMs||0,e.maxModuleMs)
      bin.maxInstanceMs=Math.max(bin.maxInstanceMs||0,e.maxInstanceMs)
    }
    bins.set(bucket,bin)
  }
  const jitWindows=[...bins.values()].sort((a,b)=>a.second-b.second)
  const summary={markers,unfinished,jitWindows,elapsedMs:end-start,finished:events.some(e=>e.name==='timing-end'),workers:workers.size,
    switches,wakes,slowSyscalls:slow,callCounts:top(calls,30),lost,
    longestScheduled:pauses.sort((a,b)=>b.duration-a.duration).slice(0,12),phases,
    samples:cpu&&{counts:cpu.counts,failures:cpu.failures,lostWindows:cpu.lostWindows,
      topActive:cpu.stacks.filter(s=>s.state==='active').slice(0,12)},
    caveats:'Scheduled time includes browser suspension and host contention. Slow Wasm syscall wall time includes sleep. JIT and GL aggregates use bucket end times and can overlap. V8 stack counts are samples, not CPU time. Events can be lost when workers terminate.'}
  return {summary,traceEvents}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const dir=process.argv[2]
  const rows=(await readFile(join(dir,'events.ndjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line))
  const cpu=await readFile(join(dir,'cpu-profile.json'),'utf8').then(JSON.parse).catch(e=>{if(e.code!=='ENOENT')throw e})
  const {traceEvents,summary}=analyze(rows,cpu)
  await writeFile(join(dir,'timeline.json'),JSON.stringify({traceEvents,displayTimeUnit:'ms'}))
  await writeFile(join(dir,'summary.json'),JSON.stringify(summary,(_,v)=>typeof v==='number'?Math.round(v*100)/100:v,2)+'\n')
  console.table(summary.phases.map(p=>({phase:p.name,ms:Math.round(p.ms),scheduled:Math.round(p.accountedMs),compile:Math.round(p.jit.compileMs||0),readback:Math.round(p.readbackMs)})))
  console.log({workers:summary.workers,switches:summary.switches,lost:summary.lost})
}
