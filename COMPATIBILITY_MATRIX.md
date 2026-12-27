# Linux Wasm compatibility · 2026-12-27

All four shell cases matched the published SDK adapter. The SDK harness matched 10 of 14 cases. Differences were the Base architecture string, signal status representation, missing file helper exports in the reference release, and missing independent pipe sessions in Kiln. These are fixture counts, not a percentage of product compatibility. See [discrepancies](evidence/linux/full-sdk.json).

| ID | Verified | Remaining limits |
|---|---|---|
| R1 | Linux directly compiled as Wasm, CONFIG_MMU=y, 4 KiB kernel page tables, demand paging and clone COW. Real ARM64 binaries from Alpine and Debian run under binfmt_misc. | Hybrid MMU uses a Linux backing VMA plus software ARM64 translation. Base reports wasm. Unsupported syscall and instruction behavior remains. |
| R2 | Wasm Base, Dev, Alpine ARM64 and Debian ARM64, offline operation, Ctrl-] | Default is Base. No arbitrary distro URL loader. |
| R3 | Separate bytes, status, failure, cwd, stdin and deadlines | Published CLI lacks the default branch's --run flag. Shell comparisons used an SDK adapter. |
| R4 | Browser and CLI persistence, CPU and memory controls, mount access and host-side read-only enforcement | No reference disk compatibility or general inbound forwarding |
| R5 | Input, output, resize, metrics, close and sync | Different metrics and storage contracts |
| R6 | Node command inputs, stderr, binary streams, environment, working directories, ordinary exit and failed launches | Root only. Calls on one structured console are sequential. Death by signal 9 and ordinary exit 137 share status 137. |
| R7 | Console, four profiles, CPU switching, import, export, reset and persistence in Chrome | No desktop compositor or concurrent terminal windows |
| R8 | Interactive PTY and shell-created pipes, fork and child exec | No independent SDK spawn or detachable stream sessions |
| R9 | Binary guest file transfers and atomic replacement with retained permissions in Node | Published SDK lacks these helper exports |
| R10 | Reopening a disk, including recovery after tab loss in tests | No live process snapshot or SMP restoration |
| R11 | Linux DRM, virtio-gpu framebuffer, WebGPU compute and rendering, signed Lowland package installs, virtio-fs CLI mounts | No general guest Vulkan/OpenGL stack, unrestricted internet, audio, camera, Bluetooth or USB |
| Q1–Q3 | Tests and measurements under evidence/linux | Performance goals and complete interoperability remain open |
