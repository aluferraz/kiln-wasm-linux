# Guest networking

## Browser Fetch

Browser UI and browser SDK sessions use Fetch by default, including on static hosts. Browser code has no relay discovery, relay client, Wisp endpoint or raw Internet fallback. Select Offline or add `?net=0` to detach the NIC. The UI restarts the guest when changing mode. A supported installed console client can separately open local sockets to a selected console.

| Mode | CLI | Node SDK | Browser SDK |
| --- | --- | --- | --- |
| Offline | default or `--no-net` | default or `network: false` | `network: false` |
| Lowland packages on Base/Dev | `--packages` | `packages: true` | `network: 'packages'` |
| HTTPS via browser Fetch | — | — | default, `network: 'fetch'` or `network: true` |
| Public IPv4 via the host | `--net` | `network: true` | — |
| Trusted external Wisp v2 | `--net-wisp wss://relay.example/wisp/` | `network: { wisp: url }` | — |

An isolated virtual NIC answers DNS with 198.18.0.1. The guest sends HTTP/1 to that virtual peer on port 80. The bridge constructs a request to the same hostname and path over HTTPS on port 443. The browser resolves DNS and validates the remote certificate. The remote site must permit reads from the Kiln origin under [CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS). The site hosting Kiln must permit those HTTPS connections via its content security policy. There is no separate DNS service or proxy. A guest loopback service stays local to Linux.

The browser omits ambient credentials and referrers. It forwards selected guest headers, including explicitly supplied Authorization, and rejects redirects, literal IPs, single-label names, common local suffixes and nonstandard ports. A hostname filter cannot guarantee public DNS resolution. A CORS failure can happen after a request reaches the destination. Run trusted guests on a dedicated site, use a restrictive `connect-src` policy where possible and disable networking for offline workloads. Each VM allows eight active transfers, 8 MiB per upload and a 90 second Fetch timeout. Downloads are streamed. Browser TLS, CORS and connectivity failures appear as HTTP 502. Use the final HTTPS URL directly.

### Ubuntu Touch

In the administrative **kiln#** console run

```sh
apt update && apt install -y hello
hello
curl -fsSL https://api.github.com/zen
```

The Fetch boot flag mounts temporary configuration in `/run/kiln-fetch`. APT uses the SDU mirror of Ubuntu 26.10 main and universe (release, updates, security) for ARM64. It still verifies Ubuntu's signed metadata with the distribution keyring and verifies package hashes. Repository entries in the persistent guest are left intact. The active sources are selected using `APT_CONFIG`. Fetch-mode APT turns off pipelining, translation and app catalog downloads, preallocates 64 MiB for its in-memory package cache and treats index errors as failures.

An argument adapter on PATH translates simple HTTPS URLs for the internal HTTP link and invokes the guest curl executable. The browser terminates remote TLS. Explicit `/usr/bin/curl https://…`, applications using their own TLS stack, certificate pinning, curl configuration files, complex combinations of options, SSH, arbitrary UDP and Remote Play are outside this mode. For Ubuntu Touch installations use the root console, since the graphical Terminal app runs under the ubuntu account. Check `df -h /` before large downloads.

## Node and CLI

```sh
node cli.mjs --net --run 'cat /proc/net/pnp; curl -fsS https://example.com/'
node cli.mjs --net --distro alpine --run 'apk --no-cache add jq && jq --version'
node cli.mjs --net --forward 8080:8000 --run 'echo hello >/tmp/index.html; busybox httpd -f -p 8000 -h /tmp'
```

Open http://127.0.0.1:8080/ for the last example. Each `--forward HOST:GUEST` binds one IPv4 loopback TCP listener until the machine exits. Other local processes can access that port. The guest service must listen on eth0 or all interfaces.

```js
import { createKernel } from './index.mjs'
const vm = await createKernel({ tty: false, network: true, forwards: ['8080:8000'] })
try {
  await vm.exec('/bin/sh', ['-ec', 'echo hello >/tmp/index.html; busybox httpd -p 8000 -h /tmp'])
  const response = await vm.fetch('http://localhost:8000/')
  console.log(await response.text())
  const connection = await vm.connect({ port: 8000 })
  // Web Streams from and to Linux are connection.readable and connection.writable.
  connection.close()
} finally { await vm.stop() }
```

Both SDKs expose `vm.fetch(url, init)` for guest HTTP with manual redirects and `vm.connect(port)` or `vm.connect({ port, transport: 'udp' })` for guest sockets. The URL supplies the HTTP Host header, path and port. The connection always targets this guest. These calls require an attached NIC. Node also exposes `vm.vsock` for guest AF_VSOCK services independently of Ethernet.

## Optional server relay (legacy clients only)

The optional legacy WebSocket upgrade handler at `/kiln/network` is disabled unless the server operator explicitly sets `KILN_NETWORK=1`. The browser app never uses this service. For a private [Tailscale Serve](https://tailscale.com/kb/1312/serve) deployment, configure the exact HTTPS host (including any nonstandard port) and comma-separated Tailscale login names.

```sh
KILN_NETWORK=1 KILN_HOST=machine.tailnet.ts.net KILN_USERS=owner@example.org node serve.mjs
```

Leave the server bound to 127.0.0.1. Only use a trusted identity-injecting Serve proxy. The relay validates the Host and Origin headers and checks Tailscale-User-Login for remote access. Direct local clients are trusted. Local processes can set arbitrary HTTP headers. Never expose the backend listener directly, through Funnel, or through a proxy that passes untrusted identity headers. Networked guests can transmit mounted files. Use trusted software and isolate hosts when needed.

For direct PS4 or PS5 Remote Play, optionally add `KILN_CONSOLE_IP=192.168.1.20,192.168.1.21` to the Tailscale command. Use only the consoles’ current private IPv4 addresses. Each named Tailscale user can list the configured addresses at `GET /kiln/consoles` and connect to them on TCP 9295 and UDP 987, 9295, 9296, 9297 and 9302. This permits direct discovery, registration and streaming traffic. It does not scan the LAN. The exception is disabled by default and unavailable to ordinary localhost, CLI or Wisp clients. The list describes configuration only and does not check reachability.

## Server transport details

Each direct IPv4 or Wisp guest receives a separate virtual Ethernet segment. Internet modes use a DHCP reservation at 192.0.2.2/24 and gateway/DNS 192.0.2.1. Host TCP and UDP destinations are checked numerically after DNS, including connections initiated by IP literal. The policy excludes private, shared, loopback, link-local, multicast and reserved ranges, common metadata addresses, TCP port 25 and local interface addresses on the direct host. See the [IANA IPv4 registry](https://www.iana.org/assignments/iana-ipv4-special-registry/iana-ipv4-special-registry.xhtml). This policy cannot account for arbitrary host routes or NAT reflection. Use a firewall to isolate public-address internal networks.

The gateway synthesizes DNS A answers. External UDP supports unfragmented IPv4 datagrams up to 1472 bytes, 32 flows and a 30-second idle timeout. Direct mode limits UDP to 128 sends per second and TCP to 64 sockets with a two-minute idle timeout. The WebSocket relay shares these limits among users. External ICMP, IPv6, raw packets and inbound Internet connections are unavailable. TLS terminates in the guest. The packaged `/run/curl` in distribution profiles runs a Wasm binary with the bundled CA file. Native ARM64 applications use the same Linux NIC.

## Optional Wisp

Supply a trusted WSS endpoint ending in a slash, with no credentials, query or fragment. This option is for Node or the CLI. The [MercuryWorkshop client](https://github.com/MercuryWorkshop/wisp-js) opens a separate Wisp v2 session without using the Kiln relay. It sends DNS queries to 1.1.1.1 through Wisp and filters destination addresses before opening streams. The remote operator sees DNS and unencrypted traffic and controls its own routing and security policy. UDP requires server negotiation. Wisp cannot preserve TCP half-close semantics. Local ws:// loopback endpoints are intended only for development.

## Checks

```sh
node --test network/*.test.mjs
# Live direct guest HTTPS and DNS
node network/live-test.mjs
# Live public DNS and HTTPS, through an ephemeral loopback Wisp server
node network/wisp-test.mjs
# Against the built browser app on a static origin
KILN_URL=http://127.0.0.1:4173 node network/browser-test.mjs
```

The regular tests cover the address policy, upgrade restrictions, malformed payloads, offline boot, Linux DHCP, guest HTTP, byte streams and loopback port cleanup. Browser checks use disposable storage. Set KILN_PROFILES to a comma-separated list to select profiles for the live browser check.

See [Ubuntu Touch end-to-end checks](../tools/static-network.md) for signed package installation, curl byte comparison, persistence and relay detection on Mac and Android. Run `KILN_URL=http://127.0.0.1:4173 node web/chiaki-udp.test.mjs` to check that guest discovery stays on the virtual NIC.
