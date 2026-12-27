# Kiln browser console

Run these commands from `web/` with Node 22.12+ and npm.

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. The shell runs as root inside a single i686 machine with 128 MiB of guest RAM. Try `uname -a`, `cat /proc/cpuinfo` or `echo hi > /tmp/note`. The browser handles CPU emulation using v86 WebAssembly in a dedicated worker. xterm.js displays the Linux serial console. No Docker daemon, server shell, external relay or cross-origin isolation headers are needed. The dev server uses a local WebSocket for hot reload.

`npm ci` downloads the firmware and kernel with embedded root filesystem via `assets.js`. That script checks SHA-256 before writing each file, skips verified copies and copies the Wasm binaries and license notices from installed packages. Run `npm run prepare` manually if lifecycle scripts were disabled. Internet access is needed for initial setup. To build the self-contained static app and ES module, run `npm run build` and serve the entire `dist/` directory over HTTP, e.g. with `npm run preview`. Vite reports that Node-only imports in v86 were externalized. The browser code paths run without those modules.

## Checkpoints

**Save** stores one live VM checkpoint in this browser's IndexedDB, scoped to this origin (including the port) and emulator version. Wait for your command to finish and the prompt to return before saving. The saved date appears after the database transaction completes. A newly booted guest needs about 51 MiB of storage in our Chrome test. More active guests may need more.

Reloading or starting creates a fresh VM. **Restore** loads the stored state on demand. The console asks before replacing a running machine, overwriting the checkpoint, stopping or restarting. Terminal scrollback is separate. Press Enter at an idle shell after restore to redraw its prompt. **Forget** deletes the checkpoint while leaving a running VM alone. When multiple tabs edit the same checkpoint, stale writes are rejected. Reload to see the newer timestamp.

Use a trusted, dedicated origin. The checkpoint includes guest memory and files, potentially secrets, and is readable by other scripts on that origin. There is no import from remote URLs. Storage restrictions can disable these controls. Clearing site data or browser eviction can delete the checkpoint. Keep important files elsewhere.

## JavaScript

From a module on the same origin as the build, with the page next to `kernel.js`:

```js
import { createKernel } from './kernel.js'

const decoder = new TextDecoder()
const vm = await createKernel({
  onOutput(bytes) { console.log(decoder.decode(bytes, {stream: true})) }
})
const unsubscribe = vm.onOutput(bytes => console.log(bytes.length))
await vm.write('uname -a\r')
unsubscribe() // stops the second listener
// When done interacting with the running machine:
const snapshot = await vm.snapshot()
await vm.stop()
console.log(await vm.exited) // {kind: 'halt', code: 0}
const resumed = await createKernel({snapshot, onOutput: bytes => console.log(bytes)})
await resumed.write('\r')
await resumed.stop()
```

- The initial `onOutput` option receives boot output. Additional subscriptions see future bytes. A cold boot resolves after the pinned image's shell prompt arrives. Set `timeout` in milliseconds (default 45000) and `assetBase` for the guest directory (default `./guest/` relative to the document).
- `write` accepts a UTF-8 string or `Uint8Array`. It queues bytes for the serial port. Wait for console output to confirm command completion before snapshotting or stopping. This console has one combined output stream. The serial line may drop very large pastes.
- `snapshot()` returns an in-memory v86 ArrayBuffer. Use only trusted snapshots from the same build. They may contain sensitive guest memory. Restore resumes the CPU and guest filesystem. Terminal history belongs to the UI and is excluded.
- `stop()` terminates the worker immediately and is idempotent. `exited` reports host-side shutdown or failure (`{kind: 'error', code: 1}`). The guest init process respawns its shell on `exit`. Use Stop to dispose of the VM. Browser sessions have no automatic persistence.
- The browser target has a fixed image and no host mounts, package provisioning, network relay, structured command API or Docker integration. The upstream guest login banner mentions network and file transfers. These are unavailable here. Terminal dimensions are sent via `stty` at startup. After resizing, adjust those manually if a full-screen program needs it.

## Verification

`npm test` builds the production bundle, starts a loopback server on a free port and runs headless Chrome. On macOS it uses Google Chrome if installed. Otherwise install Chromium once with `npx playwright install chromium`. The checks cover root login, keyboard input, a shell pipeline of file operations and arithmetic, quick commands, fresh mobile restart, same-origin requests, local save across reload, cancelled replacement, restore, deletion, SDK byte I/O, lifecycle and restoring a file from a live snapshot.

## Third-party components

This source tree excludes generated bundles and downloaded guest binaries. Exact npm versions and integrity hashes are in `package-lock.json`. The firmware URLs and guest image digest are in `assets.js`.

- [v86](https://github.com/copy/v86/tree/02983ca) is BSD-2-Clause, with additional components listed in its README. [xterm.js and the fit addon](https://github.com/xtermjs/xterm.js) are MIT. Their package license files are copied into `guest/`.
- SeaBIOS and its VGA firmware are downloaded from the [v86 firmware directory](https://github.com/copy/v86/tree/02983ca/bios). See [SeaBIOS](https://www.seabios.org/) for source and LGPL terms.
- [The v86 Buildroot image](https://i.copy.sh/buildroot-bzimage68.bin) boots Linux 6.8.12 (GPL-2.0-only) with Buildroot 2024.05.2 userspace. Userspace components have individual licenses, including BusyBox under GPLv2. This setup does not collect corresponding sources or a complete userspace license inventory. Before redistributing the generated image or hosting the built app for others, obtain the matching sources, notices and distribution permissions for the exact binaries.
