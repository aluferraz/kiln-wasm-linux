# JIT-only runtime · 2026-12-27

1. Replaced the initial hot-block prototype with mandatory first-use translation. Removed the ARM64 instruction interpreter loop, verified the compiled runtime and rejected an explicit JIT opt-out. Fixed counter timing, worker cache release and shared-page atomic stores.
2. Added kernel Sv48-format translation, file and anonymous shared mappings, guest pthreads, futex waits/requeue, signal frames and expanded file, process, event and network support. Earlier PID 1 failures exposed per-CPU aliasing, hidden runtime paths and an early AT_EXECFD capture. Corrected these and verified Ubuntu multi-user.target.
3. Built upstream ARM64 Alpine 3.24, Debian 13, Ubuntu 26.10, Debian X11 and Alpine tools images. Validated ordinary ARM64 programs, including stock Node, Python and OpenSSL. Corrected argv storage ordering after a fault in npm. A later test still exceeded the time limit.
4. Deployed authenticated Internet mode, added Wisp v2, 9P shares, guest PTY and pipe supervision, and verified a CLI startup timeout fix. Added recovery boot and a browser application launcher.
5. Added GL, Vulkan compute and VA-API bridges, X11 relay, nine terminals, sound, input, camera and selected-device integrations. Tests did not claim physical peripherals. The final URL served the expected kernel and passed guest WebGPU, GL, Vulkan and network checks.
6. Updated evidence, requirements, limitations and the task graph. Earlier results below are historical. Current measurements are in evidence/jit.

## Superseded milestones

# Linux MMU and GPU release · 2026-12-27

- Compiled a 4 KiB page Wasm Linux with real page tables and demand paging. The first MMU boot failed when the tty driver tried to access noncontiguous vmalloc memory. Added a bounded contiguous allocation path. Fixed an anonymous reservation failure using MAP_NORESERVE. Replaced LZ4 EROFS images with uncompressed EROFS after kernel decompression encountered an unsupported alias.
- Integrated an ARM64 ELF interpreter with 48-bit software translation, kernel-managed anonymous backing and a 256-frame cache. Fixed directory flags, process continuation, job control, system statistics, file timestamps, vector I/O, mmap overlap and custom argv[0]. Verified memory eviction and child isolation.
- Added ARM64 Alpine and Debian userspaces, Base and Dev, a signed package gateway, persistent ext4 overlays, import/export, SMP controls and CLI host shares. Verified a clean user session per profile and persistent reboot. The standalone netcat echo attempt timed out. A subsequent local web server and ARM64 HTTP client transferred data successfully. General socket compatibility is unverified.
- Enabled virtio-gpu, DRM fbdev and the WebGPU request channel. Initial fbdev probing lacked a device node and active scanout. Enabled FB_DEVICE and explicit mode setting. Verified guest-frame color ordering, page-crossing writes, compute outputs, pixel readback and the live Apple Metal hardware adapter.
- Published the static build to the private Tailscale service and validated through the HTTP redirect and HTTPS endpoint. Current results and limits are tracked in evidence/linux, BENCHMARK_RESULTS.md and COMPATIBILITY_MATRIX.md.

## Earlier milestones

# Direct Wasm correction · 2026-12-27

Built Linux 7.1.5-kiln twice from pinned source and checked the module exports, sections, build configuration and SHA-256. Replaced the emulator with a direct Wasm kernel and Wasm BusyBox initramfs in the browser and default CLI. Moved the older container engine under container/. Built and verified the new site through the original HTTP bookmark and private HTTPS endpoint. All 8 Node tests and the Chrome integration suite passed. The comparison identified a missing-command rejection mismatch, fixed and retested. Four SDK differences remain. See evidence/wasm/ and BLOCKERS.md.

## Earlier run, superseded by the direct Wasm system

# Execution log · 2026-12-26

1. Initialized a new local main branch and separate temporary research and audit areas. Reviewed public interfaces and terms in independent sessions. Transfer reviewer approved R1–R6 and later R7–R11. Shared host limits are documented in PROVENANCE.md.
2. Provisioned pinned ARM64 container filesystems and a separate browser Wasm emulator with verified firmware and Linux image. Implemented the host SDK, guest supervisor, CLI, browser UI and automated comparison tools. Documentation and task state were consolidated during execution.
3. Diagnosed an absent /run in BusyBox. Switched to unique temporary PTY records. Added concurrent streams, signals, resize, and persistent locking. Public SDK probes exposed differences in the default directory and null status fields. Corrected these and reran the probes.
4. The release required a newer Node engine. Tested it in an offline Node 26 container. Replaced an initial adapter that ignored timeout with a strict four-case profile. Separately observed CLI timeout status 124. File helper exports were unavailable on the released SDK. Recorded this in evidence/sdk.json and tested Kiln transfers independently.
5. Diagnosed standalone browser startup with a controlled comparison against Vite and a header-free server. Scoped CSP to resolved HTML files. Confirmed query-string coverage, Linux boot and arithmetic over loopback. Verified manual IndexedDB checkpoint recovery in Chrome.
6. Measured cold and warm performance and repeated concurrent load after a Go upgrade. Verified Go modules, ran vet and npm audit. Source-mode govulncheck encountered Go language-version errors. Binary scan of the built ARM64 helper reported no known vulnerabilities. No comprehensive image vulnerability scan.
7. Reviewed Git-visible files and dependency terms, corrected Node version declaration and Linux versus host signal numbering. Added reproducible argv fuzz and bounded output checks. The project remains partial. See BLOCKERS.md and TASKS.json.

Final local run passed all 24 Node test assertions/subtests reported by the test runner, with no skipped cases. Chromium passed checkpoint and guest operation checks including restoration of a 53,510,744-byte snapshot. The standalone loopback probe confirmed shell arithmetic. No test containers remained. Differential command profile matched 4/4. SDK probes matched 13/14 with one missing reference capability.

## 2026-12-27 • Remote Play

Built a static ARM64 Chiaki-ng client, deployed /chiaki.html and verified real PS5 standby discovery in Chrome. Twelve network and protocol checks passed plus an isolated Chrome media test. The initial color check used an unspecified video matrix. Specifying SMPTE 170M metadata on the generated clip produced the expected red pixel and the Opus clip scheduled 960 samples. Offline guest tests exercised failed registration and stream shutdown. Real pairing and gameplay remain open.

## Original Chiaki-ng Linux application

Built and deployed the chiaki profile from the checksum-verified upstream ARM64 AppImage. Enabled Xvfb GLX and Mesa software rendering, enlarged the private backing reservation, and implemented and tested FUTEX_WAKE_OP. Precomputed DejaVu and QML caches in an offline ARM64 container and reduced retained Wasm instances in browser workers. A local instrumented Chrome run rendered the original client in Kiln. The release is experimental. See BENCHMARK_RESULTS.md for the difference between shell readiness, window decorations and application content.

The separate Debian xterm and xclock input regression passed in 93.68 seconds. It covers the input bridge only. The diagnostic Chiaki-ng window later went black. The final deployed service responded ready over HTTPS. Kept the GUI marked partial.

Deployed R20 targeted UDP discovery and negotiated media forwarding. Original Linux CLI in the browser discovered the configured PS5. Corrected a missing close method in the test peer. All 14 protocol and network checks passed. A live media stream has not been exercised.

Built and deployed R21 with ACCEL=1. The rebuilt ARM64 application launched on the Tailscale page. Verified wrapper calls in the linked binary, guest output, WebGPU texture submission, audio scheduling and keyboard return with generated media. Fixed a missing Qt SVG plugin. Fourteen network and input tests and the media pixel test passed. Live playback still requires an awake console and user-controlled registration.
The post-deployment guest discovery check found the PS5 in standby after 523 ms. No wake or pairing was attempted.

R22 replaced the accelerated profile's X11 and Mesa menu path with browser Qt paint replay, added a grouped Wasm block cache and served a gzip-compressed guest image. The first 800×600 trial exposed clipping and a first-launch dialog positioning problem. Switched to 1280×800, disabled the optional onboarding prompt for this build and removed stack navigation animations. The Chrome test verified Metal-backed canvas support. A live console row could trigger an early pixel check, so the test now samples the dialog title and a narrower toolbar region. The input check uses a documentation-only IP and navigates back without saving.
The final HTTPS run reached the Qt toolbar in 58.475 s and verified form navigation and text entry. The isolated GPU menu check and 20 regression checks passed. The local generated video test submitted 180 of 180 frames, scheduled 144000 audio samples per channel and received Cross. The local server denied its optional authenticated console-list request as expected.

The small-screen Chiaki view now distinguishes kernel boot, guest process startup and menu readiness. It checks the guest process list while waiting, flags failures and lets users switch between console and menu. The static deployment was refreshed without restarting the relay.

Built the static publishing tree, installed Chrome development bundle and signed ARM64 Android package. Corrected a disabled IP form, IWA trusted worker URL handling, packaging of Android gzip assets and overly broad disk read-ahead. Retested the final Pages tree against a file-only test fixture. The earlier fixture run interrupted by rebuilding its files was discarded. Chrome IWA and Android emulator discovery were direct and the PS5 remained in standby.
The Android release passed discovery, but Qt failed under executable memory pressure on the emulator. A baseline-only retry did not resolve it. Retained the original signed APK and matching sources. Verified 954 stored chunk checksums, 23 JS checks and the media pixel test.

## 2026-12-28 • Ubuntu Desktop and browser defaults

Built an Ubuntu 26.10 ARM64 desktop profile with the Ubuntu Desktop metapackage, JWM, xterm and Xfe. Tested under Chrome with a disposable writable overlay. The guest fetched HTTPS, exposed CPUs 0–7, and ran an X terminal command that used Backspace, a pipe and redirection. The root console verified the output. Switched GUI applications to UID 1000, preserving the separate root administration console. Fixed X11 shifted input for keyboards without explicit Shift events.

Two independent launcher bugs surfaced. Stock JWM's multi-threaded fork returned EOPNOTSUPP. The build now uses a single-threaded font path. JWM also discarded queued button-up events for quick clicks. Preserving the release event fixed normal panel activation. Rebuilt, tested and published the profile and chunk manifests on the existing Tailscale site. Public Internet is the default there. Browser CPU selection is automatic with manual overrides.

2026-12-28. Deployed WebGPU window composition for Ubuntu JWM. Verified that the hardware path submits independent layer draws and still permits terminal input, file manager launch, movement and close. Fixed a black root window by tracking JWM wallpaper updates. Verified fallback with WebGPU disabled. The first surfaceless test found transparent output after the GL context closed. A separate offscreen context per client and explicit presentation to a retained canvas now preserve the expected pixels. The GNOME diagnostic session initializes the GPU and input but has yet to draw the shell.

## 2026-12-28 • Canonical installation media

Verified Ubuntu's signed release list, pinned the ARM64 desktop ISO, built a kernel with SquashFS support, and mounted two original filesystem layers from a browser File. Corrected the missing D-Bus daemon, paired its private ABI with the right library, initialized the runtime directory and confirmed logind resolves UID 1000. Verified recovery from invalid media and persistence on the Tailscale site using a fresh Chrome context. Six focused automated tests, native input, browser EGL readback and static Qt regression passed. The session still has failures listed under R29. See userspace/canonical/README.md for commands.

Chrome presented two real Mutter frames in each of two ISO sessions. The second showed a panel, clock and plain blue background. The one-CPU run reflected pointer motion. No usable Nautilus window was seen, and the next pointer motion timed out waiting for a redraw. The extended probe now requires repeated repaints. The GL client pipelines up to 16 fixed-size commands and drains at synchronization boundaries. The 129-draw test passed. The Tailscale deployment passed invalid-image recovery and disk persistence checks again.

## Ubuntu streaming and interactive Files

The browser automatically loads verified content. Invalid local images and corrupted network objects are rejected. The desktop test now watches actual GNOME window signals and GL presentation. Chrome showed two Nautilus Home windows in succession and closed each via Ctrl+W. Startup and window latency still miss the targets. Session activation and preloading are being measured separately. The shader test reproduced the uniform-bound case and verified different pixel values for both bounds. The ARM64 tests found a stale assertion for a 512 MiB mapping. The kernel backing region is 1 GiB, confirmed in kernel/guest-mm.c and /proc/self/maps. Updated that expectation and reran the suite. See BENCHMARK_RESULTS.md and evidence/ubuntu-iso.

The release passed 21 focused Node tests plus 35 additional network, file, mount, Wasm and distro tests, a native sanitizer run of page mapping including colliding cache tags, native Clutter input, native Nautilus activation, browser GL readback, a shader loop-bounds test, and the static Chiaki-ng regression. A fresh Chrome session on the HTTPS tailnet URL selected Internet and two CPUs, loaded the media without interaction, and exposed the GNOME Files action on an Apple Metal context. The strict desktop timing gate remains separate.

The deployed HTTPS visual test reached GNOME in 185.786 s, opened and closed two actual Nautilus windows and recorded the changed pixels. Screenshots verified manually. The second window appeared before its directory contents completed. The run failed the performance targets. The full desktop remains incomplete. The browser no longer asks for a file unless media=local was explicitly requested.

Continued optimization after 8e0ebc1. Measured cache turnover and dispatch counts in browser workers. Added direct table calls, validated two-way block links, larger per-process main-thread caches for GNOME and Nautilus, and a resident scalar memory path. The first executable-remap test found a stale mmcheck fixture in the incremental build. Repacked it and verified execution after each permission change, rewrite, remap and fork. The page mapper sanitizer run, 58 automated tests, shader and GPU tests passed. The visual test correctly returns failure for the slow desktop despite completing two open/close cycles. See BENCHMARK_RESULTS.md.

## GTK, threaded fork and GDM

Built a matching kernel and ARM64 translator, enabled a separate Wayland EGL library for GTK and deployed the three components together. GDM runs through systemd with virtual-terminal forwarding and the Ubuntu PAM stack. Local session tests reached a real seat0 user session, GNOME Shell and a Wayland socket. The two-CPU managed tailnet run encountered a kernel RCU stall. The direct launcher produced two GTK-rendered Nautilus open and close cycles on the tailnet on one CPU. Strict timing assertions failed.

The regression run passed 63 Node tests, page sanitizer checks, native GTK, Clutter keyboard/pointer, GL and media checks. The corruption check initially sampled xterm before its failure text was painted. It was fixed to wait for the expected message, and the live test then verified rejection after three attempts. See evidence/ubuntu-iso/gtk and BENCHMARK_RESULTS.md.

## Tracing and memory comparison

The opt-in collector now combines kernel scheduling and memory counters with JIT statistics, browser CPU stack samples, process and worker events, image reads, GTK WebGL presentation, guest D-Bus acknowledgements and pixel transitions. Active GDM verification now runs after timing rather than launching runuser and systemctl repeatedly. Systemd commands are still used once to verify an active session when the timed test finishes.

Both matched direct-session pairs completed the real Files open/close workload on the tailnet. They failed the latency gate. A small access optimization reduced median shared-read time in an ABBA browser comparison by about 40%, while launch-to-visible-Files time remained near 169 s across both unprofiled runs. See PROFILING.md and the reports under evidence/ubuntu-iso/trace.

## Persistent GDM and AVD

Deployed passive boot stages and explicit hardware context failures.
Persistent and disposable profiles now share the unsupported portal and
audio service masks. This limits applications that need these services.
The persistence reload test passed, as did 73 regression tests. The
managed mobile acceptance test failed. The AVD reproduced the 686 MiB
guest memory screen, connected WebGL and then lost its renderer before
the first frame. See BENCHMARK_RESULTS.md. No physical device was tested.

## Multiplexed workers and shared JIT code

The browser now schedules multiple Linux tasks on each JSPI worker.
Cross-process compiled blocks use the effective entry address and bind
against each instance's own tables and memory. Common cold instruction
chains have reusable direct-call Wasm functions. A recurrence filter and
execution counters control promotion into the optimizing tier.

Three successive local scheduler stress runs and a tailnet rerun passed
after the wait changes. A one-vCPU guest multiplexed more than 50 tasks
on one scheduling worker and a boot worker. The standalone compiler,
network, memory-tool and guest regression run passed 90 tests.
Both managed Mac runs reached GNOME through GDM and drew and closed
real GTK windows twice on Metal. Neither reached the latency targets.
See BENCHMARK_RESULTS.md for measurements and caveats.

The final AVD reload showed two nonblank GNOME frames and two real
Nautilus open and close cycles on the hardware-backed emulator. The
second frame was observed at 253.3 s. All three latency gates failed.
The browser stayed at six Kiln workers. WebGPU compute and scanout
were separately verified on Apple Metal. The last status-label change
keeps the WebGL renderer visible when an independent WebGPU probe fails.

## Lomiri and Qt mobile

Deployed the independent Ubuntu Touch profile at /?distro=ubuntu-touch.
The full browser tests showed the wallpaper and four Suru dock icons, opened
Calculator via the guest launcher and entered 7 + 2 = 9 on Mac and AVD.
File Manager showed Documents, Downloads and Pictures on the AVD in the
preceding trial. The image provides a dedicated persistent overlay.
Rebuilding, measurement methodology and renderer limits are documented
under userspace/touch, graphics and BENCHMARK_RESULTS.md.

An initial software Qt client failed before painting. A standalone POSIX
job manager and separate hardware EGL driver for Wayland now support the
normal launch path. A prior Android graphics crash at first presentation
prompted a WebGL readback path. The user sees genuine guest pixels in
either case. The deployment check confirmed the served kernel and init
match the build. The existing Ubuntu ISO save and reload test also passed.

## R44 • 2026-12-29

Browser Fetch is live by default. The managed tailnet site serves static
assets with its optional relay disabled. Node transports remain opt-in.
The first Ubuntu Touch update ran out of APT cache space. Preallocating
64 MiB for metadata and streaming framed downloads allowed main and universe
to load. A stale harness assertion rejected APT 3's numeric install summary.
After correction, clean Mac and AVD reruns verified package selection,
dpkg, execution, curl byte equality and sync. A second ARM64 package from
universe ran on Android and both programs worked after an offline reboot.

101 regression checks passed. The static Chrome Qt smoke test reached the
menu with zero missing assets. Base, Alpine and Debian curl checks and
offline switching passed. The ordinary browser's Chiaki discovery timed
out locally without a relay. The [CloudFront export](evidence/browser-fetch/export.json)
has 6,286 files. All 6,259 manifest references validated against the
hash-checked chunks. No public publishing took place.

## Kiln OS • 2026-12-30

Both modes use the new Alpine image. The console and GUI read and write
the same per-origin ext4 overlay. Their cold-boot initramfs was reduced
from 14.2 MiB to 4.5 MiB. Reducing the root chunks to 256 KiB cut the
amount of unrelated package data fetched during launch. The custom
Xvfb build no longer links Mesa and LLVM for the X server. Clang can
still load LLVM from the guest disk.

The Android emulator initially used software scanout. The WebGL 2
compositor and narrow layout then passed the GPU-required run. The
independent Mac pixel benchmark reached the first screen within the
5 s goal. Window launch times and Android latency still need work.
The tests exercised a real Git commit across the profile switch, XTest
input, the phone input adapter, theme changes and Yazi. The HTTPS
tailnet served the new release with server networking disabled.

The original ARM64 musl executable started with private file mappings
and a larger cache. OpenCode's native child service took longer than
the standalone launch deadline. A guest-only readiness check resolved
the subsequent authentication and cold HTTP handler timeout. The
interactive client reached its prompt on Mac. A model round trip is
still open. The new CLI tests passed alongside the regression suite.
No AWS deployment was performed.

The strict single-CPU OpenCode retry timed out with the connection
overlay visible. Using two CPUs and inspecting the guest's own logs
showed a series of slow event-stream connections, then a successful
connection, visible unsent text and an operational command palette.
The release uses the stock JIT. Browser Fetch downloaded the public
OpenRouter model list. No model request was submitted.

## R48–R51 • 2026-12-31

The Rust server replaced the previous Node desktop service on the
private tailnet. A copy of the existing private disk was used for the
new service. The old data was retained separately. The original
browser-only distribution is still available independently.

Initial Chromium runs hit large inaccessible memory reservations and
slow background services. Sparse mappings and a restricted launch
configuration allowed a real page render. The first direct Rust WebRTC
offer connected the data channel but sent no pixels. Adding the track
before receiving the offer fixed the missing media source. After the
compiler's cold re-exec optimization, the benchmark parser had to account
for two kernel reports. Its repeat runs verified distinct guest boot IDs.

Two authenticated viewers successfully alternated control while watching
the same machine. Qwen and manual input appeared together in the guest's
Chromium window. A separate isolation run admitted two users, refused
a third, expired the two leases and retained the broker. The Nix layer,
private disk lifecycle and portable release passed integrity checks.

### Disposable NixOS requests
Built and booted the trimmed generation and optional signed package closure.
Reworked guest submission after a short command closed before the broker
sent EOF. Repeated invocation, state rollback on failed exit, gateway auth,
parallel users, RSS and timeout rejection, cold restart and late disk
ownership passed. Verified both deployed profiles through private Tailscale
Serve with Chrome. The interactive shell kept its variable and PID across
reconnect. See [measurements](evidence/nixos/) and [operations](server/TASKS.md).

### Initialized application publication
The zero-reserve Python restore ran on the Mac and on private Tailscale
Serve. Eager copying gave 633 ms median. Private EROFS mappings and a
direct session init reduced this to 438 ms. Avoiding CPython teardown in
the demonstration handler brought six serial requests to 233 ms median.
Validated separate workspaces and rejection of corrupted or unsupported
state. OpenCode remained live through a separate restore workload.

### Multithreaded OpenCode server
Published v1 in the private kiln-opencode Docker volume. All three paging
modes passed one, two and four concurrent restores after the source exited.
Fixed PID collisions by reserving low PID space for the controller and
corrected a demand-pager stall after interrupted page copies. The Python
client created two independent sessions, closed them, and saw an empty
database on a third restore. The operator console reported the Wasm
kernel architecture and ARM64 OpenCode executable. No guest remains
running for this profile. The benchmark includes authenticated response
time and per-namespace PSS. See [operations](server/checkpoint/live/README.md).

### Portable OpenCode
Replaced process-level capture for this profile with Wasm continuation
capture across Linux, user processes and worker threads. An early attempt
to transform Wasm exception handlers failed. The supported profile uses
the distribution ARM64 shell and waits for temporary Wasm programs to
exit. An activation script newline bug stalled two development publication
attempts. Fixed and reran a complete publication. Verified archive hashes,
independent session creation and listing, cross-OS startup and zero-pool
latencies. See [test evidence](evidence/portable/).
