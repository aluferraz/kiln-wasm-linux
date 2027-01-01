# Kiln · Linux on WebAssembly

## Multithreaded OpenCode snapshots

[Capture and restore the running Kiln host](server/checkpoint/live/README.md)
on a compatible Linux server. The publisher exits before users arrive.
Each restore gets a new container, private guest memory, and an independent
OpenCode database. See [timings and memory](evidence/opencode-restore/).

## Python snapshots

[Publish initialized Python](server/checkpoint/apps/README.md) and
restore it in a fresh Wasm Linux guest with zero reserved workers.
[Concurrency and memory measurements](evidence/app-snapshot/python.json)
include service startup, first request and 1, 2 and 4 concurrent users.

## Per-request Linux

[Run a function in a fresh Wasm guest](server/TASKS.md) with private
user state, a shared NixOS package store and a bounded Rust worker pool.
The same bundle can start an [interactive systemd console](userspace/nixos/SYSTEM.md).

## Rust server

[Run the Rust server](server/README.md) for an isolated Wasmtime Linux
desktop or console per user. It supports frozen ready machines, a
shared [Nix package disk](userspace/nix/README.md), private ext4 files,
WebRTC viewing and manual takeover. [Chromium with Qwen and user input](evidence/rust-server/chromium/manual.png)
was tested on a private tailnet. Chromium is restricted to local content.
[Benchmarks](BENCHMARK_RESULTS.md) include separate cold and warm runs.

**[Run Kiln on a server](server/README.md)** with Rust, Wasmtime, a
prebooted machine per user, WebRTC and guest Qwen control. The
[desktop](evidence/rust-server/desktop/manual.png) and
[Chromium check](evidence/rust-server/chromium/manual.png) ran on the
same WebAssembly Linux kernel. [Nix packages](userspace/nix/README.md)
load from an additional immutable volume. The server runtime is independent
of Node. Interactive Chromium is limited to offline content.

See [static hosting and direct console access](STATIC.md) for the Pages build, Chrome IWA and Android package.

Kiln runs Linux 7.1.5 directly as a Wasm module. The same kernel boots in the browser and in the Node SDK. The ARM64 runtime **JIT-compiles every executed block**, including cold code. There is no ARM64 interpreter fallback. Linux handles scheduling, file systems, virtual memory and networking. See [execution details](arm64/README.md).

| Profile | Userspace | CLI |
|---|---|---|
| [Kiln OS · Desktop](userspace/kiln/README.md) | Tiled Alpine X11, WebGPU or WebGL 2 composition and an adaptable phone layout | Open `/?distro=kiln-desktop` |
| [Kiln OS · Agent](userspace/kiln/README.md) | Development console, Git, Python, Node.js, GCC, Neovim, experiment with OpenCode 2.7.0 | Open `/?distro=kiln-agent` or run `node cli.mjs --distro kiln-agent` |
| Base | Wasm BusyBox, Lua, jq, make, curl, apk | `npm start` |
| Dev | Wasm Python, Git, OpenSSL and ncurses | `node cli.mjs --profile dev` |
| Alpine 3.24 | Alpine ARM64, musl and ash | `node cli.mjs --distro alpine` |
| Alpine + Node | ARM64 Node, Python, OpenSSL, Git and htop | `node cli.mjs --distro toolbox` |
| Debian 13 | ARM64 glibc and dash | `node cli.mjs --distro debian` |
| Ubuntu 26.10 | ARM64 Ubuntu with optional systemd | `node cli.mjs --distro ubuntu --systemd` |
| [Ubuntu Touch](userspace/touch/README.md) | Ubuntu 26.10 ARM64 with the Lomiri phone shell, Mir, Qt 5 and Suru icons | Open `/?distro=ubuntu-touch` |
| [Ubuntu Touch · Lomiri](userspace/touch/README.md) | Ubuntu 26.10 ARM64 phone UI with Mir, Calculator, Files, Terminal and Settings | Open `/?distro=ubuntu-touch` |
| [Ubuntu Desktop ISO](userspace/canonical/README.md) | Canonical 26.10 ARM64 files, experimental GNOME Wayland and GTK WebGL 2, severe latency | Open `/?distro=ubuntu-iso` for automatic verified downloads or add `&gdm=1` for [GDM](userspace/gdm/README.md) |
| [Ubuntu Desktop](userspace/ubuntu-gui/README.md) | Ubuntu 26.10 desktop packages with a JWM session | Open `/?distro=ubuntu-gui` |
| Debian X11 | Xvfb, twm, xterm and xclock | Select Debian X11 in the browser |

## Kiln OS

Desktop and Agent both open `/root/work` and share a dedicated 1 GiB
browser disk. Select either mode from the profile menu. The [guide](userspace/kiln/README.md)
covers shortcuts, the toolchain and provider setup. The original ARM64
OpenCode client can take several minutes to show its first prompt.
[Mac desktop](evidence/kiln-os/mac/page.png) · [Android desktop](evidence/kiln-os/android/page.png) · [OpenCode commands](evidence/kiln-os/opencode-commands.png)

## Run

With a prepared workspace, run `npm run serve` and open http://127.0.0.1:4173/. On a fresh checkout run `npm run setup` first. Building requires macOS or Linux, Git, curl, shasum, Node 22.22.3+, npm and Docker capable of running linux/arm64 images. The kernel, CPU runtime, graphics libraries and disk images are built locally. Docker is not involved in running the built VM. Allow several GB for images and build caches.

The browser starts with **Browser Fetch**, including on plain [static hosting](STATIC.md). Linux HTTP requests go directly to HTTPS sites that permit browser reads. Ubuntu Touch includes a [signed APT mirror and curl adapter](userspace/touch/README.md#install-packages). Use `?net=0` for offline operation. The browser needs HTTPS away from loopback and cross-origin isolation. It uses half the reported logical CPUs, rounded down and clamped to 1–8 (1–2 for Touch and the Ubuntu ISO), or two when unavailable. Use `?cpus=4` to override this. See [network configuration](network/README.md) for the separate Node transports and installed console apps.

Switch between nine Linux shells with Alt+1 through Alt+9. Open **Apps** with ⌘K or Ctrl+Shift+O. Programs run in the active shell, so return to a prompt before using it. The browser uses a local 128 MiB ext4 image with writable overlays. Export backups. To recover, select **Devices → Recovery boot** and restart. In recovery the saved disk is available at /data. Changing profile, restarting or leaving the page stops running processes.

## Try these guest commands

```sh
uname -a
cat /proc/version
webgpu info
webgpu demo
webgpu fb
```

In Base or Dev try `gl-demo`, `vk-demo 37` and `va-demo`. On Alpine append `-arm64` to the program name, on Debian or Ubuntu append `-gnu`. See [GPU APIs](graphics/README.md), [graphics commands](web/GRAPHICS.md), [the X11 desktop](userspace/desktop/README.md) and [browser devices](web/README.md).

## CLI and SDK

```sh
node cli.mjs --distro ubuntu --run 'cat /etc/os-release'
node cli.mjs --data ./work.img --cpus 2 --run 'echo hello > /root/note'
node cli.mjs --data ./work.img --run 'cat /root/note'
node cli.mjs --distro alpine --net --run '/run/curl -fsS https://example.com/'
node cli.mjs --profile dev --run 'python3 -c "print(sum(range(100)))"'
```

```js
import {createKernel, MemoryFs} from './index.mjs'
const files = new MemoryFs()
const vm = await createKernel({mounts:{'/mnt/result':files}})
try {
  await vm.exec('sh', ['-c','echo hello > /mnt/result/note'])
  console.log(files.readText('/note'))
  const child = await vm.spawn('cat', [], {pty:false})
  const output = new Response(child.stdout).text()
  const errors = new Response(child.stderr).text()
  await new Response('from Linux').body.pipeTo(child.stdin)
  console.log(await output, await errors, await child.ended)
} finally {
  await vm.stop()
}
```

See [CLI options](CLI.md), [9P memory shares](network/9p.md), [process sessions](sessions/README.md) and [browser API](web/README.md). Treat guests and mounted directories as trusted. Large programs can start slowly. API subsets and compatibility gaps are detailed in [BLOCKERS.md](BLOCKERS.md).

## Verify

```sh
npm test
npm run test:mmu
npm run test:network
npm run test:systemd
npm run test:desktop
npm run test:io
REQUIRE_HARDWARE=1 npm run test:gpu
node tools/jit-verify.mjs
npm run bench
```

Use recent Chrome on macOS or install Chromium with `cd web && npx playwright install chromium`. Hardware tests use synthetic peripheral fixtures. The GPU test uses an actual adapter and can reject software fallback. Systemd and large desktop workloads may take minutes. Set KILN_URL for the deployed browser smoke and network checks.

[Architecture](ARCHITECTURE.md) · [Performance](BENCHMARK_RESULTS.md) · [Compatibility](COMPATIBILITY_MATRIX.md) · [Provenance](PROVENANCE.md)

For Linux task scheduling, JIT, GTK and compositor timing, see [profiling Kiln](PROFILING.md) and the [interactive desktop report](evidence/ubuntu-iso/trace/reports/fastprofile.html). Download and open the report locally to use its phase controls.
