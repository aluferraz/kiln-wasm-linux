# Wasm BusyBox initramfs

Run `./userspace/build.sh` from the repository root with curl and Docker.
The first run downloads a 7 MB [Lowland system disk](https://low.land/rootfs-eec79fa846cb08edfd8438115a109cd4d46464364c342b9d60b59ce4a2b6d655.erofs).
Docker also needs access to the Alpine package repositories for erofs-utils
and GNU cpio. The resulting `build/init.cpio` is self-contained for boot.
Pass its bytes to Lowland's `bootMachine` as `initcpio`, with a virtio console
on hvc0. This is a volatile root filesystem.

The script checks SHA-256 for both the disk and the static BusyBox executable.
It copies only BusyBox and its 380 relative applet links from the disk.
The init script, account files and directory layout are local. The archive
uses sorted paths, root ownership, zero timestamps and reproducible inode
numbers. Two local builds produced the same SHA-256 digest,
`9b68510513b6c2b58980813f4f69de740bae9c877d4076c81df133ad45c203f9`.

PID 1 mounts devtmpfs, proc, sysfs, devpts and shared memory, prints
`KILN_READY`, then starts an interactive ash shell with a controlling terminal
in /root. Wait for `kiln# ` for interactive input. Try `uname -a`,
`cat /proc/version`, `tty` and `exit`. Shell termination requests poweroff.

## Binary provenance

The userspace is prebuilt by Lowland. The executable is a WebAssembly
module exporting `_start` and importing `linux.syscall`,
`linux.get_thread_area`, `linux.copy_siginfo` and `env.memory`.
It runs Linux Wasm programs. It does not provide an ARM64 loader.

For source review see the [Lowland BusyBox recipe](https://github.com/tombl/distro/blob/2d78b2e2e68d6eaf2b3ebfd138e242bfec2a7edd/distro/by-name/busybox/package.nix),
which pins [BusyBox](https://github.com/tombl/busybox/tree/b6b6ef7ccfe38536d5eaa623c59de8a275fa9b42)
(GPL-2.0-only), and the [musl recipe](https://github.com/tombl/distro/blob/2d78b2e2e68d6eaf2b3ebfd138e242bfec2a7edd/distro/by-name/musl/package.nix)
for [musl](https://github.com/tombl/musl/tree/ecd1eb4a68c81b52f8085bb8b38cb94f2502929b)
(MIT). These recipe revisions are source references. No byte-for-byte
correspondence with the published disk has been established. Keep generated
artifacts out of Git and provide corresponding source and license notices
if distributing binaries.
