# Wasm Linux userspace

Run these commands from the repository root with curl and Docker.

| Command | Output | Tested guest memory |
| --- | --- | --- |
| `./userspace/build.sh` | `build/init.cpio` | 256 MiB |
| `PROFILE=dev ./userspace/build.sh` | `build/dev.cpio` | 1024 MiB |

The default includes BusyBox (ash and vi), apk, e2fsprogs, CA certificates,
curl, jq, Lua and GNU make. The developer image adds Python 3, Git, ncurses
and OpenSSL. Both are gzip-compressed newc archives. Pass the bytes directly
to Lowland's `bootMachine` as `initcpio` with an hvc0 console. Set `OUTPUT` to
change the output path. Files staged in `build/extra/` are copied into the
guest root last. Use only trusted build inputs there.

The first build downloads the [Lowland system disk](https://low.land/rootfs-eec79fa846cb08edfd8438115a109cd4d46464364c342b9d60b59ce4a2b6d655.erofs)
and versioned Wasm packages from assets.low.land. Docker needs Alpine package
repositories for erofs-utils, gzip and GNU cpio. SHA-256 checks cover the disk
and every added APK before installation. The host installs the checked local
APKs offline without scripts. Lowland signs its index, so installing its
individual APK files outside the index requires the host's
`--allow-untrusted` flag. Guest apk uses the published key and normal index
verification. Booting and using preinstalled packages requires no network.

Linux allocates this initrd dynamically in arch/wasm/kernel/setup.c. Allow
room for the compressed image, kernel, filesystem and running processes.
The current MMU kernel uses 4 KiB pages. The CLI enforces conservative lower bounds for unpacking and process memory.

## Startup and persistence

PID 1 brings up loopback, sets up virtual filesystems, prints `KILN_READY`,
then starts ash on a controlling terminal. Wait for `kiln# ` before sending
commands. Use `exit` to power off. Without a disk, writes are volatile.

With a writable ext4 disk on /dev/vda, init mounts it at /data and binds
/root and /home to it. OverlayFS persists changes to /usr, /etc, /var, /lib,
/share, /include, /sbin and /bin, including installed packages. A mount
failure prints `KILN_DISK_FAILED` and requests poweroff. A successful mount
prints `KILN_DISK_READY`. Use a separate disk per profile to avoid package
database conflicts. Check free space with `df -h /data` before adding packages.

## Live package test

After preparing the Lowland host modules, kernel and default archive,
run `node --test userspace/test-network.mjs`. It boots a fresh instance,
runs `apk update`, installs GNU patch and checks its version. It also verifies
403 responses for unrelated origins, POST and unrelated paths. The adapter
in `web/network.js` converts guest HTTP to credential-free HTTPS GET or HEAD
requests for the Lowland wasm32 index and APKs. It refuses redirects.
The guest uses address 192.0.2.2 with gateway and DNS 192.0.2.1.

## Binary provenance

The Lowland BusyBox executable is a WebAssembly module exporting `_start`
and importing `linux.syscall`, `linux.get_thread_area`, `linux.copy_siginfo`
and `env.memory`. Additional package recipes are in
[Lowland's package tree](https://github.com/tombl/distro/tree/2d78b2e2e68d6eaf2b3ebfd138e242bfec2a7edd/distro/by-name).

For source review see the [Lowland BusyBox recipe](https://github.com/tombl/distro/blob/2d78b2e2e68d6eaf2b3ebfd138e242bfec2a7edd/distro/by-name/busybox/package.nix),
which pins [BusyBox](https://github.com/tombl/busybox/tree/b6b6ef7ccfe38536d5eaa623c59de8a275fa9b42)
(GPL-2.0-only), and the [musl recipe](https://github.com/tombl/distro/blob/2d78b2e2e68d6eaf2b3ebfd138e242bfec2a7edd/distro/by-name/musl/package.nix)
for [musl](https://github.com/tombl/musl/tree/ecd1eb4a68c81b52f8085bb8b38cb94f2502929b)
(MIT). These recipe revisions are source references. No byte-for-byte
correspondence with the published disk has been established. Keep generated
artifacts out of Git and provide corresponding source and license notices
if distributing binaries.

## ARM64 distribution disks

Run `./userspace/distros.sh` to export the pinned linux/arm64 Docker
images in `container/images.mjs` as `build/alpine.erofs` and
`build/debian.erofs`. The builder uses a fixed timestamp and UUID and
uncompressed data blocks. Two local builds of each image matched byte for byte.
Docker supplies the filesystem at build time. Guest commands run through
the Linux Wasm kernel and the ARM64 JIT runtime in the initramfs.

Stage the runtime at `build/extra/usr/bin/a64` before building the
initramfs. Set `kiln.distro=alpine` or `kiln.distro=debian` in the guest
kernel arguments and attach the matching read-only EROFS disk as vda.
For persistence, set `kiln.persistent=1`, attach writable ext4 as vda and
move the read-only distribution image to vdb. The writable overlay lives
under /data/alpine or /data/debian. Without persistent storage, the upper
layer lives in tmpfs.

The distribution shell is its own /bin/sh in a chroot with /proc, /sys,
device mounts, DNS configuration, /usr/bin/a64 and a Wasm /run/busybox
for console transport. ARM64 syscall coverage limits terminal and job
control. The kernel reports 4 KiB page support.
The Lowland repository serves Wasm packages for the base system only.

Run `node --test userspace/test-distros.mjs` after provisioning the host,
kernel, initramfs, data disk template and both images. The tests boot
each distribution, check its release and architecture, and reboot with
a private in-memory copy of the data disk to confirm writes survive.

## Additional images

The default build creates Alpine 3.24, Debian 13, Ubuntu 26.10 with systemd, and a separate Alpine toolbox with Node and Python. The [X11 build](desktop/README.md) creates an additional Debian image. The kernel receives kiln.distro plus kiln.persistent. Ubuntu can launch systemd with kiln.systemd=1. Browsers request nine HVC shells and device helpers. The guest also starts an isolated command service over AF_VSOCK for SDK callers.

Alpine has a final PATH directory with installers for a small allowlist of missing tools. Invoking htop, jq, nano, vim, python3, git, openssl, make, npm, npx, node or tree can trigger apk installation when a NIC is enabled. Normal installed commands take precedence. The signed mirrors can be slow. The offline toolbox avoids fetching the large runtimes at first use.
