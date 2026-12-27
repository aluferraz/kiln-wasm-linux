import assert from 'node:assert/strict'
import {createKernel} from '../index.mjs'
const vm=await createKernel({tty:false,cpus:2,mem:512})
try {
  const result=await vm.exec('/bin/sh',['-ec',`
    test -c /dev/net/tun && test -b /dev/loop0 && test -c /dev/fuse
    grep -w 9p /proc/filesystems
    grep 'cgroup2' /proc/mounts
    test -d /proc/self/ns
    ls /proc/self/ns
    echo commands-ok
  `])
  assert.equal(result.exitCode,0,result.stderr)
  console.log(result.stdout)
}finally{await vm.stop()}
