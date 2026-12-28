import test from 'node:test'
import assert from 'node:assert/strict'
import {cpuCount,initialNetwork} from './defaults.js'

test('scale guest CPU count within the supported limits and respect overrides',()=>{
  assert.equal(cpuCount(null,16,'ubuntu-iso'),2)
  assert.equal(cpuCount(null,2,'ubuntu-iso'),1)
  assert.equal(cpuCount('4',16,'ubuntu-iso'),4)
  for(const [host,expected] of [[1,1],[2,1],[4,2],[7,3],[8,4],[16,8],[32,8],[undefined,2],[0,2]]){
    assert.equal(cpuCount(null,host),expected)
    assert.equal(cpuCount('99',host),expected)
    assert.equal(cpuCount('3',host),3)
  }
})
test('automatic network selection keeps offline and direct-only modes available',()=>{
  for(const profile of ['base','alpine','ubuntu','ubuntu-gui','desktop','chiaki']){
    assert.equal(initialNetwork({profile}),'internet')
    assert.equal(initialNetwork({profile,offline:true}),'offline')
    assert.equal(initialNetwork({profile,standalone:true}),'offline')
  }
  assert.equal(initialNetwork({profile:'chiaki',direct:true,standalone:true}),'direct')
  assert.equal(initialNetwork({profile:'chiaki',direct:true,standalone:true,offline:true}),'offline')
})
