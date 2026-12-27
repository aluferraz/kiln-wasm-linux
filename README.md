# Kiln · Linux on WebAssembly

Kiln boots Linux 7.1.5-kiln compiled for wasm32. The browser downloads a Wasm kernel and runs it on the client. Linux handles scheduling, virtual memory, filesystems, system calls and virtio devices. The default CLI uses the same kernel. Docker supplies build tools and distribution filesystems only.

| Profile | Programs | How to start in the CLI |
|---|---|---|
| Base | Linux Wasm BusyBox, Lua, jq, make, curl and apk | `npm start` |
| Dev | Base with Python 3, Git, OpenSSL and ncurses | `node cli.mjs --profile dev` |
| Alpine ARM64 | Alpine 3.22 ARM64 filesystem, musl and ash | `node cli.mjs --distro alpine` |
| Debian ARM64 | Debian 12 slim ARM64 filesystem, glibc and dash | `node cli.mjs --distro debian` |

The kernel runs directly as Wasm in every profile. The ARM64 profiles interpret userspace instructions and translate Linux ABI structures. They run real ELF binaries with a subset of the ARM64 Linux ABI. Some Linux applications require unsupported syscalls, signal handling, threads, shared mappings or graphics APIs. Use trusted workloads.

## Build and run

Use macOS or Linux with Git, curl, shasum, Node 22.22.3+, npm and Docker capable of running linux/arm64 images. The build was run on Apple silicon. ARM64 execution on x86 requires a configured builder. Initial setup needs network access, several GB of temporary disk and a working C compiler for native tests.

```sh
npm run setup
npm run serve
```

Open http://127.0.0.1:4173/ with a recent Chrome browser. Select a profile and CPU count in the console. The browser uses a local 128 MiB ext4 disk in IndexedDB. Export important files before changing browser profiles, clearing site storage or importing another image. The Base and Dev profiles share writable system overlays. Alpine and Debian have separate writable layers. Stop terminates processes and releases the disk lock. The server shuts down with Ctrl-C.

## Try it in the browser

```sh
uname -a
cat /proc/version
webgpu info
webgpu matmul
webgpu demo
webgpu fb
```

The WebGPU client exchanges bounded compute and rendering requests over a Linux virtual socket. The fb command instead writes a pattern through Linux DRM and /dev/fb0. The browser presents that framebuffer through WebGPU. Hardware availability depends on the client. See the [graphics protocol and examples](web/GRAPHICS.md).

Try `/opt/arm64/mmcheck` in Base to exercise 6 MiB of ARM64 allocations, eviction, memory protection and fork isolation. Try `python3 --version` in Dev. The Alpine and Debian shells report aarch64. Base and Dev report wasm. Base and Dev support the signed Lowland package repository in the web UI. External network access is restricted.

## CLI and SDK

```sh
node cli.mjs --distro debian --run 'cat /etc/os-release; uname -m'
node cli.mjs --data ./work.img --cpus 2 --run 'echo hello > /root/note'
node cli.mjs --data ./work.img --run 'cat /root/note'
node cli.mjs --profile dev --run 'python3 -c "print(sum(range(100)))"'
```

```js
import {createKernel, readGuestFile, writeGuestFile} from './index.mjs'
const vm = await createKernel({tty:false})
try {
  await writeGuestFile(vm, '/tmp/value', '41')
  console.log(await vm.exec('sh', ['-c', 'expr "$(cat /tmp/value)" + 1']))
  console.log(await readGuestFile(vm, '/tmp/value'))
} finally {
  await vm.stop()
}
```

Node supplies a Wasm host for CLI use. No Docker daemon is needed to run the built system. For the browser the HTTP server only sends static assets. Remote access requires HTTPS and cross-origin isolation. See [CLI options](CLI.md), [browser integration](web/README.md) and [ARM64 details](arm64/README.md).

## Verification

```sh
npm test
npm run test:mmu
npm run test:network
REQUIRE_HARDWARE=1 npm run test:gpu
npm run bench
```

The browser tests use Chrome on macOS or Chromium installed via `cd web && npx playwright install chromium`. The network test reaches the signed package index. The MMU test uses the local kernel builder to compile an independent guest test. With the server running, `node tools/browser-smoke.mjs` checks the actual downloaded kernel and `node tools/live-profiles.mjs` exercises profile switching and persistent reboot. Set KILN_URL to test a private deployment. Test browser contexts have private disposable storage.

[Architecture](ARCHITECTURE.md) · [Performance](BENCHMARK_RESULTS.md) · [Compatibility](COMPATIBILITY_MATRIX.md) · [Provenance](PROVENANCE.md) · [Open issues](BLOCKERS.md)
