import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const [, , stage, nixpkgs, builder, kind] = process.argv
const read = file => readFileSync(join(stage, file), 'utf8')
const metadata = JSON.parse(read('licenses.json'))
const paths = JSON.parse(read('paths.json'))
const entry = kind === 'packages' ? { roots: JSON.parse(read('roots.json')) } : {
  toplevel: read('toplevel').trim(),
  configurationSha256: createHash('sha256').update(readFileSync(new URL('./default.nix', import.meta.url))).digest('hex')
}
for (const root of Object.values(entry.roots ?? [entry.toplevel])) {
  if (!paths[root]) throw Error(`Missing closure root ${root}`)
}

// Preserve the distinction between an exact Nix output and related
// package metadata. A locally generated output may have no declaration.
const variants = [
  [/^nss-cacert-/, 'cacert'],
  [/^glibc-locales-/, 'glibc'],
  [/^gmp-with-cxx-/, 'gmp'],
  [/^gnupg-/, 'gnupg'],
  [/^xgcc-/, 'gcc-unwrapped']
]
function declaration(path) {
  const exact = metadata.find(m => m.outputs.includes(path))
  const variant = variants.find(([pattern]) => pattern.test(path.slice('/nix/store/'.length + 33)))
  const pkg = exact ?? metadata.find(m => m.attr === variant?.[1])
  if (!pkg) return null
  return { match: exact ? 'output' : 'related-package', package: pkg.name, licenses: pkg.licenses }
}
const closure = Object.keys(paths).sort().map(path => {
  const { narHash, narSize, references } = paths[path]
  if (!narHash || !narSize || references.some(ref => !paths[ref])) throw Error(`Incomplete closure at ${path}`)
  return { path, narHash, narSize, references: references.sort(), declaration: declaration(path) }
})
const manifest = { system: 'aarch64-linux', nixpkgs, builder, ...entry, closure }
writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
