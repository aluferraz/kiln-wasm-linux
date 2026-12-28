# Guest networking

The hosted browser UI defaults to Internet. If the relay probe fails, the UI reports that it is offline and boots without Ethernet. Static-only pages, CLI and SDK calls default to offline. The installed console versions retain the on-device console option. Switching the browser's Network menu restarts Linux.

| Mode | CLI | Node SDK | Browser SDK |
| --- | --- | --- | --- |
| No Ethernet | `--no-net` | `network: false` | `network: false` |
| Signed Lowland packages, Base/Dev only | `--packages` | `packages: true` | `network: 'packages'` |
| Public IPv4 via the Kiln host | `--net` | `network: true` | `network: true` |
| Trusted external Wisp v2 | `--net-wisp wss://relay.example/wisp/` | `network: { wisp: url }` | `network: { wisp: url }` |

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

## Browser host sockets

After the usual build, run `KILN_NETWORK=1 node serve.mjs` and use the **Internet** option on http://127.0.0.1:4173. The upgrade path is `/kiln/network`. A static build alone cannot relay sockets. For a private [Tailscale Serve](https://tailscale.com/kb/1312/serve) deployment, configure the exact HTTPS host (including any nonstandard port) and comma-separated Tailscale login names.

```sh
KILN_NETWORK=1 KILN_HOST=machine.tailnet.ts.net KILN_USERS=owner@example.org node serve.mjs
```

Leave the server bound to 127.0.0.1. Only use a trusted identity-injecting Serve proxy. The relay validates the Host and Origin headers and checks Tailscale-User-Login for remote access. Direct local clients are trusted. Local processes can set arbitrary HTTP headers. Never expose the backend listener directly, through Funnel, or through a proxy that passes untrusted identity headers. Networked guests can transmit mounted files. Use trusted software and isolate hosts when needed.

For direct PS4 or PS5 Remote Play, optionally add `KILN_CONSOLE_IP=192.168.1.20,192.168.1.21` to the Tailscale command. Use only the consoles’ current private IPv4 addresses. Each named Tailscale user can list the configured addresses at `GET /kiln/consoles` and connect to them on TCP 9295 and UDP 987, 9295, 9296, 9297 and 9302. This permits direct discovery, registration and streaming traffic. It does not scan the LAN. The exception is disabled by default and unavailable to ordinary localhost, CLI or Wisp clients. The list describes configuration only and does not check reachability.

## Transport details

Each networked Linux machine receives a separate virtual Ethernet segment. Internet modes use a DHCP reservation at 192.0.2.2/24 and gateway/DNS 192.0.2.1. Host TCP and UDP destinations are checked numerically after DNS, including connections initiated by IP literal. The policy excludes private, shared, loopback, link-local, multicast and reserved ranges, common metadata addresses, TCP port 25 and local interface addresses on the direct host. See the [IANA IPv4 registry](https://www.iana.org/assignments/iana-ipv4-special-registry/iana-ipv4-special-registry.xhtml). This policy cannot account for arbitrary host routes or NAT reflection. Use a firewall to isolate public-address internal networks.

The gateway synthesizes DNS A answers. External UDP supports unfragmented IPv4 datagrams up to 1472 bytes, 32 flows and a 30-second idle timeout. Direct mode limits UDP to 128 sends per second and TCP to 64 sockets with a two-minute idle timeout. The WebSocket relay shares these limits among users. External ICMP, IPv6, raw packets and inbound Internet connections are unavailable. TLS terminates in the guest. The packaged `/run/curl` in distribution profiles runs a Wasm binary with the bundled CA file. Native ARM64 applications use the same Linux NIC.

## Optional Wisp

Supply a trusted WSS endpoint ending in a slash, with no credentials, query or fragment. In the browser use `?wisp=wss%3A%2F%2Frelay.example%2Fwisp%2F` and confirm the endpoint. The [MercuryWorkshop client](https://github.com/MercuryWorkshop/wisp-js) opens a separate Wisp v2 session without using the Kiln relay. It sends DNS queries to 1.1.1.1 through Wisp and filters destination addresses before opening streams. The remote operator sees DNS and unencrypted traffic and controls its own routing and security policy. UDP requires server negotiation. Wisp cannot preserve TCP half-close semantics. Local ws:// loopback endpoints are intended only for development.

## Checks

```sh
node --test network/*.test.mjs
# Live direct guest HTTPS and DNS
node network/live-test.mjs
# Live public DNS and HTTPS, through an ephemeral loopback Wisp server
node network/wisp-test.mjs
# Against the built browser app served by KILN_NETWORK=1 node serve.mjs
KILN_URL=http://127.0.0.1:4173 node network/browser-test.mjs
```

The regular tests cover the address policy, upgrade restrictions, malformed payloads, offline boot, Linux DHCP, guest HTTP, byte streams and loopback port cleanup. Browser checks use disposable storage. Set KILN_PROFILES to a comma-separated list to select profiles for the live browser check.

### Package and timing notes

The ARM64 mirrors and package tools can take substantially longer than Wasm `curl`. A live Alpine 3.24 installation of `jq` completed in an earlier test build. With the subsequent JIT build, native Alpine `wget` timed out during TLS setup against example.com. Use `/run/curl` for verified HTTPS in those profiles. Debian and Ubuntu downloaded signed index files during tests, but full `apt-get update` and package installation remain unverified.

For scripted console input, `--input '{1}uname -a\n{2}exit\n'` waits one second after boot, sends the first command, waits two more seconds, then exits. In `--run` mode the input string remains literal.

Set `KILN_MANUAL_CONSOLES=1` to allow the authenticated users to enter individual private IPv4 addresses on [Remote Play](../userspace/chiaki/README.md). For an unlisted address the relay permits only the fixed model-specific discovery request, limited to two per second per user. A matching reply grants that user access to Remote Play ports on that IP for two minutes for new connections. Established sessions can continue. This identifies protocol behavior, not the identity of a console. Discovery does not authenticate devices. Use only on trusted networks. The existing public IPv4 policy still applies separately. UDP push mode bounds queued datagrams and avoids waiting for a browser round trip per video packet.

### Chiaki Linux UDP
The Chiaki desktop profile fetches the authenticated console list. Only exact PS4/PS5 discovery searches to 255.255.255.255 or 192.0.2.255 are expanded to directed requests to those addresses. The gateway preserves each sender's guest port and inserts the responding console IP into the reply. No LAN-wide host broadcast occurs. Unlisted consoles still need a direct address. The relay negotiates bidirectional datagram mode for authorized UDP 9296 and 9297, with 2000 outbound packets per second per flow and a 128-packet burst. Other traffic keeps the original shared limit. Queues are bounded and may drop packets. The browser leg still uses an ordered WebSocket over TCP and can stall under loss.

Run `node --experimental-strip-types --test network/udp.test.mjs network/network.test.mjs web/remote.test.mjs` and `node network/udp-load.mjs` for offline checks. Run `KILN_URL=https://your-private-host:4174 node web/chiaki-udp.test.mjs` only with authorized configured consoles. That starts the original Linux CLI in Chrome and issues discovery without pairing.
