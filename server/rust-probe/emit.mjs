// Use the actual ELF fixture built by arm64/compile.sh. Keep the static
// syscall-free prefix and loop. No host substitutes for CPU helpers or Linux.
import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {gunzipSync} from 'node:zlib'
import assert from 'node:assert/strict'
import {emitBlock} from '../../web/recompiler.js'
const dir='build/rust-probe/'
const files=['web/public/guest/vmlinux.wasm','build/extra/usr/bin/a64','build/extra/opt/arm64/hot']
const [kernel,translator,elf]=files.map(p=>readFileSync(p))
const digests=Object.fromEntries([kernel,translator,elf].map((bytes,i)=>[files[i],createHash('sha256').update(bytes).digest('hex')]))
assert.ok(kernel.includes(Buffer.from(digests[files[1]],'hex')),'Kernel is not pinned to the current translator')
assert.ok(gunzipSync(readFileSync('build/kiln.cpio')).includes(translator),'Translator missing from guest initramfs')
writeFileSync(dir+'kernel.wasm',kernel)
writeFileSync(dir+'a64.wasm',translator)
assert.equal(elf.readUInt32LE(0),0x464c457f)
assert.equal(elf.readUInt16LE(18),183)
const pc=elf.readBigUInt64LE(24)
let entry
for(let i=0;i<elf.readUInt16LE(56);i++){
  const off=Number(elf.readBigUInt64LE(32))+i*elf.readUInt16LE(54)
  if(elf.readUInt32LE(off)!==1||!(elf.readUInt32LE(off+4)&1))continue
  const addr=elf.readBigUInt64LE(off+16)
  if(pc>=addr && pc+60n<=addr+elf.readBigUInt64LE(off+32))entry=Number(elf.readBigUInt64LE(off+8)+pc-addr)
}
assert.ok(Number.isSafeInteger(entry),'No executable prefix')
const code=Array.from({length:15},(_,i)=>elf.readUInt32LE(entry+4*i))
assert.equal(code.at(-1),0x54ffffa1,'Unexpected hot loop branch')
for(const [name,start,end] of [['init',0,11],['loop',11,15]]){
  const {ids,binary}=emitBlock(code.slice(start,end),pc+BigInt(start*4),()=>assert.fail('Unexpected imported operation'))
  assert.deepEqual(ids,[])
  writeFileSync(dir+name+'.wasm',binary)
}
console.log(JSON.stringify({digests,entryPC:Number(pc),sourceWords:code.length},null,2))
