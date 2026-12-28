// Use two kernels built against the same pinned ARM64 translator.
import {chromium} from '../web/node_modules/playwright/index.mjs'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {resolve,join} from 'node:path'
import assert from 'node:assert/strict'
const base=new URL(process.env.KILN_URL||'http://127.0.0.1:4173/')
const [before,after='build/vmlinux.wasm']=process.argv.slice(2)
if(!before)throw Error('Specify previous and current kernel paths')
const folder=await mkdtemp(resolve('build/page-bench-'))
const browser=await chromium.launch({channel:'chrome'})
try{
  execFileSync('docker',['run','--rm','--network','none','--entrypoint','clang',
    '-v',resolve('arm64/tests')+':/src:ro','-v',folder+':/out','kiln-arm64-build:llvm22',
    '-fuse-ld=lld','-O2','-static','/src/page-bench.c','-o','/out/check'])
  const input=(await readFile(join(folder,'check'))).toString('base64')
  for(const path of [before,after,after,before]){
    const p=await browser.newPage()
    try{
      await p.route('**/guest/vmlinux.wasm',r=>r.fulfill({path:resolve(path),contentType:'application/wasm'}))
      await p.route('**/bench.html',r=>r.fulfill({contentType:'text/html',body:'<!doctype html>',headers:{
        'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}}))
      await p.goto(new URL('bench.html',base).href)
      const result=await p.evaluate(async data=>{
        const {createKernel}=await import('./kernel.js')
        const vm=await createKernel({cpus:1,memoryMiB:512})
        try{
          return await vm.exec('sh',['-ec','cat >/tmp/check && chmod 755 /tmp/check && exec /tmp/check'],{
            input:Uint8Array.from(atob(data),c=>c.charCodeAt(0)),signal:AbortSignal.timeout(60000)})
        }finally{await vm.stop()}
      },input)
      assert.equal(result.exitCode,0,result.stderr)
      assert.equal(result.stdout.trim().split('\n').length,6)
      console.log(path,result.stdout.trim().split('\n'))
    }finally{await p.close()}
  }
}finally{await browser.close();await rm(folder,{recursive:true,force:true})}
