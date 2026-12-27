import { createKernel } from '../index.mjs'
import assert from 'node:assert/strict'
const vm = await createKernel({ tty: false })
try {
  const samples = []
  for (let i = 0; i < 51; i++) {
    const start = performance.now()
    const result = await vm.exec('sh', ['-c', 'printf kiln'])
    if (i) samples.push(performance.now() - start)
    assert.equal(result.stdout, 'kiln')
    assert.equal(result.exitCode, 0)
  }
  samples.sort((a, b) => a - b)
  console.log(
    JSON.stringify({
      runs: samples.length,
      p50Ms: samples[24],
      p95Ms: samples[47],
      runsPerSecond: 50000 / samples.reduce((a, b) => a + b),
    }),
  )
} finally {
  await vm.stop()
}
