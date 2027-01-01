# Kiln Linux on Wasmtime

This Unix executable boots the checkout's actual wasm32 Linux kernel in a
fresh Wasmtime process. Rust supplies the machine ABI, worker scheduling,
userspace linking, ARM64 block compiler, virtio console, block devices and
vsock. Linux handles process management, files and syscalls. It runs the
Wasm BusyBox shell directly. The guest's binfmt_misc registration launches
the matching AArch64 translator for ELF applications.

## Running

Use a trusted built checkout and Rust 1.95 or later. Run from the repo
root. The build uses the locked dependencies and shares the download cache
with the Rust probe. Runtime inputs are local, with no guest network device.

```sh
server/wasm-host/build.sh
host=build/wasm-host/target/release/kiln-wasm-host
"$host"
"$host" build/init.cpio
"$host" build/kiln.cpio --disk build/workstation.erofs \
  --disk build/nix/packages.erofs --append kiln.distro=kiln-agent --append kiln.nix=1
```

The first command after the build boots the small Kiln initramfs. The
second boots the full fixture archive. At the prompt try
`KILN_JIT_STATS=1 /opt/arm64/hot`. The third command boots the workstation
with the Nix store. Send lines to stdin after the `kiln# ` prompt and use
`exit` to shut down. Early kernel diagnostics go to stderr, hvc0 to stdout.
Closing stdin alone leaves the guest running.

* The default kernel is `web/public/guest/vmlinux.wasm`, with one vCPU.
  Use `--mem 2048` for browser workloads. The default is 512 MiB.
* Repeated `--disk PATH` arguments supply read-only images in order.
  `--data PATH` adds a private writable ext4 disk before those images and
  enables persistent storage. A new disk requires `build/data.img.gz`.
* `--append ARG` adds a kernel command-line argument. Replace
  `kiln.distro=kiln-agent` with `kiln.distro=kiln-desktop` to start Xvfb,
  bspwm, the panel and xterm. Display output requires a scanout listener.
* Set `KILN_DISPLAY_SOCKET` and `KILN_INPUT_SOCKET` to private Unix socket
  listeners before launch. The guest connects through virtio-vsock ports
  4291 for BGRX screen updates and 4290 for input. Use `--append kiln.sessions=1`
  and `KILN_SESSIONS_SOCKET` to expose the Linux process supervisor on a
  private local path. Access grants root-level guest command execution.
  See [VSOCK.md](VSOCK.md) for the wire formats and flow control.
* Wasmtime reuses compiled modules from a private owner-only directory
  under `build/wasm-host/cache`. Set `KILN_WASM_CACHE=off` to disable it,
  or `KILN_WASM_CACHE_STATS=1` for cache diagnostics. Only point it at a
  trusted location. On a kernel cache miss the process compiles once,
  then re-executes itself before opening a private disk or booting Linux.
  This releases compiler allocations while keeping the PID and pipes.
  Cache-disabled runs skip this step. Each boot creates fresh guest memory,
  workers and devices.

## Integration checks

Run these after building. The Python harnesses drive the compiled executable.

```sh
python3 server/wasm-host/smoke.py base arm64 desktop
python3 server/wasm-host/vsock-test.py
python3 server/wasm-host/data-test.py
python3 server/wasm-host/apps-test.py
```

The base check uses only the small initramfs and kernel. ARM64 checks use
`build/init.cpio` for the complete hot loop, dynamic BusyBox, fork, shared
mappings, signal, threading and page remapping tests. The desktop and vsock
checks require the workstation and Nix EROFS images. The application test
uses the offline workstation built by `server/build-image.sh`. It starts
the packaged Chromium wrapper and Qwen driver inside Linux, checks an X11
screenshot and verifies text delivery via the local page's window title.
It saves the before and after screenshots to `build/wasm-host/guest.png`
and `build/wasm-host/guest-after.png`.

## Scope

The main Wasmtime instance runs boot and device callbacks. Each kernel
task has a thread and store sharing the kernel memory and compiled module.
Linux COPY creates a snapshot of one process's current user memory. SHARE
reuses the parent's user memory. EXEC prepares a successor and waits for
handoff before reentering Linux on the transferred kernel stack.

Within one VM the workers reuse compiled code for the 32 block lengths
and up to four recent userspace executables (maximum 4 MiB per cached
image, full byte comparison). Their instances and bindings are private.
The compiler follows the cold-block ABI from `arm64/jit.c` and
`web/recompiler.js`. It generates straight-line, unrolled Wasm templates
for lengths 1 through 32, links directly to the translator's selected
intrinsics and installs the resulting functions into the instance table.
The translator enforces page generations and budgets. Repeated execution
stays inside Wasm. The browser's separate optimizing tier is absent here.
Blocks with the same sequence of operation helpers share a compiled body.
Each dispatch slot has a private operand row, recycled only after the
translator evicts that slot. A store retains instances for distinct
helper sequences until teardown.
Large processes can consume substantial host memory and hit a per-store
limit of 1,048,576 instances or 128 MiB of private operand rows per
translator. Guest RAM size does not cap host memory.

Use trusted workloads. There is no hardware acceleration or guest
network interface. The packaged Chromium launcher is an offline,
single-process test configuration. This executable has no VM checkpoint
restore and uses the process boundary for machine teardown.
