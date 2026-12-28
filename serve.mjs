// Standalone local server for the browser distribution. Never expose the checkout.
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { join, sep, extname } from 'node:path'
import { pipeline } from 'node:stream/promises'

const root = await realpath(new URL('./web/dist/', import.meta.url))
const port = Number(process.env.PORT ?? 4173)
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
}
const address = process.env.KILN_BIND || '127.0.0.1'
const hosts = new Set([address + ':' + port])
if (address === '127.0.0.1') hosts.add('localhost:' + port)
if (process.env.KILN_HOST) hosts.add(process.env.KILN_HOST)

function imageEncodings(header = '') {
  const weights = new Map()
  for (const entry of header.toLowerCase().split(',')) {
    const [name, ...params] = entry.trim().split(/\s*;\s*/)
    const q = params.join(';').match(/^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/)
    weights.set(name, params.length ? Number(q?.[1] ?? 0) : 1)
  }
  const gzip = weights.get('gzip') ?? weights.get('x-gzip') ?? weights.get('*') ?? 0
  // Identity is an implicit fallback unless explicitly excluded.
  const identity = weights.get('identity') ?? (weights.get('*') === 0 ? 0 : 1)
  return { gzip: gzip > 0 && gzip >= (weights.get('identity') ?? 0), identity: identity > 0 }
}

let getConsoles, closeRelay
const server = createServer(async (req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end()
  if (!hosts.has(req.headers.host))
    return res.writeHead(403).end()
  try {
    const path = decodeURIComponent(
      new URL(req.url, 'http://localhost').pathname,
    )
    if (path === '/kiln/consoles') {
      res.setHeader('Cache-Control', 'no-store')
      const consoles = getConsoles?.(req.headers)
      if (!consoles) return res.writeHead(403).end()
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(consoles))
    }
    if (path === '/healthz')
      return res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ready\n')
    const file = await realpath(join(root, path === '/' ? 'index.html' : path))
    if (!file.startsWith(root + sep)) return res.writeHead(403).end()
    if (extname(file) === '.html')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' https://assets.low.land wss:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      )
    let body = file
    let info = await stat(file)
    if (!info.isFile()) return res.writeHead(404).end()
    if (file === join(root, 'guest/chiaki.erofs')) {
      res.setHeader('Vary', 'Accept-Encoding')
      const accepted = imageEncodings(req.headers['accept-encoding'])
      if (accepted.gzip) {
        const compressed = file + '.gz'
        const target = await realpath(compressed).catch(() => null)
        const sidecar = target === compressed && await stat(target).catch(() => null)
        if (sidecar && sidecar.isFile() && sidecar.mtimeMs >= info.mtimeMs) {
          res.setHeader('Content-Encoding', 'gzip')
          body = compressed
          info = sidecar
        }
      }
      if (body === file && !accepted.identity) return res.writeHead(406).end()
    }
    res.writeHead(200, {
      'Content-Length': info.size,
      'Content-Type': types[extname(file)] || 'application/octet-stream',
      'Cache-Control': /^\/(guest|ubuntu)\/chunks\/[a-f0-9]{64}\.bin$/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache',
    })
    if (req.method === 'HEAD') return res.end()
    await pipeline(createReadStream(body), res)
  } catch {
    if (!res.headersSent) res.writeHead(404).end()
    else res.destroy()
  }
})
if (process.env.KILN_NETWORK === '1') {
  if (address !== '127.0.0.1') throw Error('The network relay requires loopback binding')
  const users = new Set((process.env.KILN_USERS || '').split(',').map(user => user.trim()).filter(Boolean))
  const { installRelay, listConsoles } = await import('./network/relay.mjs')
  const { consolePolicy } = await import('./network/policy.mjs')
  const consoles = consolePolicy(process.env.KILN_CONSOLE_IP)
  const options = { port, hostname: process.env.KILN_HOST, users, consoles, manual: process.env.KILN_MANUAL_CONSOLES === '1' }
  closeRelay = installRelay(server, options)
  getConsoles = headers => listConsoles(headers, options)
}
server.listen(port, address, () =>
  console.log('Kiln listening on http://' + address + ':' + server.address().port),
)
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => { closeRelay?.(); server.close() })
