import { execute, environment, reference } from './runner.mjs'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
const read = async (cmd) => {
  const { result } = await execute(cmd, [], { deadline: 60000 })
  if (result.status !== 0)
    throw Error('SDK probe failed, status ' + result.status)
  return JSON.parse(result.stdout)
}
const expected = await read(reference())
const actual = await read([
  process.execPath,
  fileURLToPath(new URL('probe.mjs', import.meta.url)),
])
if (!actual.length || actual.length !== expected.length)
  throw Error('Incomplete workload')
const tasks = []
for (const [i, [requirementId, inputs, value]] of actual.entries()) {
  const [id, label, other] = expected[i]
  if (id !== requirementId || label !== inputs) throw Error('Workload mismatch')
  if (
    !isDeepStrictEqual(other, value) ||
    /"(failed|unexpected)":true/.test(JSON.stringify([other, value]))
  ) {
    tasks.push({
      requirementId,
      inputs,
      expected: other,
      actual: value,
      environment,
    })
  }
}
console.error(actual.length + ' probes, ' + tasks.length + ' discrepancies')
console.log(JSON.stringify(tasks, null, 2))
process.exitCode = tasks.length ? 1 : 0
