// Two sequential browser runs. Keep the acceptance failure status even
// when enough data was collected to generate a report.
import {spawn} from 'node:child_process'
import {open,mkdir,readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {resolve,join} from 'node:path'
const root=fileURLToPath(new URL('../',import.meta.url))
const output=resolve(process.argv[2]||'build/profile-'+Date.now())
await mkdir(output,{recursive:true,mode:0o700})
async function run(args,env={},file){
  const log=file?await open(file,'wx',0o600):null
  try{
    const child=spawn(process.execPath,args,{cwd:root,env:{...process.env,...env},
      stdio:log?['ignore',log.fd,log.fd]:'inherit'})
    const forward=()=>child.kill('SIGTERM')
    process.once('SIGINT',forward)
    process.once('SIGTERM',forward)
    try{
      return await new Promise((ok,fail)=>{
        child.once('error',fail)
        child.once('exit',(code,signal)=>signal?fail(Error('Interrupted '+signal)):ok(code))
      })
    }finally{
      process.off('SIGINT',forward)
      process.off('SIGTERM',forward)
    }
  }finally{await log?.close()}
}
let failed=false
for(const label of ['control','profile']){
  const mode=label==='control'?'0':'1'
  const file=join(output,label+'.log')
  console.log('Starting',label,file)
  const status=await run(['userspace/gnome/files.mjs'],{
    KILN_EVIDENCE:join(output,label),KILN_TRACE:mode,KILN_CPU_PROFILE:mode
  },file)
  const data=await readFile(file,'utf8')
  for(const line of data.split('\n'))if(/^(shell ms|second frame ms|shown ms|closed ms|AssertionError|page\.)/.test(line))console.log(line)
  if(status!==0)failed=true
}
const dir=join(output,'profile')
for(const args of [['tools/trace-report.mjs',dir],['tools/trace-view.mjs',dir,join(output,'control.log')]]){
  if(await run(args)!==0)throw Error('Report generation failed')
}
console.log('Open',join(dir,'index.html'))
if(failed)process.exitCode=1
