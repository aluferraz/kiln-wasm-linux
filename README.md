# Kiln · Linux compiled to WebAssembly

The browser and default command line boot **Linux 7.1.5-kiln** from the same `vmlinux.wasm`. Clang compiles the kernel for wasm32 and wasm-ld links it. The browser runs the resulting kernel directly, without an x86 CPU emulator. BusyBox is a prebuilt Linux Wasm program. The port uses NOMMU and cannot run unmodified ARM64 binaries.

## Build and boot

Use a Linux or macOS machine with Git, curl, shasum, Docker, Node 22.22.3+ and npm. For an initial build allow several GB of free storage and network access. The build containers supply the compiler and filesystem tools. The finished application runs without Docker.

```sh
npm run setup
npm run serve
```

Open http://127.0.0.1:4173/ in a recent Chrome browser. For remote clients use HTTPS with the two isolation headers supplied by serve.mjs. The static server serves web/dist only. The kernel, terminal and filesystem run in the browser. Close the tab or click Stop to dispose of the guest. Restart creates a fresh root filesystem. Unsaved data disappears. Stop the server with Ctrl-C.

To recompile the kernel only, run `npm run kernel && npm run build`. To inspect the compiler, kernel version and architecture from a shell, run the following.

```sh
uname -a
cat /proc/version
cat /proc/meminfo
```

## Command line

```sh
npm start
node cli.mjs --run 'uname -m'
node cli.mjs --mem 128 --cwd /tmp --run 'pwd; echo hello > value; cat value'
node cli.mjs --timeout 5 --run 'sleep 60'
```

The CLI uses Node as the Wasm host. No server or container is needed after setup. Ctrl-] exits. The default distribution is offline BusyBox with root access inside the guest. Only --distro none is available. For additional flags see `node cli.mjs --help`.

```js
import {createKernel, readGuestFile, writeGuestFile} from './index.mjs'
const vm = await createKernel({tty:false})
try {
  await writeGuestFile(vm, '/tmp/data', '41')
  const r = await vm.exec('sh', ['-c','expr "$(cat /tmp/data)" + 1'])
  console.log(r.stdout, await readGuestFile(vm, '/tmp/data'))
} finally {
  await vm.stop()
}
```

In console mode use write, onOutput, resize, stats, exited and stop. With tty false, exec queues commands on one private console, with separate binary output and error buffers. This API assumes trusted commands. The browser provides a console API described in [web/README.md](web/README.md).

## Verification

```sh
node kernel/check.mjs
npm test
npm run bench
npm run warm
```

Install Chromium once with `cd web && npx playwright install chromium` if Chrome is unavailable on macOS or if testing on Linux. With the server running, `node tools/browser-smoke.mjs` checks the actual downloaded kernel hash against the local compilation and tests a live guest. Set KILN_URL to the full remote URL for remote checks and RUNS to repeat.

The previous ARM64 Docker implementation is archived separately under container/. It is excluded from the default build, runtime and tests. Prior measurements in evidence/ refer to that version unless explicitly labeled Wasm.

[Architecture](ARCHITECTURE.md) · [Benchmarks](BENCHMARK_RESULTS.md) · [Compatibility](COMPATIBILITY_MATRIX.md) · [Provenance](PROVENANCE.md) · [Limitations](BLOCKERS.md)
