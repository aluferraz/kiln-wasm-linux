import { candidate, environment, execute, reference } from './runner.mjs';

function summarize(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  const percentile = p => sorted[Math.ceil(p * sorted.length) - 1];
  const total = samples.reduce((a, b) => a + b, 0);
  const round = x => Number(x.toFixed(3));
  return {
    p50Ms: round(percentile(0.5)), p95Ms: round(percentile(0.95)),
    runsPerSecond: round(1000 * samples.length / total), samplesMs: samples.map(round),
  };
}

async function measure() {
  const flags = process.argv.slice(2);
  const runs = Number(process.env.BENCH_RUNS ?? 10);
  if (!Number.isSafeInteger(runs) || runs < 1 || flags.some(flag => flag !== '--reference')) {
    throw new Error('Usage: BENCH_RUNS=10 node tools/bench.mjs [--reference]');
  }
  const programs = [['candidate', candidate]];
  if (flags.includes('--reference')) programs.push(['reference', reference()]);
  const inputs = ['--distro', 'none', '--no-net', '--run', 'printf kiln'];
  const series = Object.fromEntries(programs.map(([name]) => [name, []]));
  for (let i = 0; i <= runs; i++) {
    for (const [name, program] of programs) {
      const { ms, result } = await execute(program, inputs);
      if (result.status !== 0 || result.stdout !== 'kiln') {
        throw new Error(name + ' failed benchmark output validation (status ' + result.status + ')');
      }
      if (i) series[name].push(ms);
    }
    programs.reverse();
  }
  const metrics = Object.fromEntries(Object.entries(series).map(([key, values]) => [key, summarize(values)]));
  console.log(JSON.stringify({ environment, inputs, warmups: 1, runs, metrics }, null, 2));
}
measure().catch(error => {
  console.error(error.message);
  process.exitCode = 2;
});
