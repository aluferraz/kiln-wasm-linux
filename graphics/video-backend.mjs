// Generate ABI-checked driver callbacks from the installed libva header.
// The loader requires even unsupported extension slots to be callable.
import { readFileSync, writeFileSync } from 'node:fs'
const header = readFileSync('build/gl/va/usr/include/va/va_backend.h', 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('struct VADriverVTable {')[1]
  .split('};')[0]
const source = readFileSync('graphics/video.c', 'utf8')
const code = [],
  slots = []
for (const [, name, params] of header.matchAll(/VAStatus\s*\(\*(va\w+)\)\(([^)]*)\);/g)) {
  const args = params.split(',').map((p) => p.trim().match(/\w+$/)[0])
  let expr = 'VA_STATUS_ERROR_UNIMPLEMENTED'
  if (name === 'vaCreateSurfaces')
    expr = 'vaCreateSurfaces(ctx,format,width,height,surfaces,num_surfaces,NULL,0)'
  else if (name === 'vaCreateSurfaces2') expr = 'vaCreateSurfaces(' + args + ')'
  else if (source.includes('VAStatus ' + name + '(')) expr = name + '(' + args + ')'
  code.push('static VAStatus drv_' + name + '(' + params + '){return ' + expr + ';}')
  slots.push('  .' + name + '=drv_' + name + ',')
}
if (slots.length < 40) throw Error('Unexpected libva driver ABI')
writeFileSync(
  'build/gl/va-callbacks.h',
  [...code, 'static const struct VADriverVTable callbacks={', ...slots, '};'].join('\n'),
)
