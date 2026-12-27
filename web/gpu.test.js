import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {chromium} from 'playwright'

const source = await readFile(new URL('./gpu.js',import.meta.url))
const server = createServer((req,res) => {
  if (req.url === '/gpu.js') return res.writeHead(200,{'Content-Type':'text/javascript'}).end(source)
  res.writeHead(200,{'Content-Type':'text/html'}).end('<style>body{margin:0}</style><canvas></canvas>')
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
let browser
try {
  browser = await chromium.launch(existsSync('/Applications/Google Chrome.app') ? {channel:'chrome'} : {})
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror',error => errors.push(error.message))
  page.on('console',m => { if (m.type() === 'error') console.error(m.text()) })
  await page.goto('http://127.0.0.1:' + server.address().port)
  const info = await page.evaluate(async () => {
    const {createGPU} = await import('./gpu.js')
    window.gpu = await createGPU({canvas:document.querySelector('canvas')})
    return gpu.info
  })
  console.log('WebGPU adapter',info)
  const run = input => page.evaluate(request => gpu.execute(request),input)
  assert.deepEqual(await run({op:'info'}),info)
  const a = Array.from({length:129},(_,i) => (i - 64) * 1.25)
  const b = a.map((_,i) => 40 - i)
  assert.deepEqual((await run({op:'add',a,b})).result,a.map((v,i) => v+b[i]))
  const m = 11, k = 7, n = 13
  const left = a.slice(0,m*k)
  const right = b.slice(0,k*n)
  const expected = Array.from({length:m*n},(_,i) => {
    let sum = 0
    for (let j=0; j<k; j++) sum += left[Math.floor(i/n)*k+j] * right[j*n+(i%n)]
    return sum
  })
  assert.deepEqual((await run({op:'matmul',a:left,b:right,m,k,n})).result,expected)
  await assert.rejects(run({op:'matmul',a,b,m:257,k,n}), /integer/)
  await assert.rejects(run({op:'add',a:[1],b:[]}), /elements/)
  await assert.rejects(run({op:'add',a:[NaN],b:[1]}), /finite/)
  await assert.rejects(run({op:'shader',source:'invalid'}), /Unsupported/)
  await assert.rejects(run({op:'mandelbrot',iterations:513}), /integer/)
  await assert.rejects(run({op:'readback'}), /No frame/)
  console.log('Vector addition and rectangular matrix multiplication matched CPU results')
  const size = {width:313,height:209}
  await run({op:'mandelbrot', ...size})
  const pixels = await page.evaluate(async () => {
    const frame = await gpu.execute({op:'readback'})
    const {width,height,rgba} = frame
    const colors = new Set(new Uint32Array(rgba.buffer))
    const pixel = (x,y) => Array.from(rgba.slice(4*(width*y+x),4*(width*y+x+1)))
    window.rendered = rgba
    return {width,height,colors:colors.size,center:pixel(width>>1,height>>1),edge:pixel(0,0)}
  })
  console.log('Mandelbrot GPU pixels',pixels)
  assert.equal(pixels.width,size.width)
  assert.equal(pixels.height,size.height)
  assert(pixels.colors > 250)
  assert.deepEqual(pixels.center,[3,5,11,255])
  assert.notDeepEqual(pixels.edge,pixels.center)
  const screen = await page.locator('canvas').screenshot()
  const differences = await page.evaluate(async png => {
    const picture = new Image()
    picture.src = 'data:image/png;base64,' + png
    await picture.decode()
    const copy = new OffscreenCanvas(picture.width,picture.height).getContext('2d')
    copy.drawImage(picture,0,0)
    const actual = copy.getImageData(0,0,picture.width,picture.height).data
    return actual.reduce((n,b,i) => n+(Math.abs(window.rendered[i]-b)>2),0)
  },screen.toString('base64'))
  assert.equal(differences,0)
  const matches = await page.evaluate(async () => {
    const rgba = new Uint8Array(19*23*4)
    for (let i=0;i<rgba.length;i++) rgba[i]=(i*113)&255
    await gpu.execute({op:'frame',width:19,height:23,rgba})
    const frame = await gpu.execute({op:'readback'})
    return frame.rgba.every((byte,i) => byte===rgba[i])
  })
  assert(matches)
  await page.evaluate(() => { gpu.close(); gpu.close() })
  await assert.rejects(run({op:'info'}), /closed/)
  assert.deepEqual(errors,[])
  console.log('Canvas screenshot, RGBA8 upload and padded GPU readback passed')
} finally {
  await browser?.close()
  server.close()
}
