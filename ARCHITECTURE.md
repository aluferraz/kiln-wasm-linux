# Runtime architecture

## Kernel

The source build applies local architecture patches to tombl/linux. Clang targets wasm32, and wasm-ld links Linux into vmlinux.wasm. It includes a two-level software page table implementation, Linux MMU support, 4 KiB kernel pages, SMP, tmpfs, EROFS, ext4, OverlayFS, FUSE, virtio-fs, virtual sockets, DRM and virtio-gpu. The host grows a shared physical WebAssembly memory in 64 KiB units. Kernel page indices and Wasm growth units are distinct. CPU workers execute the kernel under Lowland and communicate with its device transports.

A Wasm process has its own linear memory. The kernel cannot alias arbitrary physical frames into that array. A private syscall reserves a separate 512 MiB anonymous user VMA per ARM64 process and copies bounded windows to and from Linux-managed pages. New pages fault on demand. The interpreter translates its 48-bit ARM64 addresses, checks access permissions and caches at most 256 backing frames. A clone flushes dirty frames before kernel fork. Linux then owns copy-on-write for the backing VMA. This is a hybrid MMU, not direct host page-table remapping. Kernel vmalloc is constrained to contiguous allocations. See [MMU ABI](kernel/tests/README.md).

## Programs

The boot initramfs contains Wasm BusyBox and additional Lowland programs. The init script sets up virtual filesystems, disks, optional shared directories and a controlling terminal. binfmt_misc recognizes ARM64 ELF. Its interpreter loads segments, constructs the auxiliary vector, runs instructions and forwards supported operations through Linux system calls. An EROFS distribution is mounted read-only with a writable OverlayFS upper directory. Chroot selects that filesystem for the shell. See [userspace](userspace/README.md) and [CPU implementation](arm64/README.md).

The CLI loads the same local host library and kernel. The console transports bytes through hvc0. Structured execution uses an exclusive shell channel with random request markers and encoded input, stdout and stderr. Calls share the same guest filesystem and run serially. Shell status cannot distinguish an ordinary exit 137 from a fatal signal 9. The guest controls its own console and this protocol assumes trusted code.

## Persistence and networking

A writable 128 MiB ext4 image backs Linux mounts. The web application stores sparse pages in IndexedDB and uses a Web Lock for exclusive access. Node uses a raw image and a separate lock symlink. The two formats support export and import. ext4 journaling plus synchronous mounts improve crash recovery. In-flight writes are never guaranteed. Process memory and the terminal are volatile. No database migration is required.

The Base and Dev browser profiles attach a virtual NIC for signed Lowland packages. A fetch adapter restricts the origin, path, methods, credentials and redirects. The CLI requires explicit opt-in. No general internet or host socket proxy is enabled. CLI shared directories are opt-in virtio-fs devices.

## Graphics

Linux exposes a 2D DRM scanout through virtio-gpu with a contiguous fbdev shadow. On damage the driver copies affected rows to pinned GEM pages. The browser follows the virtio resource backing ranges and converts BGRX to RGBA for WebGPU presentation. Separately, AF_VSOCK carries a request protocol for real GPU compute and rendering. Guest data reaches fixed WGSL pipelines. No arbitrary shader upload or kernel device pass-through is exposed. See [graphics](web/GRAPHICS.md).
