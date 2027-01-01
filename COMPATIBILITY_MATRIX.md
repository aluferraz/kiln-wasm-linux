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

| Requirement | Current result | Open issues |
| --- | --- | --- |
| R32 ARM64 threaded fork | [Passed on the tailnet](evidence/ubuntu-iso/gtk/browser-fork.log), including a child thread, TLS, exec, dirty writes, concurrent I/O and the separate ordinary-Wasm guard test | Requires an exact matching kernel and runtime. Full signal restart semantics remain incomplete. |
| R33 GTK application acceleration | Browser recorded a distinct Metal WebGL context and GTK draws during two visible Nautilus cycles | Shared context state, one active window per process, SHM readback, missing external decoders, slow interactions |
| R34 GDM | [PAM session, user manager and GNOME target](evidence/ubuntu-iso/gtk/managed-session.txt) observed in the local build. Managed mode is separate from direct login. | Initial managed tailnet attempt stalled before the desktop. No interactive password greeter test. |

R35 • Captured direct-session control and traced runs, hardware frames and actual pixel transitions. CPU profiles are sampled. Boot ring and clock-quality counters are reported. The managed timeout trace records an incomplete boot. See [the viewer](evidence/ubuntu-iso/trace/reports/fastprofile.html).

R36 • Matched shared-memory read benchmark improved from 151.335 ms to 91.393 ms. The improvement does not establish usable desktop latency.

R34/R37 • The disposable managed session completed two real Files cycles
on Mac Chrome. The persistent profile crashed in a desktop touch viewport
and on Android 14 ARM64 Chromium. [WebGL initialization](evidence/ubuntu-iso/managed/avd/mutter.png)
preceded the [Android crash](evidence/ubuntu-iso/managed/avd/end.png).

R38 • Single-lane and dual-lane blocked tasks, concurrent pipes, signals,
fork, exec and shared mappings passed on Mac Chrome. Dedicated-worker
fallback also passed. [Test results](evidence/ubuntu-iso/lanes/final-lanes.txt).

R39 • Exact instruction matching and private imports across relocations
passed, including branches, ADR/ADRP, loops and a changed instruction.
[Persistent Mac run](evidence/ubuntu-iso/lanes/mac-persistent/lanes.json)
recorded cross-instance hits. Reuse is scoped to one machine lane.

R40 • 24-client launch time and live renderer RSS improved while concurrent
wake and exit regressed. [GNOME and Files](evidence/ubuntu-iso/lanes/mac-persistent/measurements.txt)
passed functional checks but missed latency targets.

R37/R40 • [Android 14 AVD](evidence/ubuntu-iso/lanes/avd-current/253305.png)
and [GTK cycles](evidence/ubuntu-iso/lanes/avd-current/files.txt)
verified in Chromium with a persistent disk and Internet mode on a warm
reload. The AVD used the compact profile. Files content and physical
phone usability remain unverified. All timing goals failed.

| Requirement | Verified | Limits |
|---|---|---|
| R41 | [Lomiri dock](evidence/ubuntu-touch/android/home.png) and [File Manager directories](evidence/ubuntu-touch/android/files-earlier.png) | The File Manager check used the preceding build. Settings and Terminal were installed but were not exercised end to end. |
| R42 | Calculator from the dock, accelerated Qt, 7 + 2 = 9 on [Mac](evidence/ubuntu-touch/mac/result.png) and [Android](evidence/ubuntu-touch/android/result.png) | Single-pointer XTest, no physical handset test. |
| R43 | Sparse immutable file mapping tests and measured boot improvements | Still misses the 30 s startup goal and takes tens of seconds to launch an application. |
| R44 | [Mac](evidence/browser-fetch/mac.json), [Android AVD](evidence/browser-fetch/android.json) and [HTTPS tailnet](evidence/browser-fetch/tailnet.json) passed direct curl, signed update, apt install and execution. Two installed programs survived an [offline reboot](evidence/browser-fetch/offline.json). | CORS-enabled HTTPS, Touch main and universe suites. The browser cannot forward arbitrary sockets. Real CloudFront deployment, Safari and physical phones untested. |

| Requirement | Verified | Limits |
| --- | --- | --- |
| R45 | [Mac](evidence/kiln-os/mac/results.json) and [Android](evidence/kiln-os/android/results.json) wrote and reopened a Git repo from a journaled 1 GiB disk. Sparse backup, restore, abort and legacy isolation passed. | Browser storage quotas apply. The Node CLI retains its previous disk API. |
| R46 | [Wide desktop](evidence/kiln-os/mac/page.png) with WebGPU, [narrow desktop](evidence/kiln-os/android/page.png) with WebGL 2. Theme, Files, keyboard input and [workspace switch](evidence/kiln-os/visual/measurements.json) exercised. | Android startup and new window latency missed targets. Software composition is a fallback. |
| R47 | Real Git, Python, Node, SQLite, GCC, shell utilities and the [OpenCode 2.7.0 command menu](evidence/kiln-os/opencode-commands.png) on two CPUs. CORS-enabled model catalog read with curl. | Slow TUI startup. No provider key, streamed answer or model-generated patch verified. |

| Requirement | Confirmed | Boundaries |
| --- | --- | --- |
| R48 | Direct Rust Linux boot, ARM64 execution, [Qwen typing in Chromium](evidence/rust-server/chromium/rust-host.png). | Offline single-process Chromium, no GPU raster or browser extension. |
| R49 | [VP8, two viewers, takeover, MCP refusal and release](evidence/rust-server/desktop/events.json). | Same-Mac tailnet test. Direct ICE route required. |
| R50 | [New guest, reconnect, second identity](evidence/rust-server/desktop/isolated.json), [private disks](evidence/rust-server/qa/final-data.log), separate compilation and boot checkpoint tests. | No post-boot serialization of guest RAM or cloning of live execution stacks. |
| R51 | [Nix store manifest](evidence/rust-server/nix.json), [release checksums](evidence/rust-server/release.json) and read-only mount tests. | Additional packages only. Base remains Alpine. Native hosts must match OS and architecture. |

### NixOS server
| Requirement | Validation | Boundary |
|---|---|---|
| R52 | NixOS 26.11, systemd 262, aarch64, multi-user, GNU Hello, Python, jq, rg | Minimal server generation, no GUI or network |
| R53 | Shared compressed chunks, stale pin rejection, read-only mount, two releases sharing all 702 test blobs | Host publishes packs before use |
| R54 | Browser and gateway requests, private disk and state, nonzero exit, credential rejection, deadline, capacity, RSS rejection, reboot | Trusted handlers, single broker per state directory |

| Requirement | Validation | Boundary |
|---|---|---|
| R55 | Python generation marker reused across 42 zero-reserve worker calls with 42 unique nonces. Damaged image, extra fd and extra thread rejected. | Trusted single-thread cooperative input boundary |
| R56 | 1/2/4 users measured. OpenCode authenticated before and after in-place resume. | No independent restore of a live OpenCode server |

| Requirement | Validation | Boundary |
|---|---|---|
| R57 | Published seven-thread OpenCode 2.7.0 under Wasmtime, killed source and restored 21 guests from one image across three methods. HTTP authentication and per-user session, filesystem and entropy checks passed. | Linux ARM64 OrbStack with CRIU, private guest loopback only. The Python checkpoint format remains single-threaded. |

| Requirement | Validation | Boundary |
|---|---|---|
| R58 | File-based multithreaded Wasm restore without CRIU. Same guest snapshot on macOS and Linux ARM64. Private writes verified in 1/2/4 batches. Local disk 20/20 sub-500 ms after compiler preparation on both platforms. | One guest CPU, immutable disk, loopback only, trusted local API. Cold compilation and some shared-mount runs exceed target. |
