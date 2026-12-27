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
    if (path === '/healthz')
      return res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ready\n')
    const file = await realpath(join(root, path === '/' ? 'index.html' : path))
    if (!file.startsWith(root + sep)) return res.writeHead(403).end()
    if (extname(file) === '.html')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' https://assets.low.land; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      )
    const info = await stat(file)
    if (!info.isFile()) return res.writeHead(404).end()
    res.writeHead(200, {
      'Content-Length': info.size,
      'Content-Type': types[extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    })
    if (req.method === 'HEAD') return res.end()
    await pipeline(createReadStream(file), res)
  } catch {
    if (!res.headersSent) res.writeHead(404).end()
    else res.destroy()
  }
})
server.listen(port, address, () =>
  console.log('Kiln listening on http://' + address + ':' + port),
)
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => server.close())
