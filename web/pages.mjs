// Run after Vite. No backend, secrets or oversized fallback images are copied.
import {cp,readFile,writeFile,rm,readdir,stat} from 'node:fs/promises'
import {join,basename} from 'node:path'
const out='pages' + (process.argv.includes('--candidate')?'-candidate':'')
await rm(out,{recursive:true,force:true})
await cp('dist',out,{recursive:true,filter:file=>!/(\.erofs(\.gz)?|\.tar\.gz|dev\.cpio)$/.test(basename(file))})
for(const name of ['index.html','chiaki.html']){
  const file=join(out,name)
  await writeFile(file,(await readFile(file,'utf8')).replace('<head>','<head>\n<meta name="kiln-static" content="1">'))
}
await writeFile(join(out,'_headers'),`/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' https://assets.low.land wss:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'
/ubuntu/chunks/*
  Cache-Control: public, max-age=31536000, immutable
/guest/chunks/*
  Cache-Control: public, max-age=31536000, immutable
`)
await writeFile(join(out,'404.html'),'<!doctype html><title>Missing asset</title>Missing asset')
let largest=0,total=0
for(const entry of await readdir(out,{recursive:true})){
  const info=await stat(join(out,entry))
  if(!info.isFile())continue
  if(info.size>25*1024**2)throw Error('Pages asset too large: '+entry)
  largest=Math.max(largest,info.size)
  total+=info.size
}
console.log('Static build',out,{largest,total})
