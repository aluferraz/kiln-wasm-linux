# Linux guest page test

Run `bash kernel/tests/guest-mm.sh` after building the kernel, initramfs and Lowland host. To test a different image, pass a path as the first argument. The script uses the local `kiln-kbuild:llvm19` image with networking disabled to build a freestanding Wasm program. It appends a new cpio archive in memory and selects the requested image for this Node process. The browser bundle and default initramfs stay unchanged.

The program imports the kernel's syscall function directly. It checks that the 384 MiB guest can reserve a private 1 GiB range without preallocating every page. It verifies zero initialization, first and last pages, unaligned transfers across page boundaries, malformed requests, discard and parent/child copy-on-write. It also verifies that an ordinary Wasm module gets EOPNOTSUPP when a sibling sharing its memory is alive and can clone after waiting for it. The Node harness also checks the Linux VMA reported by `/proc/self/maps`.

## Private wasm32 ABI

`syscall(253, op, buffer, offset, size)` returns zero or a negative errno. Offsets are bytes relative to the current process's Linux VMA at `0x30000000`. The buffer is a pointer in the calling Wasm module's linear memory. These are separate address spaces.

| Operation | Behavior |
| --- | --- |
| 0 | Reserve the range with MAP_FIXED_NOREPLACE and MAP_NORESERVE. A second call fails with EEXIST. |
| 1 | Load 1–4096 bytes from Linux pages into the caller's buffer. |
| 2 | Copy 1–4096 bytes from the caller into Linux pages with FOLL_WRITE. |
| 3 | Discard page-aligned ranges with MADV_DONTNEED. The next read returns zeroes. |

The reservation uses Linux anonymous memory, so pages consume physical memory when written. Its size is an address-space limit. It does not guarantee that the guest has enough RAM to populate every page. The interpreter owns guest virtual addresses and permissions, and must flush dirty cache entries before clone. A syscall crossing multiple pages does not offer transactional writes on allocation failure.

## ARM64 translation

Syscall 254 manages separate Sv48-format tables in Linux anonymous pages. It reserves 64 MiB of sparse page-table storage. Four 9-bit indices select one 64-bit entry per level. Leaf PPNs address the 1 GiB backing reservation. Linux handles inherited PTE storage through fork, page faults and COW. The software cache retains the hot working set; shared pages use direct kernel reads and writes. An atomic compare/commit operation checks for conflicting updates and repeats the JIT operation on contention. Guest addresses above the 48-bit range are refused.

Run `node tools/jit-verify.mjs` for actual AArch64 programs exercising those mappings, including shared file data, atomics across fork, condition variables and thread-local storage.
