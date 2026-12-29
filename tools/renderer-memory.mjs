// Run with the same environment as userspace/gnome/files.mjs:
// KILN_EVIDENCE=build/rss KILN_GDM=1 node tools/renderer-memory.mjs
// macOS ps reports RSS in KiB. Record the largest single live renderer
// at each sample. Summing RSS would count shared pages multiple times.
import {spawn,execFileSync} from 'node:child_process'
import {appendFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {join} from 'node:path'
import {constants} from 'node:os'

export function renderers(text,runner){
  const rows=new Map()
  for(const line of text.split('\n')){
    const match=/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line)
    if(!match)continue
    const [,pid,ppid,rss,command]=match
    // Keep just numeric data and flags. Do not retain commands, profiles or URLs.
    rows.set(+pid,{pid:+pid,ppid:+ppid,rssKiB:+rss,
      browser:/(?:^|\s)--remote-debugging-pipe(?:\s|$)/.test(command),
      renderer:/(?:^|\s)--type=renderer(?:\s|$)/.test(command)})
  }
  const found=[]
  for(const {pid,rssKiB,ppid,renderer} of rows.values()){
    if(!renderer)continue
    let parent=ppid,browserPid
    const seen=new Set([pid])
    while(parent!==runner&&rows.has(parent)&&!seen.has(parent)){
      seen.add(parent)
      const row=rows.get(parent)
      if(row.browser)browserPid=parent
      parent=row.ppid
    }
    if(parent===runner&&browserPid)found.push({pid,browserPid,rssKiB})
  }
  return found.sort((a,b)=>b.rssKiB-a.rssKiB)
}

export function stage(line){
  const elapsed=/^(shell|second frame) ms (\d+)\b/.exec(line)
  if(elapsed)return {name:elapsed[1],navigationMs:+elapsed[2]}
  const duration=/^(shown|closed) ms (\d+)\b/.exec(line)
  if(duration)return {name:duration[1],durationMs:+duration[2]}
  const gpu=/^(\d+) Mutter (context|GTK context|context failed|startup)\b/.exec(line)
  if(gpu)return {name:'Mutter '+gpu[2],navigationMs:+gpu[1]}
  if(line.startsWith('Managed session '))return {name:'managed'}
}

function main(){
  const dir=process.env.KILN_EVIDENCE||'build/gnome-files'
  const intervalMs=Number(process.env.KILN_RSS_MS||500)
  if(!Number.isSafeInteger(intervalMs)||intervalMs<100||intervalMs>60000)throw Error('Invalid KILN_RSS_MS')
  mkdirSync(dir,{recursive:true})
  const raw=join(dir,'renderer-memory.ndjson'),summary=join(dir,'renderer-memory.json')
  writeFileSync(raw,'')
  const result={started:new Date().toISOString(),intervalMs,samples:0,errors:0,peak:null,stages:[]}
  writeFileSync(summary,JSON.stringify(result)+'\n')
  const start=performance.now()
  const runner=spawn(process.execPath,[fileURLToPath(new URL('../userspace/gnome/files.mjs',import.meta.url))],
    {stdio:['ignore','pipe','inherit']})
  runner.on('error',err=>console.error(err.message))
  for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,()=>runner.kill(signal))
  function sample(event){
    const atMs=Math.round(performance.now()-start)
    let processes=[]
    try{
      if(!runner.pid||runner.exitCode!==null||runner.signalCode!==null)return
      const ps=execFileSync('/bin/ps',['-awwxo','pid=,ppid=,rss=,command='],
        {encoding:'utf8',timeout:2000,maxBuffer:32*1024*1024,stdio:['ignore','pipe','ignore']})
      processes=renderers(ps,runner.pid)
    }catch{
      result.errors++
      return
    }
    const largest=processes[0]
    if(largest){
      result.samples++
      if(!result.peak||result.peak.rssKiB<largest.rssKiB)result.peak={atMs,...largest}
    }
    if(event)result.stages.push({...event,atMs,renderer:largest??null})
    try{appendFileSync(raw,JSON.stringify({atMs,event,processes})+'\n')}
    catch{result.errors++}
  }
  runner.stdout.pipe(process.stdout,{end:false})
  createInterface({input:runner.stdout}).on('line',line=>{
    const event=stage(line)
    if(event)sample(event)
  })
  const timer=setInterval(sample,intervalMs)
  runner.on('close',(code,signal)=>{
    clearInterval(timer)
    process.exitCode=code??(signal?128+constants.signals[signal]:1)
    result.exitCode=process.exitCode
    result.signal=signal
    result.elapsedMs=Math.round(performance.now()-start)
    try{writeFileSync(summary,JSON.stringify(result,null,2)+'\n')}
    catch(err){console.error('RSS report failed',err.message)}
    if(!result.peak)console.error('No renderer observed. Check browser launch and process visibility.')
    else console.error('Largest sampled renderer RSS',result.peak.rssKiB,'KiB',summary)
  })
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main()
