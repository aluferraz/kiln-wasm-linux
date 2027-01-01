# Early Linux checkpoint

Pass `checkpoint: '/absolute/private/directory'` to `createKernel` to opt in. Use a dedicated host-owned directory with mode 0700, outside all guest mounts and tenant-controlled paths. The directory is created on first use. The integrity digest detects accidental corruption. Treat files as trusted kernel state. Delete a damaged file to regenerate it. Keys include the checkpoint format, compiled input Wasm bytes, flattened device tree (including arguments and virtio configuration), memory limit and joined initrd. Block contents remain on their devices and are first read after the checkpoint.

The JSPI host holds the one boot-worker launch until the kernel's exported `boot()` returns. Linux has parsed the device tree, allocated the initrd and initialized its sections. The scheduler has yet to start. No worker, guest application, JSPI continuation, device queue or network connection has to be cloned. The template stores changed 64 KiB pages relative to a fresh kernel instance, the five globals and the worker entry. Complete unmodified initrd pages come from the checked input. Restore skips `boot()` and starts the same worker with a new memory and freshly attached devices.

The host moves Linux's bootloader entropy call past the save point and supplies 64 fresh random bytes before starting the worker. Early console timestamps are held at zero during capture. The host clears the unique temporary scheduler clock origin before saving, so the next clock read starts the guest's own clock. Kernel changes that alter the globals, symbol table, early clock layout or launch sequence require review.

Run the integration checks from the repository root with a JSPI-capable Node and built images.

```sh
node --experimental-wasm-jspi server/checkpoint/verify.mjs
node --experimental-wasm-jspi server/checkpoint/verify.mjs kiln-workstation
```

Each test starts separate processes for a conventional boot, capture, two restores and changed command line. It checks a fresh guest file system and distinct Linux boot IDs, then checks that a truncated image is rejected. The reported checkpoint interval includes hashing the initrd, instantiation, snapshot I/O and reseeding. It excludes initial Wasm loading and compilation. Full shell readiness still requires Linux initialization and userspace. Measurements have not established an end-to-end speedup. This mechanism does not resume an existing desktop or tenant session.

## Rust host compilation cache

The standalone Rust host uses Wasmtime's compiled module cache for the kernel and guest executables. Its default directory is `build/wasm-host/cache`. Set `KILN_WASM_CACHE` to a private host directory per trust domain, or to `off` to avoid writing compiled code. Keep the directory and its parent out of guest-writable mounts. Compiled files can include executable data and are trusted as native code. Cache cleanup uses soft limits of 512 files and 512 MiB. Set `KILN_WASM_CACHE_STATS=1` to emit kernel load time and cumulative cache hit and miss counts on stderr.

```sh
bash server/wasm-host/build.sh
python3 server/checkpoint/verify-rust.py
```

The test uses a fresh temporary cache and a new process for every boot. It measures elapsed time from process spawn to the shell prompt, runs Linux commands, checks distinct boot IDs and requests a clean guest poweroff. The shell starts with new memory, devices, entropy and clocks. A running Rust guest has multiple OS threads blocked in Wasmtime with live stacks and pending channels. Forking it would strand locks and lose the other threads. For instant shell assignment, reserve an unassigned running guest and discard it after the session.

## Private Rust disks

Use `--data FILE` with the [Rust host](../wasm-host/README.md) to place a writable ext4 volume at `/dev/vda` and set `kiln.persistent=1`. With the Kiln system and Nix disks attached in order, those remain read-only at `/dev/vdb` and `/dev/vdc`. The writable volume starts as a sparse 128 MiB image derived from `build/data.img.gz`. The host publishes a new file without replacing any existing path, checks the ext4 superblock and holds an exclusive advisory lock on the open inode. This lock survives a broker hard-link and unlink promotion on the same filesystem. Give Rust and Node separate disk directories because their locks use different protocols. Use a private directory outside guest mounts. Let the guest sync and shut down cleanly before reusing the disk.

The integration check `python3 server/wasm-host/data-test.py` covers promotion, an attempted second writer, restart persistence, a second tenant's clean overlay and the immutable Nix mount.
