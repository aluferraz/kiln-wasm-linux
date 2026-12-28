# Chiaki-ng streaming output for Kiln

With the normal Kiln kernel and guest prerequisites built, use the following commands from the repository root on a Docker host supporting ARM64.

```sh
ACCEL=1 bash userspace/chiaki-gui/build.sh
npm run build
PORT=14182 KILN_NETWORK=1 node serve.mjs
```

For private console access use the [authenticated relay](../../network/README.md). Open /?distro=chiaki&cpus=2&mem=2048 in Chrome over HTTPS, with a hardware WebGPU adapter, WebCodecs and enough memory for the large guest. Leave data enabled to keep guest registration between boots. Pair in the Linux app. Do not share account IDs, PINs, keys or the guest disk. Enter an address manually if discovery does not find your console.

The launch script sets KILN_WEBGPU=1 for the upstream Qt application built with output.c. It requests 720p60 H.264 and uses Chiaki's own network and session implementation. A pair of callbacks replaces the FFmpeg and Opus output sinks during a session. In the browser WebCodecs decodes compressed access units. WebGPU samples the decoded texture and Web Audio plays stereo Opus. The hardware decode preference is advisory. The accelerated profile starts Qt with KILN_MENU=1 and the offscreen platform. To use the stock AppImage instead, exit the Qt menu first and run stock-desktop from the guest shell. The accelerated build uses Debian Qt without Qt WebEngine or Steam shortcuts.

Click the game view to focus controls and resume sound. Use a standard gamepad, or arrows, X, Z, A, S, Q, W, Enter, Space and Escape. The Desktop button switches back to the Qt controls. Game returns to the video. The browser sends only active focused keyboard/gamepad state. Motion, touch coordinates, controller feedback, mic and HDR are unsupported on this path. Use the application's normal disconnect controls.

Guest vsock port 4295 carries a browser readiness byte (1) followed by 14-byte little-endian controller records towards the guest. In the other direction A and V identify Opus packets and Annex B access units, followed by a little-endian uint32 byte count and at most 4 MiB of data. Four GPU submissions can be outstanding. A more recent pending frame replaces a stale one. Each stream uses its own GPU device. The stream carries no credentials. Only use trusted guest software.

## Reproduction

```sh
bash userspace/chiaki-accel/build-probe.sh
KILN_DESKTOP=1 KILN_URL=http://127.0.0.1:14182 node web/playback.test.mjs
node web/remote-media.test.mjs
node --experimental-strip-types --test web/remote.test.mjs network/network.test.mjs network/udp.test.mjs
```

The first test uses installed Chrome, local FFmpeg with libx264 and libopus, and the deployed kernel and guest image. It loads the checkout's playback modules through Playwright. A test-only ARM64 producer sends generated moving images and silence via the same C callbacks. The test counts submitted 1280x720 textures, scheduled samples and a keyboard event reaching the guest. It excludes console authentication, transport, session processing, actual display refresh, speaker output and controller delivery to a PlayStation.

The extension is distributed under the upstream AGPL-3.0-only terms with OpenSSL permission. The Qt source link includes the upstream checkout without Git metadata, the extension, CMake integration and build scripts. To rebuild using extracted source without Git metadata, skip Git checkout verification and submodule setup in compile-host.sh after verifying the source independently. The stock AppImage and distribution packages retain their own licenses. Review complete distribution obligations before redistribution.

## Qt menu

Qt loads the original Chiaki-ng QML and handles its layout, events and session logic in Linux. The build overlays two source files in the build container. It bypasses the OpenGL video compositor for menus, requests immediate navigation transitions and skips first-launch Steam and PSN prompts. Account settings remain available from the gear icon. The Qt Quick software scene graph traverses the items into a custom QPaintDevice. Browser Canvas 2D draws the paths, images and text using GPU acceleration when available. This does not turn on a guest OpenGL or Vulkan driver. Certain gradients, font outlines and images still require guest CPU work.

The guest connects to vsock port 4296. Each drawing update consists of a little-endian 32-bit length and a JSON array of commands for the 1280×800 canvas. The browser retains pixels outside each damage region. It accepts up to 8 MiB per message and checks embedded PNG dimensions. Pointer and keyboard events return as three little-endian 32-bit words. See web/xinput.js for the key mapping. The input stream never carries UI events from unrelated tabs.

Run KILN_REQUIRE_GPU=1 node web/qt-menu.test.mjs for the isolated renderer and KILN_URL=https://your-private-host:4174 KILN_REQUIRE_GPU=1 node web/chiaki-gui.test.mjs for the disposable guest test. The latter checks the toolbar, manual-host form, keyboard input and navigation without saving a host. Serve the generated compressed EROFS alongside the original. Preserve modification times when copying build output so that serve.mjs can reject stale compressed files.
