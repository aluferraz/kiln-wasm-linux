import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createKernel } from '../index.mjs'

test('seeded argv fuzz and binary round trips across Linux processes', async (t) => {
  const vm = await createKernel({ tty: false })
  t.after(() => vm.stop())
  let seed = 0x4567
  function next(limit) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % limit
  }
  const alphabet = [...' \n\t\rα雪🌊!#=&$;\\\'":<>*()?[]~|+-%a0']
  for (let batch = 0; batch < 16; batch++) {
    const args = Array.from({ length: 64 }, () =>
      Array.from(
        { length: next(48) },
        () => alphabet[next(alphabet.length)],
      ).join(''),
    )
    const input = Buffer.from(
      Array.from({ length: next(4096) }, () => next(256)),
    )
    const result = await vm.exec(
      'sh',
      ['-c', 'printf "%s\\000" "$@" >&2; cat', 'fuzz', ...args],
      { input, encoding: 'buffer' },
    )
    assert.deepEqual(result.stdout, input)
    assert.deepEqual(result.stderr, Buffer.from(args.join('\0') + '\0'))
    assert.equal(result.exitCode, 0)
  }
  await assert.rejects(vm.exec('echo', ['a\0b']))
  await assert.rejects(vm.exec('sh', ['-c', 'yes'], { maxBuffer: 4096 }), {
    code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
  })
  assert.equal((await vm.exited).code, 0)
})
