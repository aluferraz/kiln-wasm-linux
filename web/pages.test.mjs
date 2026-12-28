import {createServer} from 'node:http'
import {once} from 'node:events'
import {createReadStream} from 'node:fs'
import {readFile,readdir,stat} from 'node:fs/promises'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {join,extname} from 'node:path'
const root=fileURLToPath(new URL(process.argv.includes('--candidate')?'pages-candidate/':'pages/',import.meta.url))
const files=new Set(await readdir(root,{recursive:true}))
const rules=await readFile(join(root,'_headers'),'utf8')
const headers=Object.fromEntries(rules.split('/ubuntu/chunks/')[0].trim().split('\n').slice(1).map(line=>line.trim().split(': ')))
const types={'.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.html':'text/html','.svg':'image/svg+xml'}
let active=0,peak=0,bytes=0,count=0
const missing=[]
for(const file of files)assert.ok((await stat(join(root,file))).size<=25*1024**2)
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname.slice(1)||'index.html'
  if(!files.has(path)){missing.push(path);return res.writeHead(404).end()}
  const chunk=path.startsWith('guest/chunks/')
  if(chunk){peak=Math.max(peak,++active);count++;res.on('close',()=>active--)}
  const size=(await stat(join(root,path))).size
  if(chunk)bytes+=size
  res.writeHead(200,{...headers,'Content-Type':types[extname(path)]||'application/octet-stream','Content-Length':size})
  createReadStream(join(root,path)).pipe(res)
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage()
  page.on('websocket',ws=>missing.push(ws.url()))
  page.on('pageerror',e=>console.log(e.message))
  page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,130))})
  const start=Date.now()
  await page.goto('http://127.0.0.1:'+server.address().port+'/?distro=chiaki&data=0&cpus=2&mem=2048')
  assert.equal(await page.inputValue('#network'),'offline')
  await page.waitForFunction(()=>!document.querySelector('#stop').disabled||document.querySelector('#status').textContent==='Failed',null,{timeout:90000})
  console.log('Boot',Date.now()-start,{count,peak,bytes,missing})
  const log=await page.locator('#terminal .xterm-rows').innerText()
  assert.ok(log.includes('KILN_DISK_READY'),log.slice(-400))
  await page.locator('#qtOutput').waitFor({timeout:170000})
  console.log('Qt',Date.now()-start,{count,peak,bytes,missing})
  await page.locator('#qtOutput').screenshot({path:'build/chiaki/pages-menu.png'})
  assert.ok(peak>1 && count<550)
  assert.deepEqual(missing,[])
}finally{await browser.close();server.close()}
