import test from 'node:test'
import assert from 'node:assert/strict'
import {renderers,stage} from './renderer-memory.mjs'
import {spawnSync} from 'node:child_process'
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('isolates only the runner’s Playwright renderer descendants, including zygotes',()=>{
  const snapshot=`
 11 1 11000 node files.mjs
 12 11 34000 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-pipe --other
 13 12 32000 chrome --type=zygote
 14 13 12345 Chrome Helper (Aperitif Renderer) --type=renderer --profile=private
 15 12 22222 Chrome Helper (Renderer) --type=renderer
 16 12 99999 Chrome Helper (GPU) --type=gpu-process
 17 11 99999 chromium --type=renderer
 18 1 24000 other --remote-debugging-pipe
 19 18 99999 other --type=renderer
 20 12 99999 other --type=renderer-invalid
 21 22 99999 cyclic --remote-debugging-pipe
 22 21 99999 cyclic --type=renderer`
  assert.deepEqual(renderers(snapshot,11),[
    {pid:15,browserPid:12,rssKiB:22222},
    {pid:14,browserPid:12,rssKiB:12345}
  ])
  assert.deepEqual(renderers(snapshot,10),[])
})

test('separates navigation elapsed time from window durations',()=>{
  assert.deepEqual(stage('shell ms 5234 ?distro=ubuntu-iso internet'),{name:'shell',navigationMs:5234})
  assert.deepEqual(stage('26003 Mutter context ANGLE'),{name:'Mutter context',navigationMs:26003})
  assert.deepEqual(stage('second frame ms 52000 {}'),{name:'second frame',navigationMs:52000})
  assert.deepEqual(stage('shown ms 7342 {'),{name:'shown',durationMs:7342})
  assert.deepEqual(stage('closed ms 781 {}'),{name:'closed',durationMs:781})
  assert.equal(stage('123 Mutter texture limit'),undefined)
})

test('wrapper records a child process tree, forwards output and preserves guest failure',t=>{
  const dir=mkdtempSync(join(tmpdir(),'renderer-rss-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  mkdirSync(join(dir,'userspace/gnome'),{recursive:true})
  mkdirSync(join(dir,'tools'))
  copyFileSync(new URL('./renderer-memory.mjs',import.meta.url),join(dir,'tools/renderer-memory.mjs'))
  const runner=join(dir,'userspace/gnome/files.mjs')
  writeFileSync(runner,`
    import {spawn} from 'node:child_process'
    if(process.argv[2]==='--type=renderer'){
      console.log('second frame ms 100 {}')
      setTimeout(()=>{},550)
    }else if(process.argv[2]==='--remote-debugging-pipe'){
      spawn(process.execPath,[process.argv[1],'--type=renderer','--profile=private'],{stdio:'inherit'})
    }else{
      spawn(process.execPath,[process.argv[1],'--remote-debugging-pipe'],{stdio:'inherit'})
      process.exitCode=17
    }
  `)
  const run=spawnSync(process.execPath,['tools/renderer-memory.mjs'],{cwd:dir,encoding:'utf8',timeout:8000,
    env:{...process.env,KILN_RSS_MS:'100',KILN_EVIDENCE:dir}})
  assert.equal(run.status,17,run.stderr)
  assert.match(run.stdout,/second frame ms 100/)
  const report=JSON.parse(readFileSync(join(dir,'renderer-memory.json')))
  assert.equal(report.exitCode,17)
  assert.ok(report.peak.rssKiB>0)
  assert.equal(report.stages[0].renderer.pid,report.peak.pid)
  assert.equal(report.errors,0)
  assert.doesNotMatch(readFileSync(join(dir,'renderer-memory.ndjson'),'utf8'),/private/)
})
