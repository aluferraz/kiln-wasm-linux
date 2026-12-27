# Original Chiaki-ng desktop application

Build after the standard Kiln prerequisites and base images, using Docker with Linux arm64 support.

sh
bash kernel/build.sh
bash arm64/build.sh
sh userspace/build.sh
bash userspace/chiaki-gui/build.sh
npm --prefix web run build
KILN_NETWORK=1 node serve.mjs


Open http://localhost:4173/?distro=chiaki&cpus=2&mem=2048 with a compatible browser. Use the authenticated [relay configuration](../../network/README.md) for private IPv4 destinations. The ordinary localhost listener denies private addresses. Discovery searches are forwarded individually to configured consoles. Add unlisted consoles by address.

The build checks the SHA-256 of the [upstream ARM64 AppImage](https://github.com/chiaki-ng/chiaki-ng/releases/tag/v1.10.1) and extracts its filesystem under /opt/chiaki. The application and Qt libraries are unmodified. No FUSE mount is required. Debian supplies Xvfb, Mesa and the system libraries. Docker only assembles the image. The browser downloads an approximately 851 MiB EROFS file and boots Linux. The X11 desktop starts the upstream binary with --opengl and Mesa software rendering. The terminal command is chiaki-ng --opengl. Check /run/kiln-x11/chiaki.log, /run/kiln-x11/server.log and /run/desktop.log for diagnostics.

The separate /chiaki.html library client does not participate in this path. Pairings in that page are separate. Only run the desktop in a trusted browser profile. Check source distribution, notices and bundled dependency obligations before redistributing the assembled Debian image.

The builder runs the application once without networking to generate a QML cache. Fontconfig uses a prebuilt cache for DejaVu. The browser JIT retains 8192 block entries and 4096 source tags per worker. On the tested Mac, first visible app content took about 8.5 minutes with two CPUs and 2048 MiB of guest memory. The guest desktop initially appears as a blue background, followed by a window frame with an empty interior. The app window may extend outside the 800 by 600 display. This is experimental and slow. Do not expect real-time playback.

Run KILN_URL=https://your-private-host:4174 node web/chiaki-gui.test.mjs to capture the first detailed window interior. Check the resulting build/chiaki-desktop.png manually to identify the contents. The test avoids account entry and pairing.
