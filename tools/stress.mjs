import { createKernel } from '../index.mjs'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
const seconds = Number(process.env.SECONDS_TO_RUN || 60)
const workers = Number(process.env.WORKERS || 6)
if (
  !Number.isFinite(seconds) ||
  seconds <= 0 ||
  !Number.isInteger(workers) ||
  workers < 1 ||
  workers > 16
)
  throw RangeError('Invalid load parameters')
const vm = await createKernel({ tty: false, network: false, mem: 128 })
const start = performance.now()
let count = 0,
  bytes = 0,
  failuresInjected = 0
try {
  await Promise.all(
    Array.from({ length: workers }, async (_, id) => {
      let k = 0
      do {
        const data = randomBytes((id * 107 + k * 821) % 65536)
        const arg = JSON.stringify([
          id,
          k,
          '$(); \n&=α',
          data.subarray(0, 4).toString('hex'),
        ])
        const result = await vm.exec(
          'sh',
          ['-c', 'printf %s "$1" >&2; cat', 'test', arg],
          { input: data, encoding: 'buffer' },
        )
        assert.equal(result.exitCode, 0)
        assert.equal(result.stderr.toString(), arg)
        assert.deepEqual(result.stdout, data)
        bytes += data.length
        count++
        if (++k % 20 === 0) {
          assert.equal((await vm.exec('sh', ['-c', 'kill -9 $$'])).exitCode, 137)
          failuresInjected++
        }
      } while (performance.now() - start < seconds * 1000)
    }),
  )
  const elapsed = (performance.now() - start) / 1000
  console.log(
    JSON.stringify({
      workers,
      elapsed,
      count,
      bytes,
      failuresInjected,
      perSecond: count / elapsed,
      stats: vm.stats(),
    }),
  )
} finally {
  await vm.stop()
}
