# ARM64 dynamic compiler

Kiln launches AArch64 ELF programs through Linux binfmt_misc. Its userspace translation runtime is built for Linux wasm32. Every executed ARM64 block, including the first visit to cold code, is compiled to a WebAssembly function. JIT is mandatory. Neither an interpreter mode nor a single-step fallback is linked. A translation or validation failure cannot silently switch engines.

## Translation and execution

- `loader.c` uses AT_EXECFD when supplied by Linux. It checks the ELF header, maps segments and the dynamic loader, and constructs the Linux process stack with ordered argument and environment strings. The auxiliary vector advertises implemented instruction capabilities.
- `jit.c` collects at most 32 instructions on one executable page. It ends a block at a control transfer and isolates system-register reads. Per-page generation tags invalidate cached translations after executable writes, permission changes or remaps.
- `web/recompiler.js` creates Wasm binaries at runtime. Common register arithmetic, flags and branches are emitted directly. Backedges can remain within a compiled loop up to the CPU scheduling budget. More complex operations call operation-specific Wasm intrinsics selected at translation time. These helpers handle operand fields, addressing, atomic operations, SIMD, floating point and architectural exceptions. They do not fetch the next guest instruction. The only memory imported by generated blocks belongs to the calling process.
- `core/lower.py` extracts and specializes semantic primitives from [arm64emu-user](https://github.com/sylirre/arm64emu-user/tree/90fe88ca71794d29eecddc4b8925d68b79a2c342). The build excludes its native code generators, fetch loop and top-level instruction dispatcher. This is a derivative use of an independent Apache-2.0 CPU library. See core/LICENSE and core/NOTICE.
- `threads.c` creates Linux pthreads with separate register files and TLS. A short execution lock serializes translated slices within one process to protect its page cache. Blocking guest calls release it. Parallel CPU throughput within a multithreaded process is limited. The kernel's SMP support runs separate processes on multiple CPUs.
- `signals.c` converts Linux notifications to guest signal frames and restores state through rt_sigreturn. System calls translate ABI layouts and invoke Linux. Unsupported operations can return ENOSYS. Signal, restart, ptrace, futex and memory mapping coverage is incomplete.

## Address spaces

Four 9-bit translation indices and a 12-bit offset address a 48-bit ARM64 space. `kernel/sv48.c` walks Sv48-format PTEs, backed by Linux VMAs. Logical PPNs refer to slots in the guest process backing arena. Linux handles demand allocation and copy-on-write. The kernel itself remains wasm32 with separate 4 KiB page tables. The architecture does not remap the JS engine's own linear addresses through hardware page tables.

The runtime reserves up to 4 GiB of virtual mappings and at most 1 GiB of resident backing per translated process. The second-chance cache defaults to 256 frames. KILN_CACHE_MIB selects 1–64 MiB at process startup. GNOME Shell uses 32 MiB and the Files launcher uses 24 MiB. A direct-mapped table cache stores leaf pointers and checks permissions on every lookup. The execution gate hands off in ticket order. MAP_SHARED uses Linux file or anonymous shared mappings. The guest copies shared data at the access boundary and checks atomic commits under the kernel walk lock. Shared executable mappings are rejected. Large file offsets, cross-process futex semantics and large sparse workloads have limits.

## Verification

Run `node tools/jit-verify.mjs` after setup. The check inspects the runtime for its required compiler import and missing legacy dispatcher symbols. Then it runs a deterministic 8-million-instruction workload, anonymous and file-backed shared-memory tests, process isolation, signal delivery and real ARM64 pthread code. Set `KILN_JIT_STATS=1` **inside the guest** to report compilation and retirement counters at exit.

```sh
KILN_JIT_STATS=1 /opt/arm64/hot
/opt/arm64/mmcheck
/opt/arm64/share
/opt/arm64/threads
```

Those fixtures are available in Base and Dev. Run `sh arm64/tests/pages.sh` for the native page harness and `sh arm64/tests/cpu.sh` for compiled guest checks. ARM64 distro programs run automatically, for example `node cli.mjs --distro alpine --run 'uname -m'`. No ARM64 CPU is needed on the client.

### Direct Wasm dispatch

The translator reserves new entries at the end of its own growable Wasm function table. The host installs a compiled block in the corresponding slot. Hot blocks call through that table, without a JavaScript transition. When grouping changes or code expires the host rebinds the owning slot, including a typed miss stub for invalidated entries. A child process clears inherited slot pointers because its worker has a new table.

The dispatch loop remembers two recent successor slots. A predicted slot must still match the PC and current executable-change counter. Any counter mismatch requires rechecking the target page generation. The normal instruction budget, trap and halt checks apply to each block. The private data path uses fixed-width copies for resident scalar accesses. Cross-page transfers, shared accesses, faults and writes to executable pages use the full handling path.

`KILN_JIT_CACHE=desktop` allows 262,144 slots on the main thread and up to 524,288 compacted functions. GNOME and Nautilus use this setting. Other threads and normal commands retain 65,536 slots and 65,536 compacted functions. Memory usage can be substantial on a large desktop. The guest compiler and matching host worker must be deployed together.
