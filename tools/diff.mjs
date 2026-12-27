import { isDeepStrictEqual } from 'node:util';
import { candidate, environment, execute, reference } from './runner.mjs';

const cases = [
  ['R2', 'true'],
  ['R3', "printf 'first\\nsecond π\\n'"],
  ['R3', "printf 'out'; printf 'err' >&2; exit 23"],
  ['R3', 'pwd', '--cwd', '/tmp'],
  ['R3', 'sleep 4; echo late', '--timeout', '1'],
];

// Only publish fixture strings. Unknown diagnostics could contain machine
// paths or implementation details, so give their size and equality instead.
const safe = new Set(['', 'first\nsecond π\n', 'out', 'err', '/tmp\n', '/private/tmp\n', 'late\n']);
function observable(result, other) {
  const view = { ...result };
  for (const key of ['stdout', 'stderr']) {
    if (!safe.has(result[key])) {
      view[key] = { bytes: Buffer.byteLength(result[key]), matchesOther: result[key] === other[key] };
    }
  }
  return view;
}

async function compare() {
  const external = reference();
  const sdk = process.argv.includes('--sdk-shell');
  if (sdk) console.error('SDK shell profile: 4 cases, CLI-only timeout excluded');
  const tasks = [];
  for (const [requirementId, command, ...options] of cases) {
    if (sdk && options.includes('--timeout')) continue;
    const inputs = ['--distro', 'none', '--no-net', '--run', command, ...options];
    const { result: expected } = await execute(external, inputs);
    const { result: actual } = await execute(candidate, inputs);
    if (!isDeepStrictEqual(expected, actual)) {
      tasks.push({ requirementId, inputs, expected: observable(expected, actual),
        actual: observable(actual, expected), environment });
    }
  }
  console.log(JSON.stringify(tasks, null, 2));
  process.exitCode = tasks.length ? 1 : 0;
}
compare().catch(error => {
  console.error(error.message);
  process.exitCode = 2;
});
