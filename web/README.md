# Kiln browser console

Linux runs directly as a WebAssembly module. Lowland provides shared memory, CPU workers and virtio devices. The guest boots a Linux Wasm initramfs and exposes an interactive BusyBox shell on hvc0.

## Build and run

Use Node 22.22.3+, npm and recent Chrome. The initial build also needs Docker, Git, curl and shasum. Run the repository setup from the project root to compile the kernel and prepare all seven profiles, the blank disk and the Lowland sources.

```sh
npm run setup
npm run serve
```

Open the loopback URL printed by the server. Try `uname -m`, `cat /proc/version`, `df -h /data` or `echo hi > /root/note`. Scroll up for early kernel messages. To change CPU count or switch profiles, use the selectors. The change restarts the guest after confirmation. Base includes BusyBox, make, Lua and jq. Dev loads a larger archive (about 54 MiB) with Python and Git. Allow at least 1 GiB of guest memory for Dev.

For development, run `npm run dev` from `web/` after setup. File watching is disabled. Restart the development server after changing code. The build and dev scripts copy `vmlinux.wasm`, `init.cpio`, `dev.cpio`, `data.img.gz` and the read-only EROFS distribution images from the repository's `build/` directory into `web/public/guest/`.

For static hosting serve all of `web/dist/` over HTTPS or loopback. Serve Wasm as `application/wasm`. The disk template can be served as a raw gzip file or with gzip content encoding. Send both isolation headers:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

**Browser Fetch** is the default in both the UI and browser SDK. It reaches CORS-enabled HTTPS endpoints on port 443 from static and hosted builds. [Ubuntu Touch](../userspace/touch/README.md#install-packages) supports signed APT installs and curl. Switch to Offline or use `?net=0` to disconnect. Packages restricts Base/Dev to HTTPS GET and HEAD against the Lowland Wasm package index and APKs at `assets.low.land`. The kernel reports no kernel memory protection on this architecture. Use trusted guest code.

## Distribution and graphics support

Alpine and Debian use ARM64 ELF programs, translated in userspace on the same directly compiled kernel. Each read-only EROFS image downloads when selected. Only Base and Dev can install packages from Lowland. The UI attaches the browser graphics bridge and virtio-gpu scanout. Try `webgpu info`, `webgpu demo` and `webgpu fb`. See [WebGPU commands](GRAPHICS.md).

## Running programs and connecting devices

Open **Apps** to launch GL, Vulkan, WebGPU and video checks at a guest shell prompt. Use Alt+1 through Alt+9 for separate terminals. Debian X11 opens a graphical screen with xterm, a window manager and a clock. Click the screen to direct keyboard and pointer input to X11. In Ubuntu, turn on systemd under Devices and restart to boot PID 1 with a local administrative console. Allow several minutes.

**Devices** controls output audio, microphone, camera, Web Serial, Web Bluetooth and WebUSB. All hardware connections require an explicit action. Only grant access to a trusted guest. Sound uses ALSA and /dev/dsp. The graphics canvas sends keyboard, mouse and touch records to evdev. Web Serial appears on /dev/hvc9 and uses 115200 baud. Bluetooth LE exposes allowed GATT services, including writes, to the guest. Only one browser-selected device is connected at a time per adapter. Stop the guest to release devices.

[Graphics and video](../graphics/README.md) · [V4L2 camera](../kernel/camera.md) · [USB bridge](../usb/README.md) · [Network](../network/README.md) · [Process API](../sessions/README.md)

The UI uses half of navigator.hardwareConcurrency, rounded down with a minimum of one and maximum of eight, or two when unknown. The page accepts `?distro=ubuntu-gui`, `?distro=desktop`, `?distro=ubuntu&systemd=1`, `?cpus=2`, `?mem=1024`, `?data=0`, `?safe=1` and `?distro=ubuntu-touch`. ARM64 compilation is always enabled. There is no interpreter switch.

## Storage

The UI uses a **128 MiB ext4 disk** in IndexedDB per browser origin, including the port. A Web Lock permits one writer. Stop a running machine before opening the disk elsewhere. A different port, host or browser profile has a separate disk.

- Files under `/root`, `/home` and `/data` survive restarts. The guest also uses OverlayFS for system directories including `/usr`, `/etc` and `/var`. Base and Dev share these writable overlays. Alpine and Debian each have an independent writable layer on the same disk. Installed packages and configuration changes can conflict across profiles. Export a backup before switching a customized system.
- Running processes, terminal history and `/tmp` disappear at shutdown. The synchronous guest mount and journaled filesystem support recovery. Wait for the shell prompt after `sync` before stopping or exporting, particularly when applications buffer writes. Sudden shutdown can lose in-flight data.
- **Export** downloads a raw disk image. **Import** replaces the disk after confirmation. Only use trusted images. The importer validates length and basic ext4 header fields. It cannot guarantee a mountable or safe filesystem. **Reset disk** deletes local files for all profiles.
- Browser eviction or clearing site data can remove the disk. Export important data separately. Full disk images contain private files and may include unused blocks with old content.

## Browser JavaScript

From a module on a page next to the built `kernel.js` and `guest/` directory:

```js
import { createKernel } from './kernel.js'

const decoder = new TextDecoder()
const vm = await createKernel({
  profile: 'base',
  storage: 'persistent',
  cpus: 1,
  onOutput(bytes) { console.log(decoder.decode(bytes, {stream: true})) }
})
const unsubscribe = vm.onOutput(bytes => console.log(bytes.length))
vm.resize(100, 32)
await vm.write('uname -a\r')
console.log(vm.stats())
// After the guest finishes the command:
unsubscribe()
await vm.sync()
await vm.stop()
console.log(await vm.exited)
```

- `createKernel` waits for the shell prompt. The initial output handler receives boot logs. Additional subscriptions see subsequent bytes. The default shell startup timeout is 45,000 ms. CPU count ranges from 1 through 8. Profiles are `base`, `dev`, `alpine` and `debian`. The default is `network: 'fetch'`. Use `network: false` to disconnect or `network: 'packages'` to restrict Base/Dev to the package repository.
- The SDK defaults to `storage: false` (no block device). Use `'memory'` for a temporary ext4 disk or `'persistent'` for the same disk as the UI.
- `write` queues a UTF-8 string or Uint8Array for the tty. Observe the combined output stream for command completion. `stats()` reports elapsed time, byte counts and allocated kernel memory.
- `vm.sync()` waits for outstanding device writes. It sends no shell input. `vm.exportDisk()` returns a Uint8Array. These operations cannot force applications to flush user-space buffers. The named exports `exportDisk()`, `importDisk(bytes)` and `resetDisk()` access the persistent disk while stopped. There is no live CPU checkpoint.
- `stop()` closes devices and workers. `exited` resolves once with a result containing `kind` (halt or error) and `code`.

## Tests and sources

Run `npm test` and `node storage.test.js` from `web/`. Tests use Google Chrome if installed on macOS. Otherwise run `npx playwright install chromium` once. Tests boot Linux in Chrome, inspect the architecture and tty size, run shell commands, change profiles and CPU count, and exercise disk export, reset, import, writer exclusion and recovery after tab closure.

- [Lowland machine sources](https://github.com/tombl/distro/tree/2d78b2e2e68d6eaf2b3ebfd138e242bfec2a7edd/packages/lowland) use the MIT license for JavaScript and TypeScript. `assets.js` copies sources to the ignored `.lowland/` tree, compiles the trap helper via WABT, points worker imports at TypeScript, resolves the kernel in the guest directory and allows an optional shared-memory page limit.
- [xterm.js and its fit addon](https://github.com/xtermjs/xterm.js) use the MIT license. The generated guest directory includes their license notices and Lowland's.
- [Linux](https://github.com/tombl/linux), BusyBox and the other guest packages have separate licenses. See the kernel recipes and [userspace documentation](../userspace/README.md) for artifact sources. Before redistributing a built site, supply corresponding sources and licensing materials for the exact guest binaries. Generated files are excluded from version control.

## Kiln OS profiles

Use `profile: 'kiln-agent'` or `profile: 'kiln-desktop'`. With persistent
storage the two profiles share a new 1 GiB sparse IndexedDB disk, independent
of the original disk. Supply the profile to `diskSizeFor(profile)`,
`exportDisk(profile)`, `resetDisk(profile)` and `importDisk(file, profile)`.
Kiln OS exports are Blobs. Use a File for an import to stream the image.
The page requests a 480 × 640 seat on narrow screens and 1024 × 640 on
wider screens. This choice is made at boot. See [Kiln OS](../userspace/kiln/README.md).

Use `KILN_URL=... node tools/kiln-desktop-bench.mjs` for the Mac
WebGPU visual latency test, or `KILN_URL=... node tools/opencode-browser.mjs`
for the long OpenCode cold-start test. The latter types a local draft
without submitting it and blocks external browser traffic. Use a separate
test origin to avoid interfering with other running sessions.
