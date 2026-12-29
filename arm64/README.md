# ARM64 dynamic compiler

Kiln launches AArch64 ELF programs through Linux binfmt_misc. Its userspace translation runtime is built for Linux wasm32. Every executed ARM64 block, including the first visit to cold code, is compiled to a WebAssembly function. JIT is mandatory. Neither an interpreter mode nor a single-step fallback is linked. A translation or validation failure cannot silently switch engines.

## Translation and execution

- `loader.c` uses AT_EXECFD when supplied by Linux. It checks the ELF header, maps segments and the dynamic loader, and constructs the Linux process stack with ordered argument and environment strings. The auxiliary vector advertises implemented instruction capabilities.
- `jit.c` collects at most 32 instructions on one executable page. It ends a block at a control transfer and isolates system-register reads. Per-page generation tags invalidate cached translations after executable writes, permission changes or remaps.
- `web/recompiler.js` creates Wasm binaries at runtime. First-use blocks link immutable operands and exact operation imports to reusable straight-line Wasm functions by length. Short recurring sequences of identical helper IDs are compiled as straight-line direct calls. Each link supplies an isolated row of up to eight instruction operands. A short history and saturating reuse counter select blocks to optimize after the recent window. Common register arithmetic, flags and branches are emitted directly in these batches. Backedges can remain within a compiled loop up to the CPU scheduling budget. More complex operations call operation-specific Wasm intrinsics selected at translation time. These helpers handle operand fields, addressing, atomic operations, SIMD, floating point and architectural exceptions. They do not fetch the next guest instruction. The only memory imported by generated blocks belongs to the calling process.
- `core/lower.py` extracts and specializes semantic primitives from [arm64emu-user](https://github.com/sylirre/arm64emu-user/tree/90fe88ca71794d29eecddc4b8925d68b79a2c342). The build excludes its native code generators, fetch loop and top-level instruction dispatcher. This is a derivative use of an independent Apache-2.0 CPU library. See core/LICENSE and core/NOTICE.
- `threads.c` creates Linux pthreads with separate register files and TLS. A short execution lock serializes translated slices within one process to protect its page cache. Blocking guest calls release it. Parallel CPU throughput within a multithreaded process is limited. The kernel's SMP support runs separate processes on multiple CPUs.
- `signals.c` converts Linux notifications to guest signal frames and restores state through rt_sigreturn. System calls translate ABI layouts and invoke Linux. Unsupported operations can return ENOSYS. Signal, restart, ptrace, futex and memory mapping coverage is incomplete.

## Address spaces

Four 9-bit translation indices and a 12-bit offset address a 48-bit ARM64 space. `kernel/sv48.c` walks Sv48-format PTEs, backed by Linux VMAs. Logical PPNs refer to slots in the guest process backing arena. Linux handles demand allocation and copy-on-write. The kernel itself remains wasm32 with separate 4 KiB page tables. The architecture does not remap the JS engine's own linear addresses through hardware page tables.

The runtime reserves up to 4 GiB of virtual mappings and at most 1 GiB of resident backing per translated process. The second-chance cache defaults to 256 frames. KILN_CACHE_MIB selects 1–64 MiB at process startup. GNOME Shell uses 32 MiB and the Files launcher uses 24 MiB. A direct-mapped table cache stores leaf pointers and checks permissions on every lookup. The execution gate hands off in ticket order. MAP_SHARED uses Linux file or anonymous shared mappings. The guest copies shared data at the access boundary and checks atomic commits under the kernel walk lock. Shared executable mappings are rejected. Large file offsets, cross-process futex semantics and large sparse workloads have limits.

## Private fork with active threads

Build the translator before the kernel. The kernel hashes the Wasm bytes it compiles during exec and recognizes the exact translator pinned by the kernel build. When the translator is absent, outdated or different, ordinary private clone with live sibling writers returns EOPNOTSUPP. After changing the translator, rebuild the kernel and both guest images.

The translator holds the signal action lock and execution gate across dirty writeback and synchronous COPY. Blocking calls stage results in per-thread scratch space. Only copyout under the gate can publish them to guest pages. Kernel remote access remains serialized across COPY. The Wasm musl continuation holds the thread list, allocator and free-extent locks during the copy. It repairs libc thread state before the child resets its ticket queue, waiter list, clear-tid pointer, pending notifications, exclusive monitor and JIT table. Sibling stacks and private scratch allocations may remain in the child's linear memory until exec or exit.

Guest signals 32–34 use musl's internal signal installer and raw mask calls. The translator avoids host pthread cancellation, thread timers and libc credential broadcasts. These notifications can interrupt waits with EINTR so guest handlers run before a blocked wait can resume. Full SA_RESTART behavior remains incomplete.

## Verification

Run `node tools/jit-verify.mjs` after setup. The check inspects the runtime for its required compiler import and missing legacy dispatcher symbols. Then it runs a deterministic 8-million-instruction workload, anonymous and file-backed shared-memory tests, process isolation, signal delivery and real ARM64 pthread code. Set `KILN_JIT_STATS=1` **inside the guest** to report compilation and retirement counters at exit.

```sh
KILN_JIT_STATS=1 /opt/arm64/hot
/opt/arm64/mmcheck
/opt/arm64/share
/opt/arm64/threads
/opt/arm64/fork
```

Those fixtures are available in Base and Dev. Run `bash arm64/tests/setxid.sh` for a separate static glibc credential change across a sleeping worker. Run `sh arm64/tests/pages.sh` for the native page harness and `sh arm64/tests/cpu.sh` for compiled guest checks. ARM64 distro programs run automatically, for example `node cli.mjs --distro alpine --run 'uname -m'`. No ARM64 CPU is needed on the client.

### Direct Wasm dispatch

The translator reserves new entries at the end of its own growable Wasm function table. The host installs a compiled block in the corresponding slot. Hot blocks call through that table, without a JavaScript transition. When grouping changes or code expires the host rebinds the owning slot, including a typed miss stub for invalidated entries. A child process clears inherited slot pointers because its worker has a new table.

The dispatch loop remembers two recent successor slots. A predicted slot must still match the PC and current executable-change counter. Any counter mismatch requires rechecking the target page generation. The normal instruction budget, trap and halt checks apply to each block. The private data path uses fixed-width copies for resident scalar accesses. Cross-page transfers, shared accesses, faults and writes to executable pages use the full handling path.

The dispatch table grows on first use. Helper threads reserve 2,048 slots (64 KiB of C block records), normal processes 16,384 slots (512 KiB) and GNOME and Files with `KILN_JIT_CACHE=desktop` 65,536 slots (2 MiB). Operand rows use another 24 or 48 KiB per thread. The main translator stack is 1 MiB. Guest application stacks are unchanged.

The second tier compacts retained blocks into groups of 512 or 1,024. A lane retains up to 12 relocatable groups per translator. Exact instruction bytes, length and the translator identity determine eligibility. The generated code uses the actual entry PC to relocate branches, link register writes, ADR and ADRP, and reports the current instruction PC to exception-capable helpers. Each user instance binds fresh memory and operation imports. The per-thread slot still checks executable page versions. Neither the recurrence fingerprint nor the module cache hash authorizes a hit. Host and guest artifacts must be rebuilt and deployed together.

On Android the host limits a translator's Wasm scratch memory to 512 MiB when the declared minimum permits. This preserves the Linux-backed ARM64 address space. Large scratch allocations may fail earlier. The browser does not provide a guarantee about virtual address space reservation.
