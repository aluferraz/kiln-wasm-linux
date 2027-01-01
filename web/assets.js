import {splitAssets} from './split-assets.mjs'
import { cp, copyFile, readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises'
import { createReadStream, createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import wabt from 'wabt'

const dir = 'public/guest/'
const source = '../build/wasm-distro/packages/lowland'
await mkdir(dir, {recursive:true})

await copyFile(source + '/LICENSE', dir + 'lowland.LICENSE')
await copyFile('node_modules/@mercuryworkshop/wisp-js/LICENSE', dir + 'wisp-js.LICENSE')
for (const pkg of ['xterm', 'addon-fit']) {
  await copyFile('node_modules/@xterm/' + pkg + '/LICENSE', dir + pkg + '.LICENSE')
}

// Avoid rewriting TypeScript modules while a CLI guest is loading them.
const stamp = '2d78b2e2e68d6eaf2b3ebfd138e242bfec2a7edd:16'
if (await readFile('.lowland/.version', 'utf8').catch(() => '') !== stamp) {
await cp(source + '/src', '.lowland', {recursive:true, filter: file => !file.endsWith('.test.ts')})
// Use Vite's TS pipeline instead of invoking the upstream Nix/TypeScript build.
const trap = '.lowland/machine/trap.wat'
const compiler = await wabt()
const wat = compiler.parseWat(trap, await readFile(trap, 'utf8'))
await writeFile(trap + '.ts', 'export default Uint8Array.of(' + wat.toBinary({}).buffer.join(',') + ')\n')
async function patch(file, from, to) {
  const path = '.lowland/' + file
  const text = await readFile(path, 'utf8')
  if (!text.includes(from)) throw Error('Unexpected Lowland revision in ' + path)
  await writeFile(path, text.replaceAll(from, to))
}
await patch('platform.ts', './machine/worker.js', './machine/worker.ts')
await patch('machine/boot.ts', 'new URL("../../vmlinux.wasm", import.meta.url)', 'typeof document === "undefined" ? new URL(import.meta.resolve("../../public/guest/vmlinux.wasm")) : new URL("./guest/vmlinux.wasm", document.baseURI)')

// Bound kernel physical memory independently of the guest command line.
await patch('machine/boot.ts', '  cpus: number;', '  cpus: number;\n  maxPages?: number;')
await patch('machine/boot.ts', '      KERNEL_MEMORY_MAXIMUM_PAGES,', '      options.maxPages ?? KERNEL_MEMORY_MAXIMUM_PAGES,')

// Fetch decoded any content encoding. Frame the resulting byte stream
// explicitly so APT can distinguish successful EOF from truncation.
const http='network/http-to-fetch.ts'
await patch(http,'  chunked_body,','  chunked_body, chunked_encoder,')
await patch(http,'out.set("connection", "close");', `const chunked = response.body && method!=="HEAD" && ![204,205,304].includes(response.status);
      if (chunked) out.set("transfer-encoding","chunked");
      out.set("connection", "close");`)
await patch(http,'response_reader = response.body?.getReader();',`response_reader = chunked ? response.body!.pipeThrough(chunked_encoder()).getReader() : response.body?.getReader();`)
await patch('machine/wasm.ts', 'const supported_user_module_imports = new Set([', 'const supported_user_module_imports = new Set([\n  "kiln\\0run\\0function",')
await patch('machine/wasm.ts', 'return new Map([', 'return new Map([\n    ["kiln\\0run", "i32,i32,i32,i32,i32->i32"],')
await patch('machine/worker.ts', 'import { platform }', 'import { compiler } from "../../recompiler.js"\nimport { platform }')
await patch('machine/worker.ts', 'env: { memory: context.memory },', 'env: { memory: context.memory },\n      kiln: { run: compiler(context.memory, () => created) },')
// Trace only existing host lifecycle boundaries. The syscall import must
// stay a direct Wasm-to-Wasm call, including on exec and signal unwind.
const worker = 'machine/worker.ts'
// Android arm64 can run out of address space with dozens of 4 GiB
// reservations. Limit only the translator's scratch memory. Linux backs
// the A64 application's virtual pages separately in the kernel.
await patch(worker, 'maximum = Math.min(Number(memory_import.type.maximum), rlimit_pages);', `maximum = Math.min(Number(memory_import.type.maximum), rlimit_pages);
          if (/Android/i.test(globalThis.navigator?.userAgent ?? "") &&
              WebAssembly.Module.exports(module).some(e => e.name === "kiln_slots" && e.kind === "function")) {
            maximum = Math.min(maximum, Math.max(minimum, 8192));
          }`)
await patch(worker, 'import { platform }', 'import { createTaskTrace } from "../../worker-trace.js"\nimport { platform }')
await patch(worker, 'export interface InitMessage {', 'export interface InitMessage {\n  traceId?: string;')
await patch(worker, 'function start(init: InitMessage) {', 'function start(init: InitMessage) {\n  workerTrace?.start(init);')
await patch(worker, 'direct.port2.postMessage({', 'direct.port2.postMessage({\n          taskName: name, traceId: workerTrace?.spawn(name, user_memory),')
await patch(worker, 'const source = memory_bytes(user.memory, 0);', 'workerTrace?.copying();\n    const source = memory_bytes(user.memory, 0);')
await patch(worker, 'destination.set(source);', 'destination.set(source);\n    workerTrace?.copied(source.byteLength);')
await patch(worker, '    user.prepare();', '    user.prepare();\n    workerTrace?.ready();')
await patch(worker, '      Atomics.wait(exec.control, EXEC_HANDOFF, HANDOFF_WAIT);', `      workerTrace?.beforeWait();
      const outcome = Atomics.wait(exec.control, EXEC_HANDOFF, HANDOFF_WAIT);
      workerTrace?.afterWait(outcome === "ok");`)
await patch(worker, '    instance.exports.__indirect_function_table.get(fn >>> 0)!(arg);', '    workerTrace?.enter();\n    instance.exports.__indirect_function_table.get(fn >>> 0)!(arg);')
await patch(worker, '          call_entry();', '          workerTrace?.user();\n          call_entry();')
await patch(worker, '      exec_prepare() {', '      exec_prepare() {\n        workerTrace?.prepareExec();')
await patch(worker, '      exec_instantiate() {', '      exec_instantiate() {\n        workerTrace?.exec();')
await patch(worker, '        release_successor(HANDOFF_RUN);', '        workerTrace?.handoff();\n        release_successor(HANDOFF_RUN);')
await patch(worker, 'function quit(): void {', 'function quit(): void {\n  workerTrace?.exit();')
await patch('machine/boot.ts','    const machine: Machine = {',`    const machine: Machine = {
      profileAddress: () => instance.exports.kiln_profile?.(),`)
await (await import('./mux-build.mjs')).installLanes(patch)
await (await import('../server/checkpoint/lowland.mjs')).installCheckpoint(patch)
await writeFile('.lowland/.version',stamp)
}
if (!process.argv.includes('--host')) {
  if(process.env.KILN_SKIP_UBUNTU_ISO!=='1')await import('../userspace/canonical/stage.mjs')
  for (const file of ['LICENSE','NOTICE']) await copyFile('../arm64/core/'+file,dir+'a64.'+file)
  await copyFile('node_modules/naga-wasm/LICENSE-MIT', dir+'naga.LICENSE')
  await copyFile('../arm64/musl.COPYRIGHT',dir+'musl.COPYRIGHT')
  for (const file of ['vmlinux.wasm','init.cpio','dev.cpio','data.img.gz','alpine.erofs','debian.erofs','ubuntu.erofs','desktop.erofs','toolbox.erofs']) {
    await copyFile('../build/' + file, dir + file)
  }
  await copyFile('../build/ubuntu-gui.erofs', dir+'ubuntu-gui.erofs').catch(async e=>{
    if(e.code!=='ENOENT')throw e
    await rm(dir+'ubuntu-gui.erofs',{force:true})
  })
  await copyFile('../build/ubuntu-touch.erofs',dir+'ubuntu-touch.erofs').catch(async e=>{
    if(e.code!=='ENOENT')throw e
    await rm(dir+'ubuntu-touch.erofs',{force:true})
  })
  for (const file of ['kiln.erofs','kiln-data.img.gz','kiln.cpio']){
    await copyFile('../build/'+file,dir+file).catch(async e=>{
      if(e.code!=='ENOENT')throw e
      await rm(dir+file,{force:true})
    })
  }
  await prepareChiaki()
  await splitAssets(dir)
}

async function prepareChiaki() {
  const image = dir + 'chiaki.erofs'
  const compressed = image + '.gz'
  await rm(compressed, { force: true })
  try {
    await copyFile('../build/chiaki.erofs', image)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    await rm(image, { force: true })
    return
  }
  const temp = compressed + '.' + process.pid + '.tmp'
  try {
    await pipeline(createReadStream(image), createGzip({ level: 3 }), createWriteStream(temp))
    await rename(temp, compressed)
  } finally {
    await rm(temp, { force: true })
  }
}
