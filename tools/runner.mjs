import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

export const candidate = [process.execPath, fileURLToPath(new URL('../cli.mjs', import.meta.url))];
export const environment = {
  platform: process.platform, arch: process.arch, node: process.version,
};
export function reference() {
  const binary = process.env.REFERENCE_CLI;
  if (!binary || !isAbsolute(binary)) throw new Error('Set REFERENCE_CLI to an absolute executable path.');
  return [binary];
}

// Use the executable directly. Only the CLI under test interprets --run.
export function execute(program, args, { cwd, deadline = 30000 } = {}) {
  const { REFERENCE_CLI, ...env } = process.env;
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const child = spawn(program[0], [...program.slice(1), ...args], {
      cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    });
    let failure;
    function abort(reason) {
      if (failure) return;
      failure = reason;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }
    const timer = setTimeout(() => abort('Harness deadline exceeded'), deadline);
    const streams = { stdout: [], stderr: [] };
    let bytes = 0;
    for (const name of Object.keys(streams)) {
      child[name].on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 65536) abort('CLI output exceeded 64 KiB');
        else streams[name].push(chunk);
      });
    }
    child.on('error', error => {
      clearTimeout(timer);
      reject(new Error('CLI launch failed (' + error.code + ')'));
    });
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      const ms = performance.now() - start;
      if (failure) return reject(new Error(failure));
      resolve({ ms, result: {
        status, signal,
        stdout: Buffer.concat(streams.stdout).toString(),
        stderr: Buffer.concat(streams.stderr).toString(),
      } });
    });
  });
}
