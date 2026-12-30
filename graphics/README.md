# Linux OpenGL over virtio-vsock

Run `bash graphics/build.sh` after building the ARM64 toolchain, before
packaging userspace. The build extracts the Khronos EGL, GL and GLES headers
from Debian's libglvnd development packages and generates C entry points
from those prototypes and `web/gl-api.js`. The guest receives a copy of
the source example under `share/kiln-gl/demo.c`.

The browser must provide WebGL 2 for rendering and WebGPU for the viewer.
Run `gl-demo` in the base or dev guest, `gl-demo-arm64` on Alpine or
`gl-demo-gnu` on Debian. Add `--desktop` to request the desktop API and
supply GLSL 330 core shaders. Each program checks shader compilation, linking,
VBO upload, uniform dispatch, a triangle draw and two independently read
pixels. `eglSwapBuffers` presents the pbuffer to Kiln's display.

Applications can include `EGL/egl.h` and `GLES3/gl3.h` and link with
`-lEGL -lGLESv2` or use the desktop subset via `-lEGL -lGL`. Wasm uses
static archives in `/usr/lib`. ARM64 uses a shared driver with the standard
soname aliases, built without a dependency on a particular libc loader.

## Scope

This experimental driver supports one current EGL pbuffer per process,
up to 1920×1080. It implements the programmable subset of GL exposed by
WebGL 2, including shader logs, uniforms, textures, framebuffer attachments,
vertex/index buffers and instanced draws. Desktop GLSL support is limited
to ES-compatible syntax with a version and precision preamble conversion.
Use buffer offsets for vertex data and indices. Client-side arrays, arbitrary
pixel formats, compressed uploads, shared contexts, GLX, fixed-function GL,
window-system integration and full standards conformance are outside this
subset. Texture upload and readback currently use unsigned bytes.

The browser accepts up to four independent connections on port 4281.
Requests use a fixed method table, connection-local object IDs and at most
8 MiB of payload. The protocol is synchronous. Guest shaders run through
the browser's WebGL implementation. Use trusted guest workloads, since
expensive shaders or repeated resource allocations can exhaust GPU time or
memory. Hardware acceleration depends on browser and adapter settings.

After preparing web assets, run `node web/gl.test.js` from the repository
root. Set `GL_PROFILE=alpine` or `GL_PROFILE=debian` to exercise dynamic
ARM64 linking and `GL_INIT=build/init.cpio` to test a freshly built image.

## Vulkan compute

The build also installs `libvulkan.a` for Linux Wasm and an ARM64 compute
ICD, `libkiln_vk.so`, with an ICD manifest, standard C headers and source
examples. The base and dev examples use `vk-demo 37`. Run
`vk-demo-arm64 37` on Alpine or `vk-demo-gnu 37` on Debian. The argument
changes the input values. The program compiles against the ordinary Vulkan
API. The build uses glslangValidator to turn `vector.comp` into SPIR-V.
The guest records a dispatch, submits it, waits for completion, and checks
every output element against a CPU expression.

The Wasm archive and Alpine shared library expose Vulkan entry points
directly. The glibc demo uses the upstream Debian bookworm ARM64 Vulkan
loader 1.3.239.0-1 packaged in `/opt/kiln-gl/lib/gnu`. The loader finds
the driver through `VK_DRIVER_FILES`. The test includes a negative control
that hides this manifest for one process. The loader's license and the
Khronos headers' license are installed in `share/licenses/kiln-gl`.

Port 4282 handles WebGPU adapter discovery and synchronous compute jobs.
The browser translates guest SPIR-V with naga-wasm and creates a WebGPU
compute pipeline. The shader must use entry point `main` and fit the WGSL
feature set. Each dispatch supports up to 65,536 workgroups in total,
1 MiB of SPIR-V, and eight 4-byte-aligned uniform or storage buffer
bindings in set 0 totaling up to 8 MiB. Buffers must have independent,
non-overlapping ranges. Avoid write-only storage declarations because
WebGPU requires readable storage buffers. The implementation copies data
at queue submission and completion, with a single coherent memory type.
Pipeline compilation errors may surface at submission.

This Vulkan 1.0 subset supports primary command buffers, compute pipelines,
host-visible allocations, descriptor sets and synchronous completion.
It lacks graphics pipelines, images, presentation, semaphores, asynchronous
queue execution, push constants, specialization constants, extensions,
and a conformance claim. It cannot run applications requiring the complete
Vulkan API. The WebGL and Vulkan tests share `web/gl.test.js`.

## VA-API decoding through WebCodecs

Run `va-demo` in Base or Dev, `va-demo-arm64` on Alpine, or `va-demo-gnu`
on Debian or Ubuntu. These applications open `/dev/dri/card0` and use
libva API calls to submit a keyframe followed by a dependent frame for
both VP8 and VP9 Profile 0. They compare all three decoded I420 planes
against the original synthetic patterns and verify a directly mapped
surface. The build-time encoder uses Debian libvpx to create the packets.
No external video is required.

The glibc executable uses Debian's upstream libva and libva-drm 2.17
loaders in `/opt/kiln-gl/lib/gnu`. They select `kiln_drv_video.so`
through `LIBVA_DRIVER_NAME=kiln` and
`LIBVA_DRIVERS_PATH=/opt/kiln-gl/lib/dri`. The Alpine client links
directly to the same driver. The Wasm build supplies static archives.
C clients can include `va/va.h` and `va/va_drm.h` and link with
`-lva-drm -lva`.

Each display supports one active VLD context. Submit complete coded frame
packets, including the uncompressed frame header, in
`VASliceDataBufferType` buffers. The backend concatenates these and
decodes them synchronously using the browser's VideoDecoder over port
4283. WebCodecs owns the reference frames. The driver accepts even
dimensions up to 1920×1080 and compressed packets up to 4 MiB, with
one visible frame per submission. The browser may use a software decoder.
`vaGetImage` downloads the full decoded surface, while `vaDeriveImage`
maps its storage directly. Applications that provide only stripped slices
or require display presentation, other image formats, encoders, video
filters, DMA-BUF export, or explicit reference management need additional
implementation. `web/gl.test.js` exercises the decoder along with the
graphics and compute drivers.

## Surfaceless EGL and window composition

The browser graphics bridge now also accepts an EGL_MESA_platform_surfaceless display and a no-config context for framebuffer-based drawing. The monitor test runs the ARM64 GLES client with --surfaceless and verifies the guest and browser pixels separately. Run node web/surfaceless.test.mjs with the Ubuntu desktop guest image installed. The virtual monitor watches full-resolution framebuffer draws on flush. This interface remains experimental and does not provide a GLX implementation, arbitrary native EGL windows or complete Mutter compatibility.

For the separate XComposite and WebGPU path see userspace/ubuntu-gui/README.md. Its hardware compositor applies to existing X clients independently of the EGL driver they use.

The surfaceless client accumulates up to 16 fixed-size state and draw requests. Calls returning data, variable payloads, flush, finish and context switches drain the queue in wire order. A response with an unexpected payload closes the connection. The original wire commands are unchanged. Run `node web/surfaceless.test.mjs` to check 129 offscreen draws and pixel readback, optionally setting KILN_ISO to a verified Ubuntu image path.

## GTK Wayland EGL

`bash graphics/wayland-build.sh` builds the separate ARM64 Wayland EGL library used by Ubuntu Files after graphics/build.sh prepares the GLES headers and generated stubs. This variant requires libwayland-client symbols in the application. It uses libwayland's version 3 EGL window ABI. The GTK GL renderer sends GLES commands to a dedicated WebGL 2 context. The browser refuses known software renderers and major performance caveats. A successful swap reads back RGBA, converts orientation and channels to Wayland's little-endian ARGB8888 layout, and passes the pixels back over vsock. The driver commits a fresh anonymous buffer to the guest compositor. This path involves a full frame readback and copy. It has no DMA-BUF or zero-copy transfer.

The scope is a single active native window up to 1920 × 1080. Context handles in a process share one browser GL state. There is no GLX, independent multi-context state or general EGL conformance. WebGL 2 has no clamp-to-border, so the driver approximates that edge mode with clamp-to-edge. Test other GTK applications independently.

`node web/gtk.test.mjs` runs real ARM64 Nautilus and a compositor in a disposable network-isolated Ubuntu container and exercises the browser WebGL renderer via a private test stream. Build its compiler image as described in userspace/gnome/README.md. The test measures real GL draws and nonuniform pixel output. The production path has no WebSocket or Docker runtime dependency and uses vsock inside the browser. Run `node userspace/gnome/files.mjs` against the deployed application to check the full path.

## Lomiri and Qt 5

With the GL and Wayland headers prepared and the ARM64 `kiln-touch:base`
image available, run these commands from the repository root.

```sh
bash graphics/mir-build.sh
bash graphics/mir-app-build.sh
node web/mir.test.mjs
KILN_TEST_CALCULATOR=1 KILN_MIR_BACKEND=webgl node web/mir.test.mjs
```

The first library serves Mir's X11 platform at 360 × 720. Xvfb provides
the native XID and input. EGL swaps publish the browser WebGL 2 canvas
directly. The second library serves individual Qt 5 Wayland applications.
It presents a shared-memory buffer that Mir reads as BGRA. The return trip
involves pixel readback. Keep the shell and client library paths separate.
Use `QSG_RENDER_LOOP=basic` and one native window per process. EGL handles
in a process share one GL state. The driver supports Qt's packed
depth-stencil, staged non-indexed client arrays, and pre-upload red/blue
texture swizzles. It lacks compressed texture formats, arbitrary sampler
swizzles, indexed client arrays and GLX.

The native test uses the real distribution shell in an offline ARM64
container and renders in local Chrome. Its two private Unix sockets and
loopback test bridge replace the VM's vsock transport. It checks hardware
adapter identification, draws, output color variation and a visible
Calculator region. Captures are written under `build/touch/test-egl`.
Omitting `KILN_MIR_BACKEND=webgl` tests the client with Mesa softpipe while
retaining accelerated shell presentation. Neither route measures the Wasm
kernel, ARM64 JIT or user input.
