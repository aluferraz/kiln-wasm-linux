# Offline Chromium probe

This builds an independent EROFS root containing the Kiln OS toolchain,
the Alpine arm64 Chromium package, DejaVu fonts and the XWD capture tool.
The regular Kiln OS disk is left unchanged. Docker builds and exports
the root. Chromium runs under Linux/Wasm in the test.

Build the matching ARM64 translator, kernel, and Kiln initramfs first.
Then run from the repository root.

```sh
bash userspace/browser/build.sh
node cli.mjs --distro kiln-browser --no-net --cpus 1 --mem 3072 --timeout 120 \
  --run 'KILN_CACHE_MIB=48 KILN_JIT_CACHE=desktop KILN_PRIVATE_FILE_MAP=1 /usr/lib/chromium/chromium --version'
node --experimental-wasm-jspi --max-semi-space-size=1 --optimize-for-size userspace/browser/test.mjs
```

Use Node 24.16.0 for the JSPI command. The immediate prerequisite is
`build/kiln.cpio` with the same translator bytes as the pinned kernel.
The APK version follows Alpine 3.24 security updates. The tested image
held Chromium 158.0.8127.107-r0. The browser package also pulls its
runtime dependencies under their own licenses.

The test uses an empty disposable overlay and a local HTML fixture. The
guest runs the browser as nobody. No credentials, shared host directories,
network adapter, extension packages or host browser are required. The
fixture uses single-process mode and disables the Chromium sandbox.
**Do not use this launch command with other content or a network.**
Xvfb lacks GLX and DRI. Chromium rasterizes through its CPU path.

A successful version print confirms loader and argument parsing only.
The window test also requires a JavaScript-generated title and checks
sampled color coverage in the guest X server's XWD image. The latest
window tree and any passing XWD capture are in `build/browser/guest/`.
The test fails when a blank window exits, the deadline expires, or
pixels do not match. Convert an XWD result with
`ffmpeg -i build/browser/guest/chromium.xwd -frames:v 1 browser.png`.

The new AArch64 mapping support represents large anonymous, inaccessible
reservations as sorted intervals. It leaves real data and code pages in
the original permission-checked page machinery. The limit of 2 TiB per
reservation and 2,048 live intervals bounds reservation bookkeeping.
Use `sh arm64/tests/pages.sh` to verify hole finding, split/rejoin,
re-protection and fault behavior on a Chromium-sized 32 GiB reservation.


Two local Kiln runs produced a JavaScript title of `Kiln check 42` and
241,322 matching pixels in a 494 × 572 capture. The Node 22 diagnostic
took 326.205 s. The Node 24 JSPI run took 174.226 s using an explicit
one-raster-thread limit and fewer background features. Both measurements
include guest startup, the polling interval and image extraction. Host
workloads differed and the JSPI test also sampled the X window during
startup. The measurements do not isolate an individual switch. Chromium
reported unavailable D-Bus, DRI3 and proxy services. This is a slow
offline compatibility test with no general-purpose sandbox guarantee.
