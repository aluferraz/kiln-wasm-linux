// Run the same workload in each environment. Emit only controlled values.
const sdk = await import(process.argv[2] || '../index.mjs')
const vm = await sdk.createKernel(process.argv[2] ? {} : { tty: false })
const records = []
const run = (...args) => vm.exec(...args)
const sh = (cmd) => run('/bin/sh', ['-c', cmd])
const allowed = new Set([
  '',
  '/root\n',
  'aarch64\n',
  'wasm\n',
  'hello',
  'warning',
  'arg α\n',
  '/tmp\n',
  'new',
  'ok',
  '42\n',
  'alive\n',
  '1',
  '2',
  '3',
  '4',
])
function view(r) {
  const safe = (x) =>
    allowed.has(x) ? x : { unexpected: true, length: x?.length }
  return {
    stdout: safe(r.stdout),
    stderr: safe(r.stderr),
    exitCode: r.exitCode,
    signal: r.signal,
  }
}
async function probe(id, inputs, fn) {
  try {
    records.push([id, inputs, await fn()])
  } catch {
    records.push([id, inputs, { failed: true }])
  }
}
try {
  for (const cmd of [
    'uname -m',
    'pwd',
    'printf hello; printf warning >&2; exit 23',
    'kill -9 $$',
    'exit 137',
    'echo alive',
  ]) {
    await probe('R6', cmd, async () => view(await sh(cmd)))
  }
  await probe('R6', 'pwd cwd=/tmp', async () =>
    view(await run('pwd', [], { cwd: '/tmp' })),
  )
  await probe('R6', 'env ARG="arg α" and echo', async () =>
    view(await run('sh', ['-c', 'echo "$ARG"'], { env: { ARG: 'arg α' } })),
  )
  await probe('R6', 'cat with input hello', async () =>
    view(await run('cat', [], { input: 'hello' })),
  )
  await probe('R6', 'missing executable', async () => {
    try {
      await run('/missing-kiln-file')
      return 'resolved'
    } catch {
      return 'rejected'
    }
  })
  await probe('R6', 'concurrent printf 1..4', async () =>
    Promise.all([1, 2, 3, 4].map(async (i) => view(await sh('printf ' + i)))),
  )
  await probe(
    'R9',
    'write and reread /tmp/value across exec calls',
    async () => {
      await sh('echo 42 > /tmp/value')
      return view(await sh('cat /tmp/value'))
    },
  )
  await probe('R9', 'file bytes 0,10,128,255 at /tmp/raw', async () => {
    if (!sdk.writeGuestFile || !sdk.readGuestFile) return { unsupported: true }
    const data = Uint8Array.of(0, 10, 128, 255)
    await sdk.writeGuestFile(vm, '/tmp/raw', data)
    const bytes = await sdk.readGuestFile(vm, '/tmp/raw')
    return bytes.length === 4 && bytes.every((x, i) => x === data[i])
  })
  await probe('R8', 'pipe cat ok', async () => {
    const proc = await vm.spawn('cat', [], { pty: false })
    const out = new Response(proc.stdout).text()
    const err = new Response(proc.stderr).text()
    await new Response('ok').body.pipeTo(proc.stdin)
    return [(await out) === 'ok', (await err) === '']
  })
} finally {
  await vm.stop()
}
console.log(JSON.stringify(records))
