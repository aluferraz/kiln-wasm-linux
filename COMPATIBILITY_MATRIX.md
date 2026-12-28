# Current compatibility · JIT-only Linux

The latest SDK comparison matched 12 of 14 observations. Base reports wasm instead of aarch64. The published reference package lacked the two guest file helper exports tested by the harness. All four comparable SDK shell workloads matched. These small samples do not measure overall feature parity.

| ID | Tested implementation | Open scope |
|---|---|---|
| R1, R12 | Compiled Linux 7.1.5, 4 KiB pages, kernel Sv48-format walks, JIT-only ARM64 ELF, fork/COW, shared anonymous and file data, pthreads, TLS, signals | Hybrid translation and ABI limits, no blanket hardware equivalence |
| R2 | Base, Dev, Alpine 3.24, Alpine tools, Debian 13, Ubuntu 26.10, Debian X11 | Custom distribution URLs, unattended package completeness |
| R3 | Command streams and status, delayed input, signal exit, launch failure and timeout | Reference --run unavailable in the tested npm release |
| R4 | ext4 under OverlayFS, recovery boot, CPU/memory selection, CLI directory shares, TCP forwarding, offline and opt-in Internet | Portable reference disk format and OPFS |
| R5 | Browser and CLI console, resize, metrics, worker lifecycle and sync | Different boot options and counters |
| R6 | Command arguments, cwd, environment, binary streams, launch error, true signal reporting | Root user only, Node buffered calls ordered |
| R7 | Browser profile selector, application launcher, nine independent consoles, X11 clients and interactive display | Standalone X11 display, no Wayland window integration |
| R8 | Independent vsock process sessions, PTYs, byte streams and resize | No session detachment or restore |
| R9 | Binary atomic guest file helpers, 9P memory shares and virtio-fs | Limited guest identity support |
| R10 | Storage recovery and export/import | No live memory snapshot |
| R11, R13 | DRM, virtio framebuffer, WebGPU compute, GL and Vulkan subsets, VA-API VP8/VP9, ALSA, evdev, camera, Web Serial, BLE and USB bridges | Synthetic hardware tests, no general 3D driver certification |
| Q1–Q3 | Regression, CPU, networking and private deployment checks | Performance and release gates remain open |

See [evidence](evidence/jit/) and [limits](BLOCKERS.md).

R19 is partial. Chrome to Kiln to PS5 standby discovery passed. Synthetic H.264 and Opus playback passed. PS4 hardware, successful pairing, live video, audio and controller round trips remain unverified.

R20 is partial. Chrome rendered [the upstream Qt screen](evidence/chiaki/linux-gui.png) on the Kiln Debian desktop in a local diagnostic run. Input inside Chiaki-ng, pairing and gameplay remain unverified. The X11 display clips part of the window. The app uses software OpenGL.

R20 UDP discovery passed with the original ARM64 CLI in Chrome and a PS5 in standby. PS4 broadcast routing has packet-level coverage only. No live gameplay measurements.

R21 is partial. A generated 720p60 video workload reached WebGPU in Chrome and keyboard input reached the guest. Real Chiaki session processing, live audio/video synchronization, sustained latency and playability are unverified.

R22 passed on Chrome with Apple Metal. The actual Linux Qt application displayed the discovered console and accepted mouse and keyboard navigation. Verified manual-host form and Back. Live pairing, gameplay and other platforms remain unverified.

R23 passed direct PS5 discovery in the Chrome IWA and Android Linux CLI. Direct console streaming, pairing, and physical Android device performance remain unverified. R24 passed static-only browser boot and Qt menu rendering with a six-request peak, bounded chunk sizes and no relay.

R25 passed the Ubuntu 26.10 desktop, graphical shell, file manager, mouse and Backspace checks with JWM on Xvfb. GNOME Shell is installed but untested. R26 passed Chrome automatic CPU selection, manual sizing unit tests, guest public HTTPS and offline switching. Full IPv6 and unrestricted destinations remain outside the Internet backend.

R27 passed in Chrome on Apple M3 Max via Metal, including live Linux windows, XShape, widget damage, movement and close. The fallback is tested separately. Application-side X11 drawing is still CPU-based.
R28 is partial. The native ARM64 GNOME input test and the Wasm guest surfaceless framebuffer test passed independently. No usable GNOME desktop was verified under Kiln.

R29 • Official Ubuntu Desktop 26.10 ARM64 ISO | Verified manifest and filesystem layers, interactive shell, GNOME and Nautilus executables, isolated persistent overlay after reload, Mutter 51 Wayland socket, independent hardware EGL probe. Full desktop and file management responsiveness pending. No installer, GDM or native kernel boot.

R28/R29 update • Partial compositor output verified on the ISO profile via ANGLE Metal. Top bar, time and pointer visible. One-second redraw failed, icons and wallpaper incomplete, Nautilus window unverified. The earlier no-frame observation concerns the container-based profile.

| Requirement | Verification | Remaining gap |
| --- | --- | --- |
| R29 Ubuntu GNOME | Chrome displayed Home and the Ubuntu Dock, processed Ctrl+W and repeated both actions | Incomplete shell icons and wallpaper, missing session services |
| R30 automatic download | Tailnet test verified on-demand reads and reload. Corrupted first block rejected | Builder needs the verified ARM64 release, which is fetched automatically |
| R31 execution | Guest JIT tests passed and four commands improved. Open and close were observed in the browser | Strict startup and Files latency targets fail |

R31 direct dispatch update • Validated dynamic executable changes, direct slot rebinding, Linux fork child dispatch, scalar memory operations and two visible Nautilus cycles. All performance trials still exceed the acceptance gate. [Regression test output](evidence/ubuntu-iso/dispatch/tests.txt).
