export { MemoryFs } from './network/9p-memory.mjs'
export { createKernel } from './native.mjs'

function absolute(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\0')) {
    throw TypeError('Expected absolute guest path')
  }
  return path
}

export async function readGuestFile(vm, path, options = {}) {
  const r = await vm.exec('/bin/sh',
    ['-ec', 'test -f "$1" && cat "$1"', 'read', absolute(path)],
    { ...options, encoding: 'buffer' })
  if (r.exitCode !== 0) throw Error(r.stderr.toString() || 'Guest read failed')
  return r.stdout
}

export async function writeGuestFile(vm, path, bytes, options = {}) {
  const r = await vm.exec('/bin/sh', ['-ec', `
    test ! -d "$1"
    temp=$(mktemp "$1.XXXXXXXX")
    trap 'rm -f "$temp"' EXIT
    cat > "$temp"
    if test -f "$1"; then chmod "$(stat -c %a "$1")" "$temp"; fi
    mv -f "$temp" "$1"
  `, 'write', absolute(path)], { ...options, input: bytes })
  if (r.exitCode !== 0) throw Error(r.stderr.toString() || 'Guest write failed')
}
