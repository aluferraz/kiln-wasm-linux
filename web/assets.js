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
const stamp = '2d78b2e2e68d6eaf2b3ebfd138e242bfec2a7edd:2'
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

await patch('machine/wasm.ts', 'const supported_user_module_imports = new Set([', 'const supported_user_module_imports = new Set([\n  "kiln\\0run\\0function",')
await patch('machine/wasm.ts', 'return new Map([', 'return new Map([\n    ["kiln\\0run", "i32,i32,i32,i32,i32->i32"],')
await patch('machine/worker.ts', 'import { platform }', 'import { compiler } from "../../recompiler.js"\nimport { platform }')
await patch('machine/worker.ts', 'env: { memory: context.memory },', 'env: { memory: context.memory },\n      kiln: { run: compiler(context.memory, () => created) },')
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
