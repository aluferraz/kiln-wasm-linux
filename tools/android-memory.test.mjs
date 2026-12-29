import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {largestRenderer,mappings,sampleAVD,status} from './android-memory.mjs'

const maps=`1000-3000 rwxp 00000000 00:00 0 [anon:v8]
3000-4000 ---p 00000000 00:00 0 [anon:v8]
9000-a000 r-xp 00000000 00:00 4 /private/app.apk
b000-c000 rw-p 00000000 00:00 0 [anon:v8]
`
const fields='VmSize: 20 kB VmRSS: 9 kB RssAnon: 2 kB VmSwap: 3 kB Threads: 4 MemAvailable: 10 kB'

test('measures interior gaps, V8 permissions and aggregate coverage, independent of addresses',()=>{
  assert.deepEqual(mappings(maps),{
    maps:4,mappedKiB:20,largestInternalGapKiB:20,v8ExecMaps:1,v8GuardMaps:1,v8ExecKiB:8
  })
  assert.equal(mappings('ffffffffff000000-ffffffffff004000 rw-p 00 00:00 0').mappedKiB,16)
  assert.throws(()=>mappings(''),/Empty/)
  assert.throws(()=>mappings('cat: denied'),/Unreadable/)
  assert.throws(()=>mappings(maps+maps),/Inconsistent/)
})

test('samples the largest renderer and never aggregates process RSS or records process paths',()=>{
  const r=largestRenderer([[23,5],[42,9],[19,2],['bad',200]])
  assert.deepEqual(r,{pid:42,rssKiB:9})
  assert.equal(largestRenderer([]),undefined)
  const calls=[]
  const sample=sampleAVD('emulator-5574',r,(file,args)=>{
    calls.push([file,...args])
    return args.at(-1).endsWith('/maps')?maps:fields
  })
  assert.deepEqual(calls,[
    ['adb','-s','emulator-5574','exec-out','cat','/proc/42/status','/proc/meminfo'],
    ['adb','-s','emulator-5574','exec-out','cat','/proc/42/maps']
  ])
  assert.equal(sample.rssPlusSwapKiB,12)
  assert.equal(sample.availableKiB,10)
  assert.equal(sample.threads,4)
  assert.doesNotMatch(JSON.stringify(sample),/private/)
  assert.equal(status('VmSize: 10 kB\nVmRSS: 8 kB\nThreads: 3').rssPlusSwapKiB,undefined)
})

test('requires a selected emulator and a numeric PID, and preserves ps RSS for denied reads',()=>{
  const deny=()=>{throw Error('denied')}
  assert.throws(()=>sampleAVD('phone',{pid:123},deny),/Invalid/)
  assert.throws(()=>sampleAVD('emulator-5574',{pid:'..'},deny),/Invalid/)
  assert.deepEqual(sampleAVD('emulator-5574',{pid:123,rssKiB:3},deny),
    {pid:123,rssKiB:3,missingStatus:true,missingMaps:true})
})

function temp(t){
  const dir=mkdtempSync(join(tmpdir(),'android-memory-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
test('offline import keeps sample timing separate from navigation and flags truncated captures',t=>{
  const dir=temp(t)
  writeFileSync(join(dir,'memory'),'100 22 4 '+fields+'\n105 22 5 '+fields+'\n')
  writeFileSync(join(dir,'maps-100'),maps)
  writeFileSync(join(dir,'maps-105'),maps)
  writeFileSync(join(dir,'stages'),'{"elapsedMs":10412,"graphics":"WebGL 2 · Mutter","frames":0}\npage.evaluate: Target crashed\n')
  const run=spawnSync(process.execPath,['tools/android-memory.mjs','--import',dir],
    {env:{...process.env,KILN_EVIDENCE:dir},encoding:'utf8',timeout:5000})
  assert.equal(run.status,0,run.stderr)
  const report=JSON.parse(readFileSync(join(dir,'android-memory.json')))
  assert.equal(report.samples,2)
  assert.equal(report.missingMaps,1)
  assert.equal(report.last.atMs,5000)
  assert.equal(report.stages.webGLMs,10412)
  assert.equal(report.crashObserved,true)
  assert.equal(report.peak.v8ExecMaps.value,1)
  assert.equal(report.min.largestInternalGapKiB.value,20)
  assert.doesNotMatch(readFileSync(join(dir,'android-memory.ndjson'),'utf8'),/private/)
})

test('forwards observer failure with ps-only data when adb is unavailable',t=>{
  const dir=temp(t)
  mkdirSync(join(dir,'tools'))
  mkdirSync(join(dir,'userspace/gnome'),{recursive:true})
  copyFileSync(new URL('./android-memory.mjs',import.meta.url),join(dir,'tools/android-memory.mjs'))
  writeFileSync(join(dir,'userspace/gnome/avd.mjs'),`
    console.log(JSON.stringify({elapsedMs:312,renderers:[[75,100]],visible:true,frames:1}))
    console.error('Target crashed')
    process.exitCode=17
  `)
  const run=spawnSync(process.execPath,['tools/android-memory.mjs'],{cwd:dir,encoding:'utf8',timeout:5000,
    env:{...process.env,PATH:dir,ANDROID_SERIAL:'emulator-5574',KILN_URL:'https://test.invalid',KILN_EVIDENCE:dir}})
  assert.equal(run.status,17,run.stderr)
  const report=JSON.parse(readFileSync(join(dir,'android-memory.json')))
  assert.equal(report.exitCode,17)
  assert.equal(report.peak.rssKiB.value,100)
  assert.equal(report.stages.firstFrameMs,312)
  assert.equal(report.missingStatus,1)
  assert.equal(report.missingMaps,1)
  assert.equal(report.crashObserved,true)
})
