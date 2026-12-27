# AArch64 userspace on Linux Wasm

`bash arm64/build.sh` builds a separate **userspace executable** for the wasm32 Linux ABI. Kbuild does not link the ARM interpreter. Linux binfmt_misc recognizes little-endian AArch64 ELF, preserves argv[0] and launches this executable through /run/kiln-elf. Run `a64 /path/to/elf argument` explicitly or invoke the executable normally.

- The loader checks program headers, maps PT_LOAD segments and resolves an optional PT_INTERP in the current guest root. It constructs the initial stack, auxiliary vector and process arguments.
- The pinned [arm64emu-user](https://github.com/sylirre/arm64emu-user/tree/90fe88ca71794d29eecddc4b8925d68b79a2c342) instruction engine handles EL0 ARM64 instructions. The build omits its diagnostics and host JIT and supplies a local exception bridge and memory callbacks. See core/LICENSE and core/NOTICE. The original interpreter is Apache-2.0. The separately built Linux kernel communicates through system calls.
- Sparse four-level software translation converts 48-bit addresses to 4 KiB backing slots. A maximum of 512 MiB per process is reserved in its Linux address space with a 16 MiB software table limit. A 256-frame second-chance cache keeps hot pages in user Wasm. Clean and dirty evictions, Linux page faults, discard and COW are exercised through [the private syscall](../kernel/tests/README.md). This separation is necessary because WebAssembly loads cannot directly follow Linux PTEs.
- The process layer handles clone continuations, descriptor I/O, directory operations, exec, pipes, resource statistics, a subset of sockets and terminal control. Child creation flushes dirty frames before cloning the Wasm process. The guest's dynamic linker handles relocations. Errors that cannot be represented return a Linux errno.
- The port has no ARM JIT, full signal frame ABI, arbitrary shared file mappings, or ARM64 multithreaded process support. Host FP exceptions are incomplete. The ABI adapter supports a subset of system calls. Unimplemented calls return ENOSYS. Do not use as a hostile-code sandbox.

## Checking the build

Run `sh arm64/tests/pages.sh` for the native translation harness. Set HOST_CFLAGS to `-fsanitize=address,undefined` to enable sanitizers. The CPU smoke test requires clang with a Wasm target, llvm-ar, wasm-ld and Node. Set WASM_CC, WASM_AR and WASM_LD if they are outside PATH. Run `sh arm64/tests/cpu.sh`.

Inside Base or Dev run `/opt/arm64/mmcheck`. The ordinary static ARM64 program in tests/guest.c writes and rereads 1,536 different pages, protects and restores mappings, forks a child which changes every page, waits for its status and verifies parent data. Run `/opt/arm64/busybox cat /proc/self/maps` to inspect Linux's backing VMA. The stock dynamic and static binaries are from Alpine. The CLI distro profiles attach entire Alpine or Debian userspace images.

`webgpu.c` is a separate Wasm executable compiled with the same Linux musl toolchain. It runs inside all browser profiles. It communicates with the browser over AF_VSOCK and uses the ordinary Linux framebuffer for its fb command.
