# Kiln browser console

Linux runs directly as a WebAssembly module. Lowland handles shared memory, CPU workers, virtio entropy and console I/O. The guest boots a BusyBox initramfs. Its shell and programs are built for the Linux Wasm ABI. ARM64 executables are unsupported.

## Build and run

Use Node 22.22.3+, npm and a recent browser with cross-origin isolation and shared WebAssembly memory. From the repository root, prepare the host source, kernel and initramfs once using Git, Docker and the build scripts. The first three commands can be skipped if these artifacts already exist.

```sh
bash kernel/host.sh
bash kernel/build.sh
sh userspace/build.sh
cd web
npm ci
npm run dev
```

Open the loopback URL printed by Vite. Run `uname -m`, `cat /proc/version`, `ps` or `echo hi > /tmp/note`. Scroll up for early kernel messages. Use Stop to close the machine or Restart for a fresh shell. All guest files are ephemeral. A reload discards the running session. The development server has file watching disabled. Restart it after changing code.

`npm ci` prepares the JavaScript host from `build/wasm-distro`. Both `npm run dev` and `npm run build` regenerate the host and copy the prebuilt `build/vmlinux.wasm` and `build/init.cpio` into `web/public/guest/`. For production run `npm run build` and serve all of `dist/`, for example with `npm run preview`. Use a secure context (HTTPS or loopback), serve Wasm as `application/wasm`, and send both headers:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

After provisioning, the browser loads resources from the same origin. There is no remote execution service or guest network interface. Each session uses one virtual CPU and one resizable hvc0 console. The kernel reports no kernel memory protection on this architecture. Use trusted guest code.

## Browser JavaScript

From a module on a page next to the built `kernel.js` and `guest/` directory:

```js
import { createKernel } from './kernel.js'

const decoder = new TextDecoder()
const vm = await createKernel({
  onOutput(bytes) { console.log(decoder.decode(bytes, {stream: true})) }
})
const unsubscribe = vm.onOutput(bytes => console.log(bytes.length))
vm.resize(100, 32)
await vm.write('uname -a\r')
console.log(vm.stats())
// After the guest has finished the command:
unsubscribe()
await vm.stop()
console.log(await vm.exited)
```

- The initial output handler receives kernel boot logs. Additional subscriptions see subsequent byte chunks. `createKernel` waits for the shell prompt. The default shell startup timeout is 45,000 ms.
- `write` accepts strings or Uint8Array input and queues bytes. Observe output for completion. The terminal merges stdout and stderr. `stats()` reports elapsed time, byte counts and allocated Wasm memory.
- `stop()` closes devices and workers. `exited` resolves once with a result containing `kind` (halt or error) and `code`. Sessions have no live checkpoint, disk persistence, host mounts or structured exec API.

## Tests and sources

Run `npm test` here to build and test on an ephemeral loopback port. Tests use Google Chrome if installed on macOS. Otherwise run `npx playwright install chromium` once. They check actual Linux boot logs, guest architecture, shell arithmetic, file operations, command buttons, desktop and mobile sessions, same-origin requests, lifecycle, byte subscriptions and tty dimensions.

- [Lowland machine sources](https://github.com/tombl/distro/tree/2d78b2e2e68d6eaf2b3ebfd138e242bfec2a7edd/packages/lowland) use the MIT license for JavaScript and TypeScript. `assets.js` copies the sources to the ignored `.lowland/` tree, compiles the trap helper via WABT, points worker imports at TypeScript, resolves the kernel in the local guest directory and allows an optional maximum shared-memory page count. Upstream files remain unchanged.
- [xterm.js and its fit addon](https://github.com/xtermjs/xterm.js) use the MIT license. The generated guest directory includes their license notices and Lowland's.
- [Linux](https://github.com/tombl/linux) and BusyBox have separate GPLv2 obligations. See the repository's kernel and userspace recipes for source and artifact pins. Before redistributing a built site, supply the complete corresponding sources and licensing materials for the exact guest binaries. The generated files are excluded from version control.
