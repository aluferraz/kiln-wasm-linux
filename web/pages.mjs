// Run after Vite. No backend, secrets or oversized fallback images are copied.
import {cp,readFile,writeFile,rm,readdir,stat,link} from 'node:fs/promises'
import {join,basename} from 'node:path'
import {constants} from 'node:fs'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
await stat('dist/index.html')
const cloudfront=process.argv.includes('--cloudfront')
const out=cloudfront?'../build/cloudfront':'pages' + (process.argv.includes('--candidate')?'-candidate':'')
await rm(out,{recursive:true,force:true})
await cp('dist',out,{
  recursive:true,mode:constants.COPYFILE_FICLONE,
  async filter(file,dest){
    const name=basename(file)
    if(/(\.erofs(\.gz)?|\.tar\.gz|dev\.cpio)$/.test(name))return false
    // These immutable files are replaced by hash, never edited in place.
    if(/^[0-9a-f]{64}\.bin$/.test(name)){
      try{await link(file,dest);return false}
      catch(e){if(!['EXDEV','EPERM','ENOTSUP','EMLINK'].includes(e.code))throw e}
    }
    return true
  }
})
for(const name of ['index.html','chiaki.html']){
  const file=join(out,name)
  await writeFile(file,(await readFile(file,'utf8')).replace('<head>','<head>\n<meta name="kiln-static" content="1">'))
}
const rules=`/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' https:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'
/ubuntu/chunks/*
  Cache-Control: public, max-age=31536000, immutable
/guest/chunks/*
  Cache-Control: public, max-age=31536000, immutable
`
if(cloudfront){
  // CloudFront response headers policies are applied to a cache behavior.
  // Keep this file outside the public prefix.
  const Items=rules.split('/ubuntu/chunks/')[0].trim().split('\n').slice(1).map(line=>{
    const i=line.indexOf(': ')
    if(i<1)throw Error('Invalid header rule')
    return {Header:line.slice(0,i).trim(),Value:line.slice(i+2),Override:true}
  })
  const policy={Name:'KilnBrowserIsolation',CustomHeadersConfig:{Quantity:Items.length,Items}}
  await writeFile('../build/cloudfront-headers.json',JSON.stringify(policy,null,2)+'\n')
}else await writeFile(join(out,'_headers'),rules)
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
