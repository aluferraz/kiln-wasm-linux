import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { execute } from './runner.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kiln validation '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ['runner.mjs', 'diff.mjs', 'bench.mjs']) {
    cpSync(new URL(file, import.meta.url), join(dir, 'tools', file));
  }
  // Place both tools in a subdirectory as they are in the project.
  const bin = join(dir, 'mock');
  writeFileSync(bin, '#!/bin/sh\ntest -z "$REFERENCE_CLI" || exit 9\nprintf kiln\n', { mode: 0o700 });
  const setCandidate = source => writeFileSync(join(dir, 'cli.mjs'), source);
  setCandidate("process.stdout.write('kiln')");
  return { setCandidate, run(file, args = [], env = {}) {
    const res = spawnSync(process.execPath, ['tools/' + file + '.mjs', ...args], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, REFERENCE_CLI: bin, BENCH_RUNS: '2', ...env },
    });
    if (res.error) throw res.error;
    return res;
  } };
}

test('identical observations, sanitized differences and missing executable', t => {
  const { run, setCandidate } = fixture(t);
  const same = run('diff');
  assert.equal(same.status, 0, same.stderr);
  assert.deepEqual(JSON.parse(same.stdout), []);
  setCandidate("if (process.argv.includes('--cwd')) { console.error('private path'); process.exitCode = 7 } else process.stdout.write('kiln')");
  const diff = run('diff');
  assert.equal(diff.status, 1, diff.stderr);
  assert.doesNotMatch(diff.stdout, /private path/);
  const tasks = JSON.parse(diff.stdout);
  assert.equal(tasks.length, 1);
  assert.deepEqual(Object.keys(tasks[0]), ['requirementId', 'inputs', 'expected', 'actual', 'environment']);
  assert.equal(tasks[0].requirementId, 'R3');
  assert.equal(tasks[0].expected.status, 0);
  assert.equal(tasks[0].actual.status, 7);
  assert.equal(run('diff', [], { REFERENCE_CLI: '' }).status, 2);
  assert.equal(run('diff', [], { REFERENCE_CLI: '/missing-kiln-fixture' }).status, 2);
});

test('benchmark validates output and excludes warmup from measurements', t => {
  const { run, setCandidate } = fixture(t);
  const result = run('bench', ['--reference']);
  assert.equal(result.status, 0, result.stderr);
  const { metrics } = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(metrics), ['candidate', 'reference']);
  for (const measurement of Object.values(metrics)) {
    assert.equal(measurement.samplesMs.length, 2);
    assert.ok(measurement.p95Ms >= measurement.p50Ms);
    assert.ok(measurement.runsPerSecond > 0);
  }
  assert.equal(run('bench', [], { BENCH_RUNS: '0' }).status, 2);
  setCandidate('');
  assert.equal(run('bench').status, 2);
});

test('runner preserves output and distinguishes harness failures from CLI status', async () => {
  const { result } = await execute([process.execPath], ['-e', "console.log('π'); console.error('err'); process.exitCode=124"]);
  assert.deepEqual(result, { status: 124, signal: null, stdout: 'π\n', stderr: 'err\n' });
  await assert.rejects(execute(['/bin/sleep'], ['5'], { deadline: 40 }), /deadline/);
  await assert.rejects(execute([process.execPath], ['-e', "console.log('x'.repeat(70000))"]), /64 KiB/);
});
