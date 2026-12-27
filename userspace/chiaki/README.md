# Remote Play in Kiln

Build the normal Kiln guest and browser prerequisites first. From the repository root run

```sh
sh userspace/chiaki/package.sh
npm --prefix web run build
node --test network/network.test.mjs web/remote.test.mjs
node web/remote-media.test.mjs
```

The build needs Docker with ARM64 support, Python 3, curl and Git. The decoder test uses FFmpeg with libx264 and libopus plus local Chrome. The packaging script adds a static executable to the base initramfs. It includes corresponding sources and Alpine packaging files in the download linked from the page. Rebuild this archive when changing the client. The source archive omits Git metadata. To compile from the included tree, extract to a clean directory and run the Docker and install steps in build.sh starting with the sed command, setting work to the absolute build/chiaki directory and dest to a new output directory. The upstream source is Chiaki-ng v1.10.1 with the existing Android thread join fallback enabled for musl. The bridge is distributed under AGPL-3.0-only with the OpenSSL additional permission in src/LICENSES/AGPL-3.0-only-OpenSSL.txt under build/chiaki. Upstream dependencies retain their own licenses.

Use the [authenticated relay](../../network/README.md) with KILN_MANUAL_CONSOLES=1. KILN_CONSOLE_IP optionally supplies a comma-separated list of known private console IPs. Keep the relay loopback-only behind Tailscale Serve. Open /chiaki.html in Chrome via the HTTPS tailnet URL. Set KILN_URL to that origin and run node web/chiaki.test.mjs to check a configured PS5 without waking it.

1. Choose PS4 or PS5 and enter the console IPv4 address reachable from the relay. Check status. Public addresses use the normal public relay policy. Manual private addresses require a matching discovery response.
2. Enable Remote Play, sign in locally and open the linking screen. Enter your account ID in Base64 (eight bytes, little endian) and the eight-digit pairing code in this tab. The code is separate from the console login passcode. This page has no PSN sign-in. Never send credentials in chat.
3. Select Pair and Play. Each model and address holds a separate key pair in tab memory. Use Forget pairing to discard the selected keys. Reloading clears all keys. Stop shuts down the guest and leaves the console alone.

The browser starts a two-CPU Kiln guest with 384 MiB of RAM for each action. One ARM64 process exchanges binary records over the guest session pipes. Output uses a one-byte kind, a big-endian 32-bit length and payload. S and E carry UTF-8 status and errors, K carries 32 bytes of registration material, V carries H.264 Annex B and A carries stereo Opus. Pairing input is two newline-terminated fields. Playback starts with the K payload followed by 14-byte little-endian controller records (button mask, two trigger bytes and four signed stick values). No credentials belong in arguments, URLs or logs.

Live streaming still requires validation with a linked console. Only direct connections, 720p30, stereo audio and standard gamepad or basic keyboard controls are targeted. No PSN traversal, wakeup, console passcode entry, microphone, touch coordinates, motion, haptics or automatic LAN scanning. A responding device can imitate discovery, so use trusted networks. See BLOCKERS.md for other limits.
