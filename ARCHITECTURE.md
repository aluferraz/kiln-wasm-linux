# Kernel and host

## Build

kernel/build.sh downloads a SHA-256-checked source archive of the independent tombl/linux Wasm port. A Debian toolchain container runs kernel/compile.sh with the network disabled. Kbuild selects ARCH=wasm, compiles the kernel and drivers with Clang 19, links with wasm-ld, obtains section metadata using WABT, and adds the Linux boot metadata with llvm-objcopy. The resulting build/vmlinux.wasm exports boot, syscall and interrupt entry points. kernel/check.mjs verifies the configuration, compiles the Wasm module in V8 and checks those exports and kernel sections.

userspace/build.sh extracts a pinned Wasm BusyBox executable and its links from a Lowland disk and creates a new initramfs with our PID 1 startup script. The system initializes devtmpfs, proc and sysfs before starting an interactive shell. See [userspace notes](userspace/README.md).

## Runtime

The MIT-licensed Lowland host supplies workers, shared linear memory, console, entropy and device dispatch. One virtual CPU is configured. No instruction-set emulator executes the kernel. Linux handles the system calls of its wasm32 userspace. Each session is independent and ephemeral. The kernel is NOMMU. There is no compatibility layer for ARM64 ELF programs.

The web UI streams hvc0 bytes into xterm.js. A ready shell prompt completes boot. Worker failure or explicit stop ends the session. The static server uses COOP and COEP for shared memory, a document CSP, a host allowlist and a realpath boundary. HTTPS is required outside loopback. The deployed private HTTP listener redirects to a Tailscale HTTPS proxy terminating at the loopback server. HTTP health alone cannot prove a successful guest boot.

The CLI loads the same host library and Wasm binary locally. Structured exec calls use a serialized private shell channel carrying encoded input and output with per-command markers. Redirection into guest temporary files preserves separate byte streams. Exit codes are shell statuses. This is a trusted local execution interface with no hostile-workload guarantee. The host handles command timeouts by disposing of the machine. The root filesystem is memory-backed and has no database or migration step.

The previous container engine remains separately available under container/. No default path depends on its binaries or its kernel.
