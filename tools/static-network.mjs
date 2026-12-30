// Run the shipped app in Chrome against a separate, file-only static origin.
// No responses are fulfilled here. Treat all WebSocket attempts as test failures.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {appendFileSync,mkdirSync,writeFileSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {chromium} from '../web/node_modules/playwright/index.mjs'

const env=process.env
const avd=env.KILN_AVD_PORT
if(avd&&!/^[0-9]{4,5}$/.test(avd))throw Error('Expected a forwarded local AVD debug port')
const url=new URL(env.KILN_URL||'http://127.0.0.1:4173/')
url.search='?distro=ubuntu-touch'
url.hash=''
const target=new URL(env.KILN_CURL_URL||'https://api.github.com/zen')
assert.ok(target.origin!==url.origin&&target.protocol==='https:'&&!target.username&&!target.password&&!target.search&&!target.hash,'Use a public cross-origin HTTPS endpoint without a query or credentials')
const pkg=env.KILN_TEST_PACKAGE||'hello'
const run=JSON.parse(env.KILN_TEST_RUN||'["hello"]')
const expected=env.KILN_TEST_EXPECT||'Hello, world!'
const aptMs=Number(env.KILN_APT_TIMEOUT_MS||900000)
assert.ok(Number.isSafeInteger(aptMs)&&aptMs>=1000&&aptMs<=3600000)
assert.ok(run.length&&Array.isArray(run)&&run.every(x=>typeof x==='string'))
assert.match(pkg,/^[a-z0-9][a-z0-9+.-]+$/)
if(pkg!=='hello')assert.ok(env.KILN_TEST_RUN&&env.KILN_TEST_EXPECT,'Specify the alternate executable and expected output')
const dir=env.KILN_EVIDENCE||'build/nettest/'+(avd?'avd':'mac')+'-'+Date.now()
mkdirSync(dir,{recursive:true})
const log=join(dir,'events.ndjson')
writeFileSync(log,'')
const start=Date.now(),elapsed=()=>Date.now()-start
let stage='launch',browser,page,active,heartbeat
const captures=[]
const report={url:url.href,curl:target.href,pkg,platform:avd?'Android emulator':'desktop',commands:{},responses:[],errors:[],passed:false}
function save(){
  writeFileSync(join(dir,'summary.tmp'),JSON.stringify({...report,stage,elapsedMs:elapsed()},null,2)+'\n')
  renameSync(join(dir,'summary.tmp'),join(dir,'summary.json'))
}
function note(type,data){
  const line=JSON.stringify({stage,atMs:elapsed(),type,...data})
  appendFileSync(log,line+'\n')
  if(type!=='stream')console.log(line)
}
function fail(message){
  report.errors.push(message)
  note('error',{message})
  save()
}
const safe=value=>{const u=new URL(value);return u.origin+u.pathname}
function observe(response){
  const u=new URL(response.url())
  if(!/^https?:$/.test(u.protocol))return
  if(u.origin===url.origin&&(/^\/(?:assets|guest\/chunks)\//.test(u.pathname)||/\.(js|html|css|svg|cpio|wasm|erofs\.json)$/.test(u.pathname)))return
  const item={stage,url:safe(u),status:response.status(),method:response.request().method(),
    cors:response.headers()['access-control-allow-origin']||null}
  report.responses.push(item)
  note('response',item)
  if(u.href===target.href&&item.method==='GET'&&response.ok()){
    captures.push(response.body().then(body=>{
      item.bytes=body.length
      item.sha256=createHash('sha256').update(body).digest('hex')
    }).catch(e=>fail('Cannot capture curl response: '+e.message)))
  }
}
function timed(promise,ms,name){
  let timer
  return Promise.race([promise,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error(name+' timed out at '+ms+' ms')),ms)
  })]).finally(()=>clearTimeout(timer))
}
async function guest(name,argv,timeout=120000){
  stage=name
  const cmd={argv,startedMs:elapsed(),stdout:'',stderr:''}
  report.commands[stage]=cmd
  active={cmd,hash:createHash('sha256')}
  note('command',{argv})
  save()
  try{
    const state=await timed(page.evaluate(async({name,argv,timeout})=>{
      const child=await globalThis.__kilnTestVM.spawn('/bin/sh',['-c','exec "$@"','kiln',...argv],{
        pty:false,timeout:Math.min(timeout,90000),
        env:{LC_ALL:'C.UTF-8',DEBIAN_FRONTEND:'noninteractive',TERM:'dumb'},
      })
      const timer=setTimeout(()=>void child.kill(9).catch(()=>{}),timeout)
      async function read(stream,key){
        for await(const data of stream){
          for(let i=0;i<data.length;i+=16384)
            await globalThis.__kilnTestOutput(name,key,btoa(String.fromCharCode(...data.subarray(i,i+16384))))
        }
      }
      try{
        const [state]=await Promise.all([child.ended,read(child.stdout,'stdout'),read(child.stderr,'stderr'),child.stdin.close().catch(()=>{})])
        return state
      }finally{clearTimeout(timer)}
    },{name,argv,timeout}),timeout+5000,name)
    Object.assign(cmd,state)
    cmd.sha256=active.hash.digest('hex')
    note('exit',{...state,sha256:cmd.sha256})
  }finally{
    active=null
    cmd.durationMs=elapsed()-cmd.startedMs
    save()
  }
  assert.equal(cmd.type,'exit',name+': '+(cmd.message||cmd.type))
  assert.equal(cmd.code,0,name+': '+cmd.stderr.slice(-1200))
  return cmd
}

try{
  save()
  browser=avd?await chromium.connectOverCDP('http://127.0.0.1:'+avd,{timeout:30000}):await chromium.launch({channel:'chrome'})
  page=avd?browser.contexts().flatMap(c=>c.pages()).find(p=>p.url()==='about:blank'||p.url()===url.href):await browser.newPage({serviceWorkers:'block'})
  if(!page)throw Error('Open a dedicated blank AVD tab or the exact test URL')
  report.browser=browser.version()
  if(avd)assert.ok(await timed(page.evaluate(()=>/Android/.test(navigator.userAgent)&&document.visibilityState==='visible'),10000,'AVD preflight'),
    'Only a foreground dedicated Android test tab may be navigated')
  page.on('pageerror',error=>fail(error.message))
  page.on('crash',()=>fail('Renderer crashed'))
  page.on('websocket',ws=>fail('WebSocket '+safe(ws.url())))
  await page.routeWebSocket('**/*',ws=>{
    fail('WebSocket attempt '+safe(ws.url()))
    return ws.close()
  })
  page.on('request',r=>{
    const u=new URL(r.url())
    if(/^\/kiln\/(network|consoles)(\/|$)/.test(u.pathname))fail('Relay path '+safe(u))
    if(u.origin===url.origin&&!['GET','HEAD'].includes(r.method()))fail('Dynamic request '+r.method()+' '+safe(u))
  })
  page.on('response',observe)
  page.on('requestfailed',r=>note('request-failed',{url:safe(r.url()),error:r.failure()?.errorText}))
  page.on('console',msg=>{if(msg.type()==='error')note('console-error',{message:msg.text().slice(0,400)})})
  await page.addInitScript(()=>{globalThis.__kilnBenchmark=true})
  await page.exposeFunction('__kilnTestOutput',(name,key,base64)=>{
    assert.ok(active&&stage===name&&['stdout','stderr'].includes(key)&&base64.length<=22000)
    const bytes=Buffer.from(base64,'base64')
    const value=bytes.toString('utf8')
    const {cmd,hash}=active
    if(key==='stdout')hash.update(bytes)
    if(cmd[key].length+value.length>1048576)throw Error('Guest output exceeds 1 MiB')
    cmd[key]+=value
    note('stream',{key,value})
    process.stdout.write(value)
  })
  stage='boot'
  await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:90000})
  await page.waitForFunction(()=>globalThis.__kilnTestVM || document.querySelector('#status')?.textContent==='Failed',
    null,{timeout:avd?240000:120000})
  report.boot=await page.evaluate(()=>{
    const stats=globalThis.__kilnTestVM?.stats()
    return {status:document.querySelector('#status')?.textContent,isolated:crossOriginIsolated,
      profile:document.querySelector('#profile')?.value,network:document.querySelector('#network')?.value,
      static:!!document.querySelector('meta[name="kiln-static"]'),storage:stats?.storage,
      backend:stats?.network,diskBytes:stats?.diskBytes,elapsedMs:Math.round(performance.now())}
  })
  note('boot',report.boot)
  save()
  assert.equal(report.boot.isolated,true)
  assert.equal(report.boot.static,true,'Use the file-only export with the kiln-static marker')
  assert.equal(report.boot.network,'fetch')
  assert.equal(report.boot.profile,'ubuntu-touch')
  assert.equal(report.boot.storage,'persistent')
  assert.ok(report.boot.diskBytes>0)
  assert.equal(page.url(),url.href)
  if(avd){
    const valid=await page.evaluate(()=>/Android/.test(navigator.userAgent)&&document.visibilityState==='visible')
    assert.ok(valid,'Expected a foreground Android test tab')
  }
  assert.deepEqual(report.errors,[])
  heartbeat=setInterval(()=>{note('heartbeat',{});save()},30000)
  const identity=await guest('identity',['/bin/sh','-ec',
    'echo "PATH=$PATH"; uname -m; cat /etc/os-release; command -v apt; command -v curl; df -h /'])
  assert.match(identity.stdout,/^PATH=.+/m)
  assert.match(identity.stdout,/^ID=ubuntu$/m)
  assert.match(identity.stdout,/^\/run\/kiln-fetch\/curl$/m,'Guest PATH did not select the browser curl adapter')
  try{
    const result=await guest('curl',['curl','-fsSL',target.href])
    await timed(Promise.all(captures),30000,'Response capture')
    const direct=report.responses.find(x=>x.stage==='curl'&&x.url===target.href&&x.method==='GET'&&x.status===200)
    assert.ok(direct,'No direct HTTP 200 from '+target.origin)
    assert.ok(direct.cors==='*'||direct.cors===url.origin,'Missing CORS response header')
    assert.ok(direct.bytes>0,'Empty response')
    assert.equal(result.sha256,direct.sha256,'Guest curl output differs from browser response')
  }catch(e){fail(e.message)}
  const check=await guest('preinstall',['sh','-c','dpkg-query -W -f=\'${Status}\' "$1" 2>/dev/null || test "$?" = 1','kiln',pkg])
  assert.doesNotMatch(check.stdout,/install ok installed/,'Use a dedicated guest with no installed copy of '+pkg)
  assert.equal(page.url(),url.href)
  if(avd)assert.equal(await page.evaluate(()=>document.visibilityState),'visible')
  const update=await guest('update',['apt-get','update'],aptMs)
  assert.doesNotMatch(update.stderr+update.stdout,/Failed to fetch|Some index files failed|signatures? (?:couldn.t|could not) be verified|not signed|NO_PUBKEY/i)
  assert.equal(page.url(),url.href)
  if(avd)assert.equal(await page.evaluate(()=>document.visibilityState),'visible')
  const install=await guest('install',['apt','install','-y',pkg],aptMs)
  // Ubuntu 26.10 uses APT 3's numeric summary. Require evidence of a
  // new package, then independently check dpkg status and the executable.
  assert.match(install.stdout,/Installing:\s*[1-9]\d*[, ]|Selecting previously unselected package|NEW packages|[1-9]\d* newly installed/)
  const post=await guest('postinstall',['dpkg-query','-W','-f=${Status} ${Version} ${Architecture}',pkg])
  assert.match(post.stdout,/^install ok installed \S+ (arm64|all)$/)
  const program=await guest('execute',run)
  assert.ok(program.stdout.includes(expected),'Unexpected installed program output')
  await timed(page.evaluate(()=>globalThis.__kilnTestVM.sync()),60000,'Disk sync')
  const successes=report.responses.filter(x=>x.status>=200 && x.status<300 && x.method==='GET')
  const mirrors=new Set([url.origin,new URL(env.KILN_APT_ORIGIN||'https://mirrors.sdu.edu.cn').origin])
  const aptResponses=successes.filter(x=>mirrors.has(new URL(x.url).origin))
  assert.ok(aptResponses.some(x=>x.stage==='update'&&/\/(InRelease|Release(?:\.gpg)?)$/.test(x.url)),'Missing repository metadata response')
  assert.ok(aptResponses.some(x=>x.stage==='install'&&decodeURIComponent(x.url).split('/').at(-1).startsWith(pkg+'_')&&x.url.endsWith('.deb')),'Missing '+pkg+' archive response')
  assert.deepEqual(report.errors,[])
  stage='complete'
  report.passed=true
  note('pass',{})
}catch(e){
  try{
    report.lastScreen=await timed(page.evaluate(()=>({
      status:document.querySelector('#status')?.textContent,
      serial:document.querySelector('#terminal .xterm-rows')?.innerText.slice(-1000),
    })),4000,'Last serial output')
  }catch{}
  fail(e.message)
  process.exitCode=1
}finally{
  clearInterval(heartbeat)
  save()
  if(browser&&!avd)await browser.close()
  if(avd)process.exit(process.exitCode||0)
}
