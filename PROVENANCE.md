# JIT-only build · 2026-12-27

The kernel remains based on the independent Linux Wasm port pinned below. Additional local source files add process ABI changes, four-level guest translation, kernel shared mappings, input configuration, V4L2 capture and Linux USB/IP and Bluetooth integration. The kernel served at verification was 8,423,740 bytes, SHA-256 0de76e92521d57c6d323d48a5cc9d9fa48637a9d7ed43a81fa4068d594259478. The runtime now builds operation-specific Wasm intrinsics from the pinned Apache-2.0 ARM64 source. The JavaScript block emitter, guest thread bridge, loader changes and page cache integration are original local work. The upstream execution loop is excluded. See arm64/core/NOTICE and arm64/core/LICENSE.

Other additions include ws (MIT), @mercuryworkshop/wisp-js (LGPL-3.0-or-later) and naga-wasm (MIT option), pinned by web/package-lock.json. The build copies notices for the browser libraries. The graphics build uses Khronos headers, Debian's Vulkan loader, libva, libdrm and libvpx build tools. See graphics/README.md, its build scripts and guest-installed notices. Root filesystem contents and application licenses vary by distro. Base image digests are in container/images.mjs and the distro Dockerfiles. Some package installations resolve current signed packages at build time, so byte-identical future rebuilds are not guaranteed.

The public behavior descriptions supplied by the user were used as acceptance criteria. Agent sessions worked on syscall compatibility, guest graphics and devices, and networking and filesystems. The coordinator integrated the runtime, memory model, JIT, process bridge, UI and private deployment. The isolated published reference package was used only for black-box comparisons. The previously documented shared host limitations remain. No claim of clean-room certification or complete redistribution clearance is made. The browser endpoint is private. The public Internet relay is opt-in and accepts the configured Tailscale identity only for remote access.

## Historical provenance

# MMU, ARM64 and WebGPU build · 2026-12-27

Linux 7.1.5-kiln was built from the tombl/linux source pin below with local GPL-2.0 kernel changes in kernel/mmu.patch, kernel/guest-mm.c, kernel/guest-mm.patch and kernel/display.patch. The final kernel is 5,837,372 bytes with SHA-256 f60d8ba878911dbf5650dcf3b9a87459b27f75f9b148f3e5b8fbde8123045dd0. Verified against the static site using Tailscale. The kernel config and tests are in evidence/linux. The Wasm port and machine host are independent upstream dependencies. These are substantial existing components.

The ARM64 interpreter links an adapted CPU core from [arm64emu-user](https://github.com/sylirre/arm64emu-user/tree/90fe88ca71794d29eecddc4b8925d68b79a2c342), Apache-2.0. The build script checks the source archive, excludes diagnostics and uses original local memory, ELF, syscall and process integration. The ARM64 interpreter is a guest process separate from Linux. See arm64/core/LICENSE and NOTICE and the [implementation notes](arm64/README.md). The [Linux Wasm musl port](https://github.com/tombl/musl/tree/ecd1eb4a68c81b52f8085bb8b38cb94f2502929b) and LLVM compiler runtimes supply C toolchain support. Its notices are in arm64/musl.COPYRIGHT. Guest systems use official ARM64 Alpine and Debian filesystem images pinned by digest, plus the Lowland package inputs described in userspace/README.md. Extra ARM64 BusyBox and loader files are hash-checked by arm64/build.sh.

The device code, guest WebGPU client, WGSL shaders, framebuffer shadow changes and tests were developed here. Independent sessions handled the MMU kernel port, ARM64 research, display, web GPU pipelines, guest assembly, filesystem integration and audit. No reference implementation source was used. An isolated reference binary comparison was rerun with the release identified below. Earlier shared-host isolation limitations continue to apply.

The site runs privately within the tailnet. Distribution outside this environment requires further third-party licensing review, including matching source, notice and build-script availability for Linux, guest programs, compiler runtimes and bundled OS packages. No definitive legal or security assurance is made.

## Earlier direct Wasm milestone, superseded

# Direct Wasm build · 2026-12-27

Kiln uses the separate [tombl/linux port](https://github.com/tombl/linux/tree/2dc59bc784d3e6fbc11ae085bd62d301e9d44a94), built from source under Linux GPL-2.0 terms. This is an integration of an existing kernel port. The default system includes no source or binaries from unkernel. Kernel source digest, container base digest and build flags are recorded in kernel/. Build tools come from Debian repositories. Two local source builds yielded identical 5,124,248-byte modules with SHA-256 43bb9bede7790d5790b3d6c05c477bf771ac3d3d62b6e45167e8594db7173a2d. The Tailscale-served file matched.

[Lowland](https://github.com/tombl/distro/tree/2d78b2e2e68d6eaf2b3ebfd138e242bfec2a7edd/packages/lowland) supplies the host through its MIT JS/TS sources. The integration patches paths and a memory setting in generated copies. See web/assets.js and web/README.md. Lowland, xterm and fit-addon notices are copied into the web build. The boot filesystem uses a precompiled Wasm BusyBox with applet links from a digest-checked Lowland image. See userspace/README.md for provenance and source caveats. The separately authored startup script, CLI protocol, browser integration, build and tests are local work.

This private deployment is restricted to the tailnet. Before any broader distribution, review and provide complete corresponding sources, build materials and notices under the applicable licenses, including for the exact BusyBox artifact. No legal clearance is asserted. Independent sessions handled the browser, CLI and userspace. The coordinator built the kernel and operated the comparison. The same shared-host isolation limits described below apply.

## Historical record for the superseded implementation

# Provenance and boundaries

Local engineering record, 2026-12-26. No legal clearance is implied.

## Transfers

- Functional researcher examined the [public project overview](https://github.com/pithings/unkernel#readme). A separate license reviewer checked [terms](https://github.com/pithings/unkernel/blob/main/LICENSE) and [component notes](https://github.com/pithings/unkernel/blob/main/THIRD-PARTY.md). The context reviewer approved behavior contracts R1–R6, then R7–R11. Q1–Q3 are local validation criteria. API identifiers, launch options and observable results were used for interoperability.
- Independent sessions with conversation inheritance disabled handled research, terms, context review, CLI, browser, validation and performance, security tests and final audit. The coordinator selected the Node architecture, implemented the runtime and guest helper, and operated black-box checks. The browser implementer made independent browser architecture decisions. No reference checkout, implementation source examination, code translation or reference asset transfer was requested or used. No contamination incident was identified.
- The coordinator saw public documentation and black-box results. A fresh local Git repository was initialized. Private mode-0700 temporary research and audit directories were created separately. The reference npm package was installed outside this repository with lifecycle scripts disabled and a separate npm cache. The package was executed only through its public interfaces using a Node 26 container with a read-only filesystem and research mount, tmpfs for temporary files, no network, no Linux capabilities, no-new-privileges, 2 GiB memory and 64-process limits. The Docker daemon, OS account, agent tools and potential caches remained shared. Credentials, retrieval, machine-wide memory and provider retention could not be independently isolated. No provider history deletion or forensic clean-room guarantee is asserted.
- Reference release 0.3.0-261211-8c60aa6. npm integrity sha512-jT9F0JIsmmdXmi2217tgIWDaE5HtquEUkrlj8mhFLBdKhTqlXebkZUqVgoavG6YUThvKMOQB9dnZreEOrpn+8g==. Public package license metadata and upstream notices identify a mix including MIT and GPL-2.0-only. The reference package is excluded from the product and its build. Similarity analysis against protected source was not performed.
- Tests, comparison fixtures, control protocol, CLI, terminal design, icon and local server were authored here. Tests use fixed workloads, temporary fixtures for unit boundaries, real Linux integration sessions and real browser boots. The initial SDK shell adapter lacked deadline support. Its timeout discrepancy is preserved as a harness finding. Current adapter rejects that invocation.

## Dependencies and distribution

- Go toolchain and standard library, BSD-style terms. Go module creack/pty 1.1.24, MIT notice in THIRD_PARTY_PTY.txt, pinned by go.sum. Node built-ins on the host. No production Node packages required by the container engine. Docker and the host kernel are independently installed infrastructure.
- Official Docker Hub BusyBox 1.37, Alpine 3.22 and Debian bookworm-slim root filesystems are fetched by digest in images.mjs. Individual packages have varied licenses, including copyleft. No root filesystem is checked in.
- Browser dependencies are locked in web/package-lock.json. v86 is BSD-2-Clause and xterm.js is MIT. Vite and Playwright are build/test dependencies. See [browser provenance](web/README.md) for exact assets, notice files, firmware and image limitations. Firmware and Linux with Buildroot are fetched by verified digest, excluded from version control and served only on loopback by the supplied server.
- Review component notices, matching GPL/LGPL corresponding sources, scripts and redistribution obligations before distributing binaries, publishing a container or hosting the browser bundle for others. The third-party guest images have no exhaustive source-offer or license audit here. Trademark, patent and jurisdiction-specific questions remain open. No outbound publication or remote deployment was performed. The owner has not selected a license for the new code.

## R19 • Chiaki-ng

This is integration of an upstream application library explicitly requested by the user. No unkernel code was imported. The ARM64 AppImage v1.10.1 (SHA-256 e5d50f615f286e5ef8d6351ecc3710712a80d84bde6b7aacbe9941b87e5d9674) was used for exploratory testing only. The deployed client links Chiaki-ng f30da0aaeb96fc0026cc03683153f682352e7d7c and pinned submodules with a musl build adaptation. Its bridge and UI were written for Kiln. See userspace/chiaki for build inputs, AGPL terms with OpenSSL permission, and the source archive generator. Alpine packages are version-checked against source recipes during packaging. Public redistribution and complete downstream license compatibility have not been legally reviewed.

The libbuild, console and client sessions shared this checkout with the browser implementer. They had access to Chiaki-ng as an application dependency. Only the main session contacted the authorized PS5 for discovery. Media fixtures are generated locally with FFmpeg. No pairing credentials are stored in source.

R20 uses the verified ARM64 v1.10.1 AppImage described above as an application dependency. The GUI builder extracts the original executable and bundled libraries without modification. Kiln supplies its own launch script and font configuration. This private test image includes upstream assets, system packages and licenses. Complete corresponding source and notice obligations need review before public distribution.

R21 builds the upstream v1.10.1 Qt application from the same pinned source, adding a Kiln C media extension via CMake and GNU linker wrappers. This executable differs from the official AppImage which remains separately installed. Distribution dependencies come from Debian trixie. Qt WebEngine, Steam shortcuts, Steam Deck integration, Speex and Setsu are omitted in this build. The page links an archive of the application source, build integration and output scripts. The video fixture is generated with FFmpeg testsrc2 and the audio fixture is silence. Distribution review remains open.

R22 adds an independently written Qt paint engine and guest/browser command transport. prepare.py creates a build overlay from the pinned Chiaki-ng sources for the window lifecycle, startup prompt and navigation behavior. It leaves the upstream Git checkout unchanged. The corresponding Qt source download contains the integration and upstream source tree. The painter, menuweb and shrink agents shared this working directory. No PSN login, console pairing or permanent address submission was used. Screenshots retained in the repository exclude live console identifiers.

For R23 the direct, iwa and android agents used the same shared project checkout. Chrome packaging uses wbn, wbn-sign, Resvg and mime with versions pinned by iwa/package-lock.json. The Android build uses GeckoView and Gradle. Private signing material is stored outside tracked sources and static assets. The installed clients bundle the previously documented guest and source files. These are local development artifacts. Distribution notices, corresponding sources and downstream application license obligations still require review before public redistribution.

The Ubuntu desktop image builds from the pinned Ubuntu base in userspace/ubuntu.Dockerfile. APT supplies Ubuntu Desktop 1.577, its dependencies, X11 applications, JWM and the distribution's wallpaper. ImageMagick scales the packaged wallpaper for Xvfb. The active window manager builds from Ubuntu's JWM 2.4.6 source archive with its SHA-256 pinned in userspace/ubuntu-gui/jwm-build.sh. The build omits Pango and removes one tray event discard. The source archive ships in the guest and the build script records the modification. The new XDamage transport and browser integration are local work. Verify all Ubuntu package license and redistribution obligations before external distribution.

The xcomposite and gpuwindow sessions implemented the guest and browser compositor components. The gnomeboot session tested the installed GNOME Shell and implemented its launcher and Clutter input adapter. They shared this checkout. Ubuntu's Mutter 51.0 source from the distribution was consulted for EGL and virtual monitor interoperability. The new driver code uses existing Khronos headers. No unkernel implementation was consulted.

Ubuntu ISO work used Canonical's [26.10 release](https://cdimage.ubuntu.com/releases/26.10/release/), signed manifest and locally verified installation media. Signing key 843938DF228D22F7B3742BC0D94AA3F0EFE21092. ARM64 ISO SHA-256 9242a38c47eb53a5beb153c249d4843e4366f8955e9b972663e4ab7989311e9f. The published index contains offsets, sizes and hashes. It contains no ISO payload. The initramfs adds dbus-daemon and its matching libdbus from the project's Ubuntu 26.10 container for direct session startup, with the package copyright notice in /opt/gnome. Review D-Bus dual licensing and source availability before redistribution. No reference-project source was used for these changes. No claim of formal clean-room isolation or legal clearance.

R30/R31. No reference-project source was accessed for this iteration. Separate agents worked on JIT compilation, thread contention and GNOME activation in the shared checkout. This was not a technically isolated clean room. The Ubuntu site now serves original distribution filesystem data in 1,941 chunks. The complete ISO remains outside the web tree. Changing the transfer format does not change licenses. Before public distribution, review the Ubuntu distribution terms, package notices, corresponding source obligations and branding. No new third-party library was added. Browser shader tests and Mutter instrumentation are original work. Screenshots show the Ubuntu test session.

Direct dispatch and cache work used the local Kiln sources, real ARM64 guest workloads, the repository's earlier build at 8e0ebc1 and local browser profiling. No additional third-party libraries or external reference implementation were used. The performance screenshots are generated by the local browser test on the deployed site.

R32–R34 used the existing pinned Linux and musl build dependencies, package headers from Debian libwayland-dev and libwayland-egl-backend-dev and the verified Ubuntu desktop image. The loader and libc compatibility changes are maintained as repository patches and build inputs. The GTK EGL library includes the Wayland package copyright notice next to the driver. The native test uses an ephemeral loopback WebSocket and Docker stdio to test the same graphics command stream. The deployed GTK driver uses guest vsock only. Isolated build directories were used by the fork, display manager and compiler agents within the shared workspace. No new reference-project source was consulted. This is not a legal clearance or a claim of provider-side context isolation.

R35 profiling was performed on disposable guest sessions created by the browser harness. The reports and archives use original instrumentation and measurements on the user's test deployment. Worker names use restricted character sets, kernel events omit memory and syscall payloads, and stack summaries omit URLs. The archive retains guest task names and timings. Treat raw traces as potentially sensitive. No third-party analytics service is needed. Chrome's DevTools Protocol is used only when the optional stack profiler is requested.

The linked JIT templates, generated branch additions, GDM unit overrides, sealed frame changes and passive browser startup observer were developed in this workspace. The existing CPU intrinsic generator continues to use its pinned third-party primitives. Mobile viewport checks use the local Chrome engine and Playwright. No Android device was accessed for these tests.

The task scheduler adapter is generated against the repository's pinned
Lowland MIT sources. Kernel wait substitutions are local modifications
to the existing GPL Linux build. Direct-call shapes, adaptive promotion,
the module store and browser memory samplers were developed locally.
No reference implementation or remote runtime was used. Android tests
used a read-only virtual device and local Chromium snapshot 1783409.
Only aggregate process metrics are intended for version control.

## Lomiri profile

The ARM64 disk combines Ubuntu 26.10 archive packages, including Lomiri
0.6.2-3, QtMir and Suru, with Kiln's build and virtual seat configuration.
The [package snapshot](evidence/ubuntu-touch/packages.tsv) records dpkg
versions from the tested Docker image. Repository updates can change
subsequent builds. The launcher binary is rebuilt from the pinned
lomiri-app-launch 0.2.0 source with the POSIX job manager and local
subprocess, environment and lifecycle changes. See
[Launcher](userspace/touch/Launcher). The binary replaces the packaged
library at the same path, so its dpkg version alone does not specify it.
The source archive, build recipe, patch script, changes and license are
included in the guest under /usr/share/doc/liblomiri-app-launch0/kiln.

The image adjusts one QML mouse-presence binding for the nested XTest
pointer and retains the original file and notice under /usr/share/doc/lomiri.
It scales the distribution wallpaper, sets launcher defaults and
precompiles installed QML. Other package notices are in /usr/share/doc.
The Mir GL adapters extend Kiln's existing graphics path. The Wayland
client driver includes the Wayland notice. Deployment is to the requested
private tailnet only. Review corresponding sources, package redistribution
rights, artwork and Ubuntu/UBports marks before public release. This is
not an official phone port or a legal clearance.

## R44 • 2026-12-29

The browser adapter and tests were written for Kiln against the existing
pinned Lowland HTTP/Fetch API. The build adds HTTP chunk framing through
Lowland's stream encoder. No new runtime dependency or reference-project
code entered the build. The mirror and APT reviews used public package
metadata and responses. The shell review inspected Kiln's own artifacts.
These tasks used a shared workspace. No new source isolation is claimed.

Ubuntu Touch downloads new packages at runtime from the [SDU Ubuntu
mirror](https://mirrors.sdu.edu.cn/ubuntu/). APT verifies signed Ubuntu
metadata and package digests. Tests used public GitHub Zen text and ARM64
hello and figlet packages. They were installed on disposable browser
disks and are excluded from the static export. Existing distribution and
source obligations remain. No third-party clearance is implied.

## Kiln OS • 2026-12-30

The Alpine ARM64 image is based on the existing digest in container/images.mjs.
BSPWM, xterm, fonts and developer tools come from Alpine repositories
and npm, under their respective licenses. The deployment retains the
Linux guest package database. The X.Org server archive checksum matches
the Alpine 3.24 xorg-server recipe for 21.1.26. Its license file is
installed alongside Kiln's build. The panel and launch scripts are new
Kiln code. Window transport extends the project's previous X11 integration.
The user interface and guest contain no Omarchy image, configuration or
artwork. The visual and workflow reference was the public Omarchy site.

OpenCode comes from the MIT-labelled @opencode/cli-linux-arm64-musl
2.7.0 package. The Dockerfile verifies the package archive digest and
retains its metadata. Compiler and package versions are listed in the
build recipe or guest database. Alpine dependencies and transitive npm
resolution may change. A complete license review and corresponding source
distribution have not been established. No public OS images were uploaded.
The disk, rendering, OpenCode diagnostics and validation work shared a
workspace. The startup trials used disposable guests and ephemeral
loopback credentials. No model API key or personal repository was used.

The [package inventory](evidence/kiln-os/packages.json) captures the 200
Alpine package records and 43 named Node package manifests found in the
installed global tool trees and OpenCode package. Recreate it with
`python3 userspace/kiln/inventory.py` after building the Docker image.
It records declared licenses, not the entire dependency closure of
bundled executables.

## Rust host and package layers • 2026-12-31

The Rust host implements the Kiln Linux Wasm ABI using Wasmtime.
The runtime, broker, WebRTC and supporting Rust dependencies are pinned
in Cargo.lock files. The VP8 encoder uses libvpx with local color conversion
code. xterm.js is embedded for the console viewer. See the
[Qwen sources](userspace/qwen/SOURCES.md), [Chromium image recipe](userspace/browser/Dockerfile)
and [Nix build](userspace/nix/build.sh). Qwen 0.33.3 is an upstream
application dependency built for Linux ARM64 musl. Alpine supplies Chromium
158. The Nix closure is pinned to Nixpkgs and checked via signed cache
metadata and content hashes. The team worked in a shared workspace on
the existing Kiln implementation and these independent upstream components.
No unkernel sources were required. Test sessions used private guest
files and no model keys. Private machine disks, caches, artifacts and
Tailscale identity material are excluded from Git. Review corresponding
sources, component notices, codec and distribution terms before sharing
the binary bundle more widely. No legal clearance is claimed.

### NixOS runtime
The generation, pack builder, Wasm init, Rust host interfaces, checkpoint
format, function broker and validation workloads were developed in the
Kiln workspace. The NixOS generation agent handled module evaluation and
guest scripts, the storage agent handled chunk publication and packaging,
and the runtime agent handled snapshot and disk ownership. These tasks
shared the workspace. No claim of process-level clean-room separation.
Inputs and package metadata are described in [SYSTEM.md](userspace/nixos/SYSTEM.md).
The closure and manifest hashes matched the recorded builds. Release
payloads and identity-specific state stay outside Git. Package declarations
are incomplete for generated and variant outputs. Check notices and
corresponding source obligations before external binary distribution.

### Application checkpoint
The Kiln ARM64 checkpoint format and publisher were implemented here
using the existing ARM64 CPU state layout and Linux mapping interface.
The guest PID 1 builds on our existing session agent. The storage and
NixOS contributors provided the concurrency harness, app init and
OpenCode live control. The [AWS SnapStart lifecycle](https://docs.aws.amazon.com/lambda/latest/dg/snapstart.html)
and [Python hooks](https://docs.aws.amazon.com/lambda/latest/dg/snapstart-runtime-hooks-python.html)
informed the publication and uniqueness tests. No AWS code or VM images
are dependencies. Process images are private build products. Review the
embedded runtime, imported packages and captured state before distribution.

### Multithreaded server checkpoint
The Kiln launcher, control protocol, entropy helper and benchmark were
developed in this workspace. The guest startup probe builds on the earlier
Kiln live control and the NixOS agent's guest fixture. OpenCode is the
existing ARM64 musl package from userspace/kiln/Dockerfile. The Linux
Wasmtime host was built from the locked Rust workspace. The checkpoint
controller uses Debian CRIU 4.1.1. Dockerfile.demand builds a separate
modified pager from Debian's GPL CRIU source. The change disables background
copy and wakes interrupted page faults. See [CRIU lazy restore](https://criu.org/Lazy_migration).
Keep corresponding sources, modifications and notices when distributing
binaries. The Git tree excludes native checkpoints and internal credentials.

### Portable Wasm snapshots
The new runtime, HTTP activation tool, profile and measurements were
created in this project. Separate agents tested Binaryen instrumentation,
memory mapping and the guest protocol in the shared workspace. The
[Asyncify documentation](https://emscripten.org/docs/porting/asyncify.html)
and [compiled Wasm migration study](https://www.sciencedirect.com/science/article/pii/S1383762125002048)
informed the use of Wasm continuations. The design also considered WAMR
and CRIU. The portable path uses Binaryen 134 at build time and the
existing Wasmtime host. The host now directly uses serde for metadata
and enables sha2-asm on Linux ARM64. Snapshot artifacts are private and
include executable guest software and credentials. Review distribution
rights and notices separately before sharing them.
