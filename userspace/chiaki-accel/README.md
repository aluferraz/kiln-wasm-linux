# Chiaki-ng streaming output for Kiln

With the normal Kiln kernel and guest prerequisites built, use the following commands from the repository root on a Docker host supporting ARM64.

```sh
ACCEL=1 bash userspace/chiaki-gui/build.sh
npm run build
PORT=14182 KILN_NETWORK=1 node serve.mjs
```

For private console access use the [authenticated relay](../../network/README.md). Open /?distro=chiaki&cpus=2&mem=2048 in Chrome over HTTPS, with a hardware WebGPU adapter, WebCodecs and enough memory for the large guest. Leave data enabled to keep guest registration between boots. Pair in the Linux app. Do not share account IDs, PINs, keys or the guest disk. Enter an address manually if discovery does not find your console.

The launch script sets KILN_WEBGPU=1 for the upstream Qt application built with output.c. It requests 720p60 H.264 and uses Chiaki's own network and session implementation. A pair of callbacks replaces the FFmpeg and Opus output sinks during a session. In the browser WebCodecs decodes compressed access units. WebGPU samples the decoded texture and Web Audio plays stereo Opus. The hardware decode preference is advisory. The application desktop remains X11 with software OpenGL. It can take minutes to initialize. The stock AppImage remains available via chiaki-stock --opengl. The accelerated build uses Debian Qt without Qt WebEngine or Steam shortcuts.

Click the game view to focus controls and resume sound. Use a standard gamepad, or arrows, X, Z, A, S, Q, W, Enter, Space and Escape. The Desktop button switches back to X11. Game returns to the video. The browser sends only active focused keyboard/gamepad state. Motion, touch coordinates, controller feedback, mic and HDR are unsupported on this path. Use the application's normal disconnect controls.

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
