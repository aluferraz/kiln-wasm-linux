import test from 'node:test'
import assert from 'node:assert/strict'
import {touchApp,touchMonitor,touchProgress,launchTouchApp} from './touch.js'
import {cpuCount,initialNetwork} from './defaults.js'
import {monitorShader} from './monitor-shader.js'

test('Touch boots with Browser Fetch, bounds concurrent CPUs and permits an explicit override',()=>{
  const profile='ubuntu-touch'
  assert.equal(initialNetwork({profile}),'fetch')
  assert.equal(cpuCount(null,16,profile),2)
  assert.equal(cpuCount(null,2,profile),1)
  assert.equal(cpuCount('3',16,profile),3)
})
test('Touch console observer accepts split markers, deduplicates and ignores unrelated lines',()=>{
  const stages=[],observe=touchProgress(x=>stages.push(x))
  const send=text=>observe(new TextEncoder().encode(text))
  send('KILN_TOUCH display\r\nKILN_TOU')
  send('CH session\r\nKILN_TOUCH session\nignore KILN_TOUCH error\n')
  send('KILN_TOUCH shell\n')
  assert.deepEqual(stages,['display','session','shell'])
})
test('The app launcher accepts only named guest entry points',async()=>{
  const calls=[]
  const vm={exec:async(...args)=>{calls.push(args);return {exitCode:0}}}
  assert.equal(touchApp('files'),'files')
  assert.equal(touchApp('../files'),'shell')
  await assert.rejects(launchTouchApp(vm,'x; echo hi'),/Unknown/)
  await assert.rejects(launchTouchApp(vm,'shell'),/Unknown/)
  assert.equal(calls.length,0)
  await launchTouchApp(vm,'calculator')
  assert.equal(calls[0][1].at(-1),'calculator')
  assert.equal(calls[0][1][2].includes('calculator'),false)
  await assert.rejects(launchTouchApp({exec:async()=>({exitCode:1})},'files'),/still starting/)
})
test('Qt client and compositor draw counters are independent',()=>{
  const canvas={dataset:{}}
  let frames=0
  const monitor=touchMonitor(canvas,()=>frames++,()=>{})
  monitor.event('context','shell GPU')
  monitor.event('GTK context','app GPU')
  monitor.event('GTK frame',{draws:8})
  monitor.frame({draws:0})
  assert.equal(frames,0)
  monitor.frame({draws:22})
  assert.equal(frames,1)
  assert.deepEqual(canvas.dataset,{renderer:'shell GPU',appRenderer:'app GPU',appDraws:'8',frames:'1',draws:'22'})
})
test('upgraded Qt shaders declare the output outside conditional extension blocks',()=>{
  const glsl=monitorShader('#version 100\n#ifdef FOO\n#if BAR\n#extension GL_X : enable\n#endif\n#endif\nvoid main(){gl_FragColor=vec4(1.);}',true)
  assert.ok(glsl.indexOf('out highp vec4')>glsl.lastIndexOf('#endif'))
  assert.doesNotMatch(glsl,/gl_FragColor/)
})
