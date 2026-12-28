# Kiln for Android

`./android/build.sh` builds and signs `android/build/Kiln.apk` for local installation on ARM64 Android 10 and later. Use JDK 21, Android SDK platform 37 with build tools 36.0.0, Node 22.22.3 or newer, and the prepared web dependencies and static guest files in `web/pages/guest`. Set `ANDROID_HOME` when the SDK lives outside `~/Library/Android/sdk`. The first build downloads Gradle and Maven dependencies. Keep the private `android/.signing/` directory out of source control and backups shared with others. Updates need the same signing key. This is a local sideload build.

The APK includes GeckoView, the Kiln JavaScript modules, Linux and the Chiaki-ng guest. The archive includes source chunks for Chiaki and Qt. The app loads a packaged extension page. It does not start an HTTP server or use a separate relay. Select **Start offline** or enter the console's private IPv4 address. Allow time for the desktop application to start. The app uses two virtual CPUs and up to 2 GiB of guest memory in addition to browser and graphics overhead.

The native socket handler accepts messages only from the bundled extension's exact top-level page in the current session. Navigation and frames are blocked. The bridge pins a single private IPv4 address for each session and permits TCP 9295 and UDP 987, 9295–9297 and 9302. Hostnames, DNS, raw packets, listening sockets and LAN scans are unavailable. The virtual network maps Chiaki's exact discovery broadcast to the selected target. The app does not require any change to the phone's browser settings.

For a discovery smoke test, enter the address and wait for Linux. In the guest terminal run

```sh
/opt/chiaki/usr/bin/chiaki-cli discover --host=255.255.255.255 --timeout=6
```

Check the model and standby or ready state. Avoid publishing raw output because it contains device identifiers. Discovery alone does not test pairing, decoding, playback or controls. Playback requires WebCodecs with AVC and Opus. Devices without WebGPU use the canvas path. This APK is memory intensive and devices can terminate the guest under pressure.

GeckoView is distributed under MPL 2.0. The dependency is pinned in `build.gradle` and its upstream [source revision](https://hg.mozilla.org/releases/mozilla-release/rev/b9752a64d66f3a56ba7c6ae2811da23650f41a50) is identified by Mozilla's Maven POM.

## Verification

Run `node --test android/host.test.mjs` and `(cd android && ./gradlew testDebugUnitTest)` to check session scope, packet conversion, address validation and port selection.

On the 4 GiB Android 14 ARM64 emulator the signed APK booted Linux 7.1.5-kiln and Chiaki CLI received a PS5 standby response. During Qt startup Gecko reported a WebAssembly executable memory allocation failure and the Chiaki-ng GUI process exited. Disabling the optimizing Wasm compiler did not resolve this, so the build retains the standard Gecko JIT settings. The Android GUI, pairing, playback and input remain unverified.
