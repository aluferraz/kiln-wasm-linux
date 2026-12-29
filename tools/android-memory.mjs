// Observe an existing Kiln tab in a dedicated AVD. Keep only aggregate
// numbers from /proc, never process maps, paths, addresses or command lines.
// ANDROID_SERIAL=emulator-5574 KILN_URL='https://host/?distro=ubuntu-iso&gdm=1' \
//   KILN_EVIDENCE=build/avd node tools/android-memory.mjs
// Replay the older profile collector's memory + maps-<seconds> files:
//   node tools/android-memory.mjs --import build/lean/avd-before
import {execFileSync,spawn} from 'node:child_process'
import {appendFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {constants} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath,pathToFileURL} from 'node:url'

export function mappings(text){
  let maps=0,mapped=0n,previous,largest=0n,v8Executable=0n
  let v8ExecMaps=0,v8GuardMaps=0
  for(const line of text.split('\n')){
    if(!line.trim())continue
    const match=/^([0-9a-f]+)-([0-9a-f]+) ([r-][w-][x-][ps])\s/i.exec(line)
    if(!match)throw Error('Unreadable /proc maps row')
    const start=BigInt('0x'+match[1]),end=BigInt('0x'+match[2])
    if(end<=start || (previous!==undefined && start<previous))throw Error('Inconsistent /proc maps sample')
    // Count interior gaps only. Process address width and guard policy
    // cannot be inferred safely from the highest observed address.
    if(previous!==undefined && start-previous>largest)largest=start-previous
    previous=end
    maps++
    mapped+=end-start
    if(/\s\[anon:v8\]\s*$/.test(line)){
      if(match[3][2]==='x'){
        v8ExecMaps++
        v8Executable+=end-start
      }else if(match[3].startsWith('---'))v8GuardMaps++
    }
  }
  if(!maps)throw Error('Empty /proc maps sample')
  return {maps,mappedKiB:Number(mapped)/1024,largestInternalGapKiB:Number(largest)/1024,
    v8ExecMaps,v8GuardMaps,v8ExecKiB:Number(v8Executable)/1024}
}

export function status(text){
  const values=Object.fromEntries([...text.matchAll(/\b(VmSize|VmRSS|Threads|RssAnon|VmSwap|MemAvailable):\s*(\d+)/g)]
    .map(([,key,n])=>[key,Number(n)]))
  if(!values.Threads || values.VmRSS===undefined || !values.VmSize)throw Error('Incomplete /proc status')
  return {threads:values.Threads,vmKiB:values.VmSize,rssKiB:values.VmRSS,anonKiB:values.RssAnon,
    swapKiB:values.VmSwap,availableKiB:values.MemAvailable,
    rssPlusSwapKiB:values.VmSwap===undefined?undefined:values.VmRSS+values.VmSwap}
}

export function largestRenderer(rows){
  // ps includes spare sandbox processes. Use only the largest, never sum
  // shared memory or assume a PID remains the renderer across a crash.
  let largest
  for(const row of rows??[]){
    if(!Array.isArray(row))continue
    const [pid,rssKiB]=row
    if(!Number.isSafeInteger(pid)||pid<=0||!Number.isSafeInteger(rssKiB)||rssKiB<0)continue
    if(!largest||rssKiB>largest.rssKiB)largest={pid,rssKiB}
  }
  return largest
}

export function sampleAVD(serial,renderer,exec=execFileSync){
  if(!/^emulator-\d+$/.test(serial)||!Number.isSafeInteger(renderer.pid)||renderer.pid<=0)
    throw Error('Invalid emulator or renderer')
  const root='/proc/'+renderer.pid
  const cat=(...files)=>exec('adb',['-s',serial,'exec-out','cat',...files],
    {timeout:10000,maxBuffer:32<<20,encoding:'utf8',stdio:['ignore','pipe','ignore']})
  const result={...renderer}
  // An unprivileged AVD may allow ps but not status or maps. Do not
  // change privileges. Keep ps RSS and report gaps in sample coverage.
  try{Object.assign(result,status(cat(root+'/status','/proc/meminfo')))}catch{result.missingStatus=true}
  try{Object.assign(result,mappings(cat(root+'/maps')))}catch{result.missingMaps=true}
  return result
}

function report(dir,source){
  mkdirSync(dir,{recursive:true})
  const raw=join(dir,'android-memory.ndjson')
  const summary=join(dir,'android-memory.json')
  const result={source,timeOrigin:source==='live'?'page navigation':'first memory row',
    samples:0,missingStatus:0,missingMaps:0,peak:{},min:{},stages:{}}
  writeFileSync(raw,'')
  const save=()=>writeFileSync(summary,JSON.stringify(result,null,2)+'\n')
  save()
  return {
    sample(row){
      appendFileSync(raw,JSON.stringify(row)+'\n')
      result.samples++
      if(row.missingStatus)result.missingStatus++
      if(row.missingMaps)result.missingMaps++
      for(const [key,value] of Object.entries(row)){
        if(key==='atMs'||key==='pid'||typeof value!=='number')continue
        const down=key==='largestInternalGapKiB'||key==='availableKiB'
        const bucket=down?result.min:result.peak
        if(!bucket[key]||(down?value<bucket[key].value:value>bucket[key].value))
          bucket[key]={value,atMs:row.atMs,pid:row.pid}
      }
      result.last=row
      save()
    },
    stage(line){
      let state
      try{state=JSON.parse(line)}catch{
        if(/\bcrashed\b/i.test(line))result.crashObserved=true
        return
      }
      if(!Number.isFinite(state?.elapsedMs))return
      if(/^WebGL 2/.test(state.graphics))result.stages.webGLMs??=state.elapsedMs
      if(state.visible&&state.frames>=1)result.stages.firstFrameMs??=state.elapsedMs
      if(state.visible&&state.frames>=2)result.stages.secondFrameMs??=state.elapsedMs
      return state
    },
    finish(exitCode){
      if(exitCode!=null)result.exitCode=exitCode
      save()
      if(!result.samples)throw Error('No Android sandbox renderer sampled')
      if(result.missingMaps||result.missingStatus)console.error('Some /proc readings were unavailable. See coverage in',summary)
    }
  }
}

function replay(src,log){
  const lines=readFileSync(join(src,'memory'),'utf8').trim().split(/\n/)
  let first
  for(const line of lines){
    const match=/^(\d+)\s+(\d+)\s+(\d+)\s*(.*)$/.exec(line)
    if(!match)throw Error('Malformed memory row')
    const [,stamp,pid,count,fields]=match
    first??=+stamp
    const row={atMs:(+stamp-first)*1000,pid:+pid}
    try{Object.assign(row,status(fields))}catch{row.missingStatus=true}
    try{
      const stats=mappings(readFileSync(join(src,'maps-'+stamp),'utf8'))
      if(stats.maps!==+count)throw Error('Partial capture')
      Object.assign(row,stats)
    }catch{row.missingMaps=true}
    log.sample(row)
  }
  const stages=join(src,'stages')
  if(existsSync(stages))for(const line of readFileSync(stages,'utf8').split('\n'))log.stage(line)
  log.finish()
}

async function live(log,serial){
  const probe=fileURLToPath(new URL('../userspace/gnome/avd.mjs',import.meta.url))
  const child=spawn(process.execPath,[probe],{stdio:['ignore','pipe','pipe']})
  const closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve(code??128+constants.signals[signal])))
  for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,()=>child.kill(signal))
  child.stdout.pipe(process.stdout,{end:false})
  child.stderr.pipe(process.stderr,{end:false})
  createInterface({input:child.stderr}).on('line',line=>log.stage(line))
  try{
    for await(const line of createInterface({input:child.stdout})){
      const state=log.stage(line)
      if(!state)continue
      const renderer=largestRenderer(state.renderers)
      if(renderer)log.sample({atMs:state.elapsedMs,...sampleAVD(serial,renderer)})
    }
  }catch(error){child.kill();throw error}
  process.exitCode=await closed
  log.finish(process.exitCode)
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [, ,mode,src]=process.argv
  const {ANDROID_SERIAL:serial,KILN_EVIDENCE:dir}=process.env
  if(mode==='--import'&&src&&process.argv.length===4)replay(src,report(dir||src,'import'))
  else if(!mode&&/^emulator-\d+$/.test(serial)&&process.env.KILN_URL)
    await live(report(dir||'build/gnome-avd','live'),serial)
  else throw Error('Pass --import DIR or set ANDROID_SERIAL=emulator-N and KILN_URL')
}
