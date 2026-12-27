// Copy into a separate SDK test environment. Accept only supported operations.
const [moduleName, ...args] = process.argv.slice(2)
if (
  args[0] !== '--distro' ||
  args[1] !== 'none' ||
  args[2] !== '--no-net' ||
  args[3] !== '--run' ||
  ![5, 7].includes(args.length) ||
  (args.length === 7 && args[5] !== '--cwd')
)
  throw Error('Unsupported adapter workload')
const { createKernel } = await import(moduleName)
const vm = await createKernel()
try {
  const result = await vm.exec('/bin/sh', ['-c', args[4]], {
    cwd: args[6],
    encoding: 'utf8',
  })
  process.stdout.write(result.stdout)
  process.stderr.write(result.stderr)
  process.exitCode = result.signal ? 128 + result.signal : result.exitCode
} finally {
  await vm.stop()
}
