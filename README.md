# Kiln

Kiln runs local Linux shells. It has two independent engines. Node launches ARM64 Linux containers through Docker. The browser boots a Buildroot x86 guest in a WebAssembly PC emulator. This is partial behavioral compatibility with unkernel. Neither backend implements its native WebAssembly kernel architecture.

## Browser

Use Node 22.12 or later. Install and build once with access to npm and the pinned firmware and image hosts. For local use only pending the review in [provenance](PROVENANCE.md).

```sh
npm --prefix web ci
npm --prefix web run build
npm run serve
```

Open http://127.0.0.1:4173/ and type a Linux command. Save a checkpoint before leaving if needed. Restore loads that checkpoint and Forget deletes it. Stops and reloads discard unsaved changes. Stop the HTTP process with Ctrl-C. Change the port with PORT. The server uses only loopback. GET /healthz checks the HTTP server. Run `node tools/browser-smoke.mjs` in a second terminal to check a live boot.

## ARM64 CLI and SDK

Use Node 22.12+, Go 1.27.5 (or automatic Go toolchain selection), and a trusted local Linux Docker daemon with ARM64 execution. Tested on Apple silicon with OrbStack. Initial setup fetches the Go dependency and three pinned Linux images. Subsequent launches use local images. The CLI enables bridge networking by default. Use --no-net for offline sessions.

```sh
npm run setup
npm run health
node cli.mjs --no-net --run 'printf "guest "; uname -sm'
node cli.mjs --distro debian --no-net
```

Exit with Ctrl-] or the shell exit command. See [CLI options](CLI.md). Network access, writable mounts and root execution are real. Use only with trusted workloads. Reusing a data directory reopens its Docker container. Its contents are stored by Docker. Do not prune containers holding data.

```js
import { createKernel, readGuestFile, writeGuestFile } from './index.mjs'
const vm = await createKernel({ distro: 'alpine', tty: false })
try {
  await writeGuestFile(vm, '/tmp/value', '41')
  const result = await vm.exec('sh', ['-c', 'expr "$(cat /tmp/value)" + 1'])
  console.log(result.stdout)
  console.log(await readGuestFile(vm, '/tmp/value'))
} finally {
  await vm.stop()
}
```

SDK defaults are BusyBox, offline, 256 MiB and an attached console. Use onOutput, write, resize, exited and stop for the console. The returned unsubscribe function detaches a listener. Use spawn for independent PTYs or pass pty false for Web Streams pipes. Drain output while writing. exec returns separate UTF-8 strings, exitCode and signal. Request encoding 'buffer' for bytes. A signal exit has a null exitCode. Options include cwd, user, env, input, maxBuffer and an AbortSignal named signal. Aborting an active buffered call or overflowing its host capture limit can stop the entire guest. Use stats() to read invocation count, elapsed time and closing state.

## Verification

```sh
npm test
npm run bench
npm run stress
npm --prefix web test
```

The browser test needs Chrome on macOS or Chromium installed via `cd web && npx playwright install chromium`. [Browser API and notices](web/README.md) · [Comparison tools](tools/README.md) · [Results](BENCHMARK_RESULTS.md) · [Compatibility](COMPATIBILITY_MATRIX.md) · [Limitations](BLOCKERS.md) · [Architecture](ARCHITECTURE.md)
