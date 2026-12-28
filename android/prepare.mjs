import { build } from '../web/node_modules/vite/dist/node/index.js'
import { cp, mkdir, rm, readFile, writeFile, rename } from 'node:fs/promises'
const source = '../web/pages/'
const dest = 'build/assets/extension/'
await rm(dest, {recursive:true, force:true})
await mkdir(dest + 'guest/chunks', {recursive:true})
// Compile from source so that the native bridge and the packaged JS always match.
await build({
  root:'../web',
  publicDir:false,
  build:{outDir:'../android/'+dest,emptyOutDir:false},
  plugins:[{
    name:'android-disk',
    transform(code,id){
      if (id.endsWith('/storage.js')) return code.replace('data.img.gz','data.img.gzip')
    }
  }],
  worker:{
    plugins:()=>[{
      name:'android-jit-cache',
      transform(code,id){
        // Gecko on Android can exhaust executable mappings with the desktop
        // 65,536-block cache per user process. Keep 4,096 packed blocks.
        if (id.endsWith('/recompiler.js')) {
          if (!code.includes('groups.length>512')) throw Error('Recheck mobile JIT cache limit')
          return code.replace('groups.length>512','groups.length>32')
        }
      }
    }]
  }
})
for (const name of ['kiln.svg','guest/init.cpio','guest/data.img.gz','guest/vmlinux.wasm'])
  await cp(source + name, dest + name, {recursive:true})
await cp('manifest.json',dest+'manifest.json')
for (const name of ['chiaki.erofs','chiaki-qt-source.tar.gz','chiaki-source.tar.gz']) {
  const file = 'guest/' + name + '.json'
  const {parts} = JSON.parse(await readFile(source+file,'utf8'))
  await cp(source+file,dest+file)
  for (const {hash} of parts) {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw Error('Invalid chunk')
    const chunk = 'guest/chunks/'+hash+'.bin'
    await cp(source+chunk, dest+chunk)
  }
}
for (const file of ['a64.LICENSE','a64.NOTICE','addon-fit.LICENSE','lowland.LICENSE','musl.COPYRIGHT','naga.LICENSE','wisp-js.LICENSE','xterm.LICENSE'])
  await cp(source+'guest/'+file, dest+'guest/'+file)
const html = await readFile(dest+'index.html','utf8')
await writeFile(dest+'index.html',html.replace('<head>','<head><meta name="kiln-static" content="1">').replace(/<option value="(dev|alpine|toolbox|debian|ubuntu|ubuntu-gui|desktop|packages)">.*?<\/option>/g, ''))
// Android's asset merger auto-inflates .gz files and drops their suffix.
await rename(dest+'guest/data.img.gz',dest+'guest/data.img.gzip')
