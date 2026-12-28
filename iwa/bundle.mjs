import { createHash, generateKeyPairSync, createPrivateKey } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs'
import { join, resolve, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'
import mime from 'mime'
import { BundleBuilder } from 'wbn'
import { SignedWebBundle, NodeCryptoSigningStrategy } from 'wbn-sign'

const root = fileURLToPath(new URL('../', import.meta.url))
const input = resolve(process.argv[2] || join(root, 'web/pages'))
const out = join(root, 'build/iwa')
mkdirSync(out, {recursive:true, mode:0o700})
const keyPath = join(out, 'dev.pem')
if (!existsSync(keyPath)) {
  const key = generateKeyPairSync('ed25519').privateKey
  writeFileSync(keyPath, key.export({type:'pkcs8',format:'pem'}), {mode:0o600,flag:'wx'})
}
const key = createPrivateKey(readFileSync(keyPath))
const start = '/?distro=chiaki&cpus=2&mem=2048'
const bundle = new BundleBuilder()
const add = (path, bytes, type = mime.getType(path) || 'application/octet-stream') =>
  bundle.addExchange(path, 200, {'content-type':type}, bytes)

add('/.well-known/manifest.webmanifest', JSON.stringify({
  name:'Kiln Chiaki-ng', id:'/', start_url:start, scope:'/', display:'standalone',
  version:process.env.IWA_VERSION || '0.1.0',
  icons:[{src:'/icon.png', sizes:'512x512', type:'image/png'}],
  permissions_policy:{'cross-origin-isolated':['self'], 'direct-sockets':['self'],'local-network':['self']}
}))
add('/icon.png', new Resvg(readFileSync(join(input,'kiln.svg')), {
  fitTo:{mode:'width',value:512}
}).render().asPng())
const workers = readFileSync(new URL('./workers.js',import.meta.url),'utf8')
add('/workers.js',workers)
const html = readFileSync(join(input, 'index.html'),'utf8')
  // Keep only the included profiles and their available network modes.
  .replace(/<option value="(?:dev|alpine|toolbox|debian|ubuntu|ubuntu-gui|desktop|packages)">[^<]*<\/option>/g, '')
  .replace(/<head>/i, '<head><script src="/workers.js"></script><link rel="manifest" href="/.well-known/manifest.webmanifest">')
for (const path of ['/','/index.html']) add(path,html,'text/html')
for (const name of readdirSync(input, {recursive:true,withFileTypes:true})
  .filter(f => f.isFile()).map(f => relative(input,join(f.parentPath,f.name)).split(sep).join('/')).sort()) {
  if (/^(assets\/.*|[\w.-]+\.(js|css|svg|wasm)|guest\/(init\.cpio|vmlinux\.wasm|data\.img\.gz|[\w.-]+\.(LICENSE|NOTICE|COPYRIGHT)))$/.test(name))
    add('/'+name, name.startsWith('assets/worker-') && name.endsWith('.js')
      ? workers + ';\n' + readFileSync(join(input,name),'utf8')
      : readFileSync(join(input,name)))
}
const parts = []
for (const file of ['chiaki.erofs.json','chiaki-qt-source.tar.gz.json','chiaki-source.tar.gz.json']) {
  const manifest = readFileSync(join(input,'guest',file))
  add('/guest/'+file, manifest)
  parts.push(...JSON.parse(manifest).parts)
}
for (const hash of new Set(parts.map(p=>p.hash))) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid hash')
  const name = 'guest/chunks/'+hash+'.bin'
  const data = readFileSync(join(input,name))
  if (createHash('sha256').update(data).digest('hex')!==hash) throw new Error('Corrupt '+name)
  add('/'+name,data)
}
const signed = await SignedWebBundle.fromWebBundle(bundle.createBundle(),[new NodeCryptoSigningStrategy(key)])
const id = signed.getWebBundleId()
const file = join(out,'kiln.swbn')
writeFileSync(file,signed.getSignedWebBundleBytes())
writeFileSync(join(out,'app.json'),JSON.stringify({id,start}))
console.log({file,id,start})
