// Opt-in benchmark instrumentation. Avoid CDP request interception: it
// disables the normal HTTP cache and changes the workload being timed.
import {createWriteStream} from 'node:fs'
import {once} from 'node:events'
export async function capture(page,dir){
  const stream=createWriteStream(dir+'/events.ndjson',{mode:0o600})
  const push=data=>stream.write(data+'\n')
  const listen=msg=>{
    if(msg.type()!=='debug')return
    const s=msg.text()
    if(s.startsWith('KILN_TRACE '))push(s.slice(11))
  }
  page.on('console',listen)
  await page.addInitScript(()=>{
    globalThis.__kilnTrace=(name,fields={})=>console.debug('KILN_TRACE '+JSON.stringify({
      ...fields,name,ts:performance.timeOrigin+performance.now()
    }))
    globalThis.Worker=class extends Worker{
      constructor(source,settings){
        const url=new URL(source,location.href)
        if(url.origin===location.origin&&/\/worker[-.]/.test(url.pathname))url.searchParams.set('kilnTrace','1')
        super(url,settings)
      }
    }
    performance.mark('kiln-navigation')
    globalThis.__kilnTrace('navigation',{origin:performance.timeOrigin})
    if(PerformanceObserver.supportedEntryTypes.includes('longtask'))
      new PerformanceObserver(list=>{
        for(const e of list.getEntries())
          globalThis.__kilnTrace('main-long-task',{start:performance.timeOrigin+e.startTime,durationMs:e.duration})
      }).observe({type:'longtask',buffered:true})
    let last=performance.now()
    setInterval(()=>{
      const now=performance.now()
      if(now-last>300)globalThis.__kilnTrace('main-timer-delay',{durationMs:now-last-200})
      last=now
    },200)
  })
  return {
    mark(name,fields={}){push(JSON.stringify({...fields,name,ts:Date.now()}))},
    async finish(){
      await page.evaluate(()=>{globalThis.__kilnDrain?.(true);globalThis.__kilnTrace('end')}).catch(()=>{})
      await new Promise(resolve=>setTimeout(resolve,120))
      page.off('console',listen)
      stream.end()
      await once(stream,'finish')
    }
  }
}
