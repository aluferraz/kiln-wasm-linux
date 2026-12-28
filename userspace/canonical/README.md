# Ubuntu Desktop in Kiln

Open `/?distro=ubuntu-iso`. Kiln automatically fetches signed-release filesystem content as 2 MiB chunks from the site. It checks every requested chunk against the bundled SHA-256 index. The normal path never needs the ISO on the browsing device. Add `&media=local` to choose an existing [26.10 ARM64 ISO](https://cdimage.ubuntu.com/releases/26.10/release/ubuntu-26.10-desktop-arm64.iso) instead.

Kiln boots its own Wasm Linux kernel with Canonical's two unmodified Ubuntu Desktop 26.10 ARM64 SquashFS layers. It skips the bootloader and installer. The direct session is the default. Add `&gdm=1` to test [GDM automatic login](../gdm/README.md) through systemd. Writes land on a separate overlay on the shared 128 MiB ext4 disk. Use `&data=0` for a disposable guest or `&safe=1` for recovery. This disk is too small for large package installs.

GNOME remains experimental. Startup can take minutes. The direct launcher starts logind and D-Bus and uses the locked ubuntu account with UID 1000. Apps → GNOME log and Files log display diagnostic output. Apps → Files launches Nautilus on the session bus and Wayland display. GNOME Shell uses Kiln's surfaceless EGL device backed by browser WebGL 2. The Files launcher requests GTK's GL renderer on a separate [Wayland EGL driver](../../graphics/README.md#gtk-wayland-egl). The browser displays GTK + Mutter only after the GTK client has submitted draws and returned a frame. It skips Vulkan probing for this app because the guest Vulkan driver cannot present Wayland surfaces.

The external Glycin decoders are excluded from these launch environments. Bubblewrap isolation failed and the automatic fallback attempted to run unsandboxed. The test detected kernel scheduling stalls around external image decoding. Some icons, thumbnails and wallpaper will be missing. Use only trusted workloads. GNOME remains experimental even with a working GPU.

The session defaults omit animations, optional desktop extensions, search indexing, mount monitoring, calendar, desktop portals and screen recording. Dconf preferences saved by the user have priority. The CPU default follows browser concurrency up to two for this profile. Explicit overrides still work.

## Build and test

The web asset build runs `node userspace/canonical/stage.mjs` automatically. The first build downloads the 4.6 GB image to build/canonical and verifies its complete digest and signed release list with curl, shasum, GnuPG and gpgv. Each build checks the layer extents against web/public/ubuntu-26.10.json. Regenerate this index only from the pinned ISO with `node userspace/canonical/index.mjs`. The site needs approximately 4.1 GB for Ubuntu content. Deploy the ubuntu/chunks directory alongside the JSON index. The raw ISO stays outside the site. Check package licensing and source obligations before public redistribution.

Run from the repository root with the local Kiln site running. The Files test waits for Mutter window events, compositor frames and Ctrl+W closure. It checks two cycles and enforces experimental targets of 30 seconds to the second frame, 2 seconds to open Files and 1 second to close it. Inspect screenshots in build/gnome-files. A successful EGL test alone establishes only driver functionality.

```sh
export KILN_URL=http://127.0.0.1:4173/
node userspace/canonical/test.mjs
node web/monitor-shader.test.mjs
KILN_ISO="$PWD/build/canonical/ubuntu-26.10-desktop-arm64.iso" node web/surfaceless.test.mjs
node userspace/gnome/probe.mjs
node userspace/gnome/files.mjs
KILN_GDM=1 node userspace/gnome/files.mjs
node web/fork.test.mjs
```

Additional checks from the project root include `node userspace/canonical/integrity.mjs` for a corrupted server response and `node tools/desktop-bench.mjs` for four Debian ARM64 workloads. The Files test also compares the central image area before, during and after each window. This check is intended for the disposable stock home directory, not a customized or already occupied desktop.
