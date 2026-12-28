# Kiln Chiaki-ng for Chrome

This desktop development build installs the Linux guest and Chiaki-ng Qt client as a signed Isolated Web App (IWA). The installed application uses [Chrome Direct Sockets](https://developer.chrome.com/docs/iwa/direct-sockets). No local HTTP server or relay is required. The bundle contains Base, the Chiaki guest disk, both Chiaki source archives in chunks, and the associated static assets.

## Install

Use a separate desktop Chrome profile for development. Follow [Chrome’s IWA installation guide](https://developer.chrome.com/docs/iwa/introduction) to enable IWA developer mode under `chrome://flags/#enable-isolated-web-app-dev-mode`, restart Chrome and choose **Install IWA from Signed Web Bundle** in `chrome://web-app-internals`. Select **kiln.swbn**. Launch **Kiln Chiaki-ng** from Chrome’s installed apps.

Enter one console’s private IPv4 address and allow local network access when Chrome asks. Choose **Start offline** to skip network access. Linux and the Qt application can take more than a minute to open. A discovery response verifies reachability only. Registration and playback require separate testing.

## Rebuild and test

From the repository root, after provisioning the guest images and installing web dependencies, run

```sh
npm --prefix web run pages
npm --prefix iwa ci
npm --prefix iwa run build
npm --prefix iwa test
```

The build reads `web/pages/`, checks the SHA-256 digest of every selected chunk and writes `build/iwa/kiln.swbn`. Only distribute this file. The first local build creates a development Ed25519 signing key at `build/iwa/dev.pem` with owner-only permissions. Keep that key private. Reuse it for updates and set a higher version, for example `IWA_VERSION=0.1.1 npm --prefix iwa run build`. Deleting the key produces a different app identity and storage partition on the next build.

The test uses installed Google Chrome with a temporary profile. It installs the bundle, boots Linux offline, checks for unexpected WebSockets, checks for Qt toolbar pixels, saves `build/iwa/toolbar.png` and uninstalls the app. For discovery against a console you control, replace the example address below.

```sh
KILN_IWA_DISCOVER=192.168.1.20 npm --prefix iwa test
```

Discovery mode grants the temporary app origin local network access, enters the supplied address in the initial form and checks for a discovery request and reply through Chrome’s network events. It reports status without saving a console screenshot. The test never selects a console or initiates pairing, wake or streaming.
