# Remaining limits

- **Runtime coverage.** The ARM64 runtime requires JIT compilation for every block. Unsupported encodings fault. AArch64 syscall and extension coverage remains incomplete. Signals, shared-memory atomics, clone and futex behavior have bounded test coverage. The 48-bit translator uses a 1 GiB guest backing arena, up to 4 GiB of reserved mappings and a software cache. CPU execution slices within one translated multithreaded process are serialized. The underlying Wasm32 kernel requires physically contiguous vmalloc allocations.
- **Performance and apps.** The one-second cold boot target is unmet. Desktop and systemd startup can take minutes. Ubuntu reached multi-user.target but some services failed in test boots. Stock Node, Python and OpenSSL worked on Alpine. npm --version exceeded its 350-second retest deadline. The application suite does not establish compatibility with every distro program, full apt transactions, Firefox, Chromium, Zed or Xfce.
- **Graphics.** The guest EGL/GL/GLES driver is a programmable WebGL 2 subset. Vulkan supports a compute subset, without Vulkan graphics pipelines or presentation. X11 uses an 800×600 framebuffer. The build does not provide a general Wayland compositor, full Mesa/virgl, arbitrary desktop 3D applications or complete video acceleration. VA-API decode covers VP8/VP9. Physical capture, USB, Bluetooth and serial equipment were not available for testing. See the device-specific docs for supported profiles.
- **Network.** Ordinary browser guests use Fetch. They need CORS-enabled HTTPS endpoints. Arbitrary guest TLS, public TCP/UDP, SSH, Remote Play, private LAN access and guest tailnet membership are unavailable in that mode. Ubuntu Touch APT depends on the chosen mirror's CORS policy, synchronization and available disk space. Larger packages and maintainer scripts may require services or ARM64 functionality missing from Kiln. Node retains opt-in public IPv4 and Wisp modes.
- **Storage and SDK.** Disk persistence is separate from live process state. No live VM snapshot/restore, OPFS migration, arbitrary remote root disks, guest-to-host command registration, x86 user translation, or complete API parity. The persistent disk is 128 MiB. Use trusted code and dedicated mount directories.
- **Release.** This is a private experimental build. No complete IP clearance, hostile-workload assurance, multi-day soak, cross-browser certification or remote CI run. Tailscale service jobs are scoped to this macOS login. A reboot or logout can stop the service.

R19 needs an awake, linked console and user-entered pairing details for end-to-end verification. The verified PS5 returned standby. The full Qt AppImage faulted at startup in the ARM64 guest (exit 139). The separate libchiaki client avoids the Qt path. It supports directly reachable addresses and lacks PSN traversal, wakeup, advanced controls and saved pairings across reloads. See userspace/chiaki/README.md.

R20 supersedes the initial AppImage startup failure. The 1 GiB backing arena, guest FUTEX_WAKE_OP and GLX changes let the unmodified executable draw its interface. A trial also stopped with a generic worker failure that did not repeat consistently. Even with caches, the first populated frame took minutes and was clipped. Software rendering at this speed is unsuitable for gameplay. The browser relay cannot forward broadcast discovery or IPv6. The direct host path in the original GUI has not been validated. A full accelerated guest graphics path remains open.

In the diagnostic run with visible Chiaki-ng content the canvas later went black and the test stopped before its planned endpoint. No specific cause was captured. Stable GUI operation is unresolved.

R20's historical server relay is no longer used by browser builds. Installed devices with native sockets can reach an individually selected console.

The original R21 build accelerated playback only. R22 replaces its slow Mesa menu path in the accelerated build. Live console testing is blocked pending console access and a user-entered pairing. The accelerated Qt build requests H.264 at 720p60. The browser must support WebGPU and WebCodecs. No full guest graphics acceleration is implied.

R22 still requires tens of seconds to initialize the Qt process. A cold dialog can take several seconds. The menu uses Qt's software scene graph to produce browser commands. Font shaping, image preparation and some unsupported effects can consume guest CPU. Hardware rasterization depends on the browser and device. The Qt build bypasses first-launch PSN/Steam onboarding and animated page pushes and pops. It does not provide a general-purpose guest GPU driver. The stock X11 fallback retains its earlier performance limits.

A tab opened at a normal HTTPS origin cannot initiate console-native TCP and UDP connections. Chrome requires a supported installed IWA with local network permission. The Android package requires a compatible ARM64 device. No NAT traversal is provided. Reachability, registration, GPU video support and sustained play are distinct checks. Public distribution of the package has not been cleared or performed.

On the 4 GiB Android emulator the ARM64 Linux CLI discovered the PS5 but the Qt process exited with a Wasm executable-memory warning. A baseline-only Gecko variant reproduced the problem. Treat the APK as experimental. Chrome desktop IWA successfully rendered the menu and received the direct console discovery reply.

The Ubuntu Desktop metapackage is installed without recommended extras. JWM is the active graphical shell, and the session uses Xvfb at 1024×640. GNOME Shell, a full systemd graphical login, accelerated 3D and arbitrary desktop application compatibility remain unverified. The separate Ubuntu shell profile still offers systemd. Application startup can take seconds. The installed console-only bundles do not include Ubuntu. The static site has no general-purpose socket backend. Public Internet mode still enforces the configured address and port policy.

Ubuntu WebGPU composition does not accelerate Xfe process creation, ARM64 code translation or all application drawing. The GNOME diagnostic path remains incomplete. Four virtual CPUs produced an RCU stall. The one-CPU test initialized Wayland, Clutter input and the browser EGL connection but did not yield an interactive GNOME frame. D-Bus activation of several services reported errors. See userspace/gnome/README.md for the separate checks.

R29 • GNOME's threaded processes cannot fork a private address space in the current Wasm port. The architecture rejects the copy with EOPNOTSUPP when other tasks can write to the same memory. This affects ibus and Glycin's sandboxed wallpaper decoder. Removing that guard would allow a torn memory snapshot. The current kernel config also lacks seccomp. A safe multithreaded snapshot or a compatible spawn mechanism and sandbox support are needed. The direct launcher lacks a systemd user manager, and PolicyKit, UPower and calendar service failures were observed. No desktop performance claim is supported.

Updated GNOME status. Rendering and Files window creation now work in Chrome, but interactive latency fails the performance gate. The browser driver accelerates Mutter's surfaceless composition. GTK has no accelerated Wayland EGL window path on this device. Nautilus skips the incompatible distribution Vulkan ICDs. GNOME lacks GDM screen locking, and wallpaper decoding and some icons still fail. The service changes start PolicyKit and UPower, but full desktop authentication and all services remain unverified. A safe multithreaded fork still requires a coordinated stop of guest memory writers and compatible libc fork handling. The FIFO gate addresses starvation, not that snapshot problem.

Direct dispatch removed the per-hit JavaScript boundary. The desktop still executes substantial translated application, graphics and session startup code. A large host memory footprint remains, especially in the main browser renderer. The desktop should stay experimental. The measured latency improvements do not resolve multithreaded private fork, missing GDM or Wayland client hardware rendering.

## GTK and managed login release

The older blanket fork rejection is resolved for the build-pinned ARM64 translator. Other Wasm modules still cannot privately clone with live siblings. The child can retain scratch and stack allocations until exec or exit. Some guest signals can interrupt blocked waits despite SA_RESTART. Rebuild the kernel and translator together. Do not mix releases.

The production GTK driver now supports a single Wayland EGL window and reads pixels back through guest SHM. It has limited texture formats and shared state across context handles. It does not provide a complete Mesa or Vulkan window system. The direct browser launch misses all three latency thresholds. Concurrent sessions showed RCU scheduling stalls and a Files timeout. The managed tailnet attempt reached Mutter and encountered a kernel stall in GNOME Shell with service watchdog timeouts. It was stopped after recording this failure. See [console excerpt](evidence/ubuntu-iso/gtk/gdm-stall.txt).

Bubblewrap could not isolate the external Glycin image decoders. The new launch configuration excludes those decoders to avoid running them unsandboxed. Wallpaper, icon and thumbnail rendering can be incomplete. The GDM experiment uses automatic login and selected systemd units. PipeWire failures, limited service isolation and missing desktop services remain. The guest is unsuitable for untrusted workloads.

The older service polling was costly (a guest runuser instance accumulated roughly two minutes of scheduled time), but the managed stall reproduced with polling removed. The passive trace showed graphical.target at 39.0 s, the first scheduler stall warning at 131.5 s and no second desktop frame within the subsequent 300 s observation limit measured from kernel readiness. The observed worker time includes host descheduling. One CPU last selected at-spi2-registr for 193.5 s without a recorded switch-out. This is not sufficient evidence that this task caused the stall. Late compilation group wall times rose sharply. GDM remains opt-in. The 30/2/1 second objectives are unmet.

The default persistent GDM link failed in an 8 GiB Android 14 AVD. The
renderer logged an out-of-memory mmap failure after GPU initialization
and before any desktop frame. The last system memory sample before the
crash still showed 1,685,460 KiB available. Address space, mapping counts
and allocation size remain unresolved. This does not establish that a
physical phone hit the same limit. No successful mobile GNOME claim.

### Scheduler and rendering follow-up

The old 65,530-map crash was avoided in multiplexed trials. A contended
IRQ polling loop and intermittent two-vCPU launch timeouts motivated a
host task yield and bounded wait predicate rechecks. Repeated tests now
pass but they do not rule out other scheduler races. An earlier kernel
wrapper per task caused significant external memory pressure. In short
Chrome traces, major collections went from 99 to 2 in 1.8 s samples taken
at different boot stages after moving to one kernel wrapper per lane.
Those observations do not isolate an exact causal effect.

The desktop still does substantial work after GDM reaches its target.
Missing icons and incomplete folder contents remain visible. The slower
tests include host contention and different session services. A fresh
desktop remains far above the target. The direct, JSPI and dedicated
modes do not provide a hostile-guest security boundary.

The successful Android trial used an emulator with host graphics.
An earlier attempt hit a native Android Chromium GPU process crash.
Hardware WebGL is verified on the reload, but mobile WebGPU and full
folder contents have not been established. Testing reached the desktop
with the compact option. Normal desktop performance and physical memory
consumption still need work. The sampled Android peak during Files was
6.30 GiB resident. The earlier mapping failure did not recur in that run.

### Lomiri on mobile

The phone UI and Calculator run end to end, but cold boot and app launch
remain slow. The status bar lacks full phone hardware services, gestures
are limited to one pointer, and there is no validated telephony, OSK or
multi-touch path. This image integrates Lomiri on Ubuntu ARM64 under Kiln.
It is not an official UBports phone installation. No physical Android
handset was tested. A prior internally LZ4-compressed disk trapped during
boot, so the delivered disk uses plain EROFS with independently compressed
HTTP chunks. The normal GPU-backed profile is the tested configuration.
Direct X11 app boot and forced software graphics are unverified diagnostic
modes. See graphics/README.md for unsupported GL features.

## Kiln OS

The Mac desktop reached the 5 s target in the measured runs. The Android
emulator missed both boot goals. New xterm and Files launches exceed
their targets. Browser worker memory and the OpenCode cold start remain
large. Kiln does not persist ARM64 machine-code caches across reloads.
The phone seat has a fixed boot-time geometry and limited keyboard
translation. The compositor accelerates window assembly. This does not
provide GLX or arbitrary desktop GPU acceleration. Physical handset and
Safari behavior remain unverified. Tool installation alone does not
establish that every npm, language server or remote Git workflow works.

The guest's private OpenCode API and client need substantial compilation
time. The screen can go blank when the client changes terminal mode.
Model authentication, streamed answers and model-driven edits have
not been tested. The provider helper is limited to a compatible HTTP
API on a CORS-enabled HTTPS endpoint in browser mode. Treat the guest,
project configuration, mounted directories and all programs reading
credentials as trusted.

The strict OpenCode browser retry authenticated the private service
in 81 s. The TUI subsequently reported a lost connection to that guest
service. It timed out before the unsent draft/command-palette assertions.
[Screen](evidence/kiln-os/opencode-retry.png) · [Timing and blocked request log](evidence/kiln-os/opencode-retry.json).
No request to a remote provider was made during this check.

The [two-CPU trial](evidence/kiln-os/opencode-two-cpus.json) recovered
and accepted input. The extended startup and repeated internal
connection timeouts still preclude a reliability claim.

## Rust service

There is no reusable full-desktop memory file. A frozen process consumes
RAM, requires a live host, and belongs to one user once assigned. A cold
return after expiry restores files only. The active host uses native
threads and Wasmtime stacks that cannot be safely cloned by forking.
The compiled cache is sensitive executable material, local to a trusted
host. See [startup modes](server/README.md). No cross-host live migration,
hard parent-crash recovery, public tenancy security certification or
load validation above two real concurrent machines is claimed.

The workstation remains Alpine with an additional immutable Nix store.
The browser runs offline with its Chromium sandbox disabled. No arbitrary
Internet browsing, AI-provider round trip, AT-SPI desktop, remote physical
phone latency or TURN fallback was verified. Wasm limits do not enforce
a total server RSS budget. Scope the service to trusted users.

### Per-request NixOS limits
Pristine warm guests require RAM and replenishment. Portable checkpointing
stops before worker startup. It cannot restore live systemd or Python stacks.
Fresh Python startup and ext4 mount costs remain material. The memory
watchdog samples active requests and cannot enforce a hard host limit.
User storage needs external retention and quotas. Guest programs are
trusted by the operator. Public hostile multi-tenancy, cross-host failover,
sustained load and full distribution license clearance remain unverified.

### Initialized process checkpoint
The Python image resumes one compatible ARM64 process in fresh Linux.
The portable format excludes multithreaded OpenCode. A separate Linux
process checkpoint supports it on the tested server. Template state can retain secrets, hash seeds and stale resources.
Only publish audited, secret-free cooperative handlers. Service startup,
Linux boot, demand faults and JIT compilation remain measurable. The
host still requires Rust binaries and Wasmtime for its platform.

### Server process restore boundary
The Linux supervisor needs elevated checkpoint capabilities and relaxed
seccomp. The operator console and Python client are for a dedicated trusted
host. The guest has private loopback only. There was no model-provider
inference test. The internal password and some process state are cloned.
These artifacts contain native state and do not run in browsers or on
unrelated hosts. No public multi-tenant gateway is connected to this
operator interface. API readiness still takes seconds and exceeds the
process restore time. See server/checkpoint/live/README.md.

### Portable OpenCode limits
The new Wasm checkpoint supersedes the single-thread limit for this
server workload. Browser, SMP, GPU and external-device migration remain
untested. A compatible host and per-machine compiled-code preparation
are required for the measured latency. Session creation still takes
seconds. The guest-internal credential and application random caches can
repeat, including suffixes of OpenCode session IDs. Use independent
host identity and authorization. Never publish these private templates.
The operator profile is not connected to the public broker.
