import { createHash } from 'node:crypto'
import { copyFile, readFile, writeFile, mkdir } from 'node:fs/promises'

const bios = 'https://raw.githubusercontent.com/copy/v86/02983ca/bios/'
const files = {
  'linux': ['https://i.copy.sh/buildroot-bzimage68.bin', '507a759c70ab7a490a233be454d0b5b88bc667956a410b531cb4edc091e2eb1c'],
  'seabios.bin': [bios+'seabios.bin', '73e3f359102e3a9982c35fce98eb7cd08f18303ac7f1ba6ebfbe6cdc1c244d98'],
  'vgabios.bin': [bios+'vgabios.bin', 'a4bc0d80cc3ca028c73dafa8fee396b8d054ce87ebd8abfbd31b06b437607880'],
}
const hash = data => createHash('sha256').update(data).digest('hex')
const dir = 'public/guest/'
await mkdir(dir, { recursive: true })
await Promise.all(Object.entries(files).map(async ([name, [url, digest]]) => {
  const path = dir + name
  if (await readFile(path).then(hash, () => '') === digest) return
  console.log('Downloading', url)
  const response = await fetch(url)
  if (!response.ok) throw Error(url + ' returned ' + response.status)
  const data = Buffer.from(await response.arrayBuffer())
  if (hash(data) !== digest) throw Error('Unexpected SHA-256 for ' + url)
  await writeFile(path, data)
}))
for (const file of ['v86.wasm', 'v86-fallback.wasm']) {
  await copyFile('node_modules/v86/build/' + file, dir + file)
}
await copyFile('node_modules/v86/LICENSE', dir + 'v86.LICENSE')
for (const pkg of ['xterm', 'addon-fit']) {
  await copyFile('node_modules/@xterm/' + pkg + '/LICENSE', dir + pkg + '.LICENSE')
}
