# Static distribution and direct console connections

## Play without a server

Choose the [signed Chrome Isolated Web App](iwa/README.md) on supported desktop Chrome builds, or the [ARM64 Android package](android/README.md) on a compatible Android device. Both install the application and guest files locally. Neither requires a listening socket, host daemon, WebSocket proxy, remote signaling service or a second device running Kiln. The Android package uses GeckoView and Android sockets. An installed Chrome IWA uses Chrome Direct Sockets.

Enter the private IPv4 address of one console on your network and grant local network access when prompted. The guest only gets that address on TCP 9295 and UDP 987, 9295–9297 and 9302. Guest discovery packets are addressed to that console. Your device must already have a route to it. This does not provide NAT traversal or remote access from arbitrary networks. Use Chiaki-ng's own pairing UI and keep the codes private.

## Ordinary browser tab

A standard Pages tab can run Linux and display the original Qt menus offline. A stock PS5 does not implement a WebRTC data-channel or WebSocket endpoint for Remote Play. Those APIs cannot transmit the unframed TCP and UDP datagrams expected by the console. Installing a conventional PWA does not change this. See [Direct Sockets](https://developer.chrome.com/docs/iwa/direct-sockets) and [RFC 8831](https://www.rfc-editor.org/rfc/rfc8831.html).

After provisioning the kernel, all desired guest images and source archives, run the following commands.

```sh
npm run pages
node web/pages.test.mjs
```

Use the contents of **web/pages/** as the static publishing directory, including _headers. The test starts an isolated file-only fixture with the generated headers, rejects missing paths and unexpected WebSockets, and runs Linux in Chrome. The fixture is only for testing ordinary hosting. Installed applications do not use it.

The output retains the 25 MiB Pages per-asset ceiling. Guest images use a manifest of independently compressed 2 MiB blocks. The browser starts six reads, then requests additional blocks as Linux accesses them. It verifies the SHA-256 of each encoded object, retries twice on failure, decodes within declared size limits, and caches up to 96 MiB of uncompressed disk data per guest. Larger initramfs and source downloads are assembled separately from 8 MiB parts. The kernel and base initramfs already fit under the upload ceiling. Preserve the manifest and chunk paths together. Users still need network access to fetch an uncached block in a regular browser tab.

Before any public distribution, check the applicable source, license and notice requirements for the OS images, application and bundled dependencies. Never distribute build/iwa/dev.pem or android/.signing. Keep the direct builds on trusted devices.

## Ubuntu Desktop payload

The normal web build stages Ubuntu Desktop automatically. Allow about 4.6 GB for installation media and 4.1 GB per uncoupled copy of the two filesystem layers. `node userspace/canonical/stage.mjs web/dist` verifies the extents and can populate an existing distribution with hard links. The site requires the index and the ubuntu/chunks directory. Files are individually below 25 MiB. The full site exceeds 5 GB. Check your host's aggregate limits and distribution obligations. The application does not fetch an entire ISO on page load.
