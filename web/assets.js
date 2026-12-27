import { cp, copyFile, readFile, writeFile, mkdir } from 'node:fs/promises'
import wabt from 'wabt'

const dir = 'public/guest/'
const source = '../build/wasm-distro/packages/lowland'
await mkdir(dir, {recursive:true})
await cp(source + '/src', '.lowland', {recursive:true, filter: file => !file.endsWith('.test.ts')})
await copyFile(source + '/LICENSE', dir + 'lowland.LICENSE')
for (const pkg of ['xterm', 'addon-fit']) {
  await copyFile('node_modules/@xterm/' + pkg + '/LICENSE', dir + pkg + '.LICENSE')
}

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

if (!process.argv.includes('--host')) {
  for (const file of ['vmlinux.wasm','init.cpio']) {
    await copyFile('../build/' + file, dir + file)
  }
}
