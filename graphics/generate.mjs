// Derive ABI signatures from the same Khronos headers installed in the guest.
import { readFileSync, writeFileSync } from 'node:fs'
import { api, objects } from '../web/gl-api.js'
const header = readFileSync('build/gl/usr/include/GLES3/gl3.h', 'utf8')
const defs = new Map()
for (const [, type, name, args] of header.matchAll(
  /^GL_APICALL (.*?)\s*GL_APIENTRY gl(\w+) \((.*)\);/gm,
)) {
  defs.set(name, {
    type,
    args,
    names: args === 'void' ? [] : args.split(',').map((v) => v.match(/\w+$/)[0]),
  })
}
const lines = ['enum method {', ...Object.keys(api).map((m, i) => '  M_' + m + ' = ' + i + ','), '};']
writeFileSync('build/gl/protocol.h', lines.join('\n'))
const code = []
const exported = []
function stub(name, body) {
  const { type, args } = defs.get(name)
  code.push(type + ' gl' + name + '(' + args + ') { ' + body + ' }')
  exported.push('gl' + name)
}
const custom = new Set([
  'initialize','fenceSync','deleteSync','clientWaitSync','waitSync',
  'swap',
  'bufferData',
  'bufferSubData',
  'getActiveAttrib',
  'getActiveUniform',
  'getAttachedShaders',
  'getError',
  'getParameter',
  'getProgramParameter',
  'getShaderParameter',
  'getShaderPrecisionFormat',
  'getShaderSource',
  'getProgramInfoLog',
  'getShaderInfoLog',
  'getVertexAttribOffset',
  'getString',
  'shaderSource',
  'readPixels',
  'texImage2D',
  'texSubImage2D',
  'pixelStorei',
  'getBufferParameter',
  'getFramebufferAttachmentParameter',
  'getRenderbufferParameter',
  'getTexParameter',
  'getUniform',
  'getVertexAttrib',
  'getFloat',
  'getTexFloat',
  'getUniformFloat',
  'getVertexAttribFloat',
])
for (const type of objects) {
  const plural = type === 'Query' ? 'Queries' : type + 's'
  stub(
    'Gen' + plural,
    'generate(' +
      defs.get('Gen' + plural).names[0] +
      ',' +
      defs.get('Gen' + plural).names[1] +
      ',M_create' +
      type +
      ');',
  )
  stub(
    'Delete' + plural,
    'remove_names(' +
      defs.get('Delete' + plural).names[0] +
      ',' +
      defs.get('Delete' + plural).names[1] +
      ',M_delete' +
      type +
      ');',
  )
  custom.add('create' + type)
  custom.add('delete' + type)
}
for (const [method, sig] of Object.entries(api)) {
  if (custom.has(method)) continue
  const name =
    method[0].toUpperCase() +
    method.slice(1) +
    (['clearDepth', 'depthRange'].includes(method) ? 'f' : '')
  const { type, names } = defs.get(name)
  let data = 'NULL',
    size = '0'
  const inputs = [...names]
  if (sig.endsWith('S')) {
    data = inputs.pop()
    size = 'strlen(' + data + ')'
  } else if (/[FIU]$/.test(sig)) {
    data = inputs.pop()
    if (method === 'drawBuffers') (size = '(size_t)n*4'), inputs.shift()
    else if (method.startsWith('vertexAttrib')) size = Number(method.match(/\d/)[0]) * 4
    else {
      const [, n, k] = method.match(/(\d)(?:x(\d))?/)
      inputs.splice(1, 1)
      size = '(size_t)count*' + 4 * n * (method.includes('Matrix') ? k || n : 1)
    }
  }
  if (inputs.length !== sig.replace(/[SFIU]/g, '').length) throw Error(method)
  const args = inputs.map((x, i) =>
    sig[i] === 'f' ? 'bits(' + x + ')' : /^(indices|pointer)$/.test(x) ? '(uintptr_t)' + x : x,
  )
  stub(
    name,
    (type === 'void' ? '' : 'return ') +
      'call(M_' +
      method +
      ', ARGS(' +
      args +
      '), ' +
      data +
      ', ' +
      size +
      ');',
  )
}
writeFileSync('build/gl/stubs.h', code.join('\n'))
const source = readFileSync('graphics/client.c', 'utf8')
for (const [, name] of source.matchAll(/^(?:\w+\s+)+(?:\*)?((?:egl|gl)\w+)\(/gm)) exported.push(name)
writeFileSync('build/gl/procs.h', exported.map((n) => 'PROC(' + n + ')').join('\n'))
