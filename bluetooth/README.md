# Bluetooth LE

The Linux guest uses the kernel's Bluetooth stack. `ble-host` creates a
virtual controller on `/dev/vhci` and forwards H4 packets over AF_VSOCK
port 4284. `web/ble.js` handles LE controller commands and maps a single
virtual GATT peer to a user-selected Web Bluetooth device. Linux sees
the virtual public peer address `02:00:00:00:00:02`. Physical addresses
and neighboring devices stay outside the guest.

The host page must run in a secure context in a browser supporting Web
Bluetooth. Call `listenBLE(device)` on the VM's vsock transport, start
the VM with `kiln.hardware=1`, and invoke `connect()` from an explicit
user gesture. Choose only a device you trust the guest to access. While
connected, the guest can read and write the selected services' permitted
characteristics and subscribe to their notifications. Browser authorization,
service restrictions and any physical pairing remain under host control.
`disconnect()` removes the peer and releases notifications. `close()`
also stops the listener.

The default service list includes battery, device information, heart rate,
environmental sensing, temperature, cycling and other standard services.
A caller may supply `connect({services:[...]})` with specific service UUIDs.
The browser allowlist applies even to previously authorized devices.

## Guest commands

- `ble-test --list` queries primary service handles.
- `ble-test` reads the Battery Level characteristic if available.
- `ble-test --read UUID` prints the first matching value in hexadecimal.
- `ble-test --notify UUID` subscribes and waits up to six seconds for one notification.
- `ble-test --write UUID HEX` requests an acknowledged write of up to 20 bytes.
  Only use this for a known writable characteristic whose meaning you understand.

Use four hexadecimal digits or a full 128-bit characteristic UUID.
The command uses ordinary Linux HCI and L2CAP sockets and the default ATT
MTU. The bridge supports ATT MTU negotiation up to 247 bytes, characteristic
and primary service discovery, selected single-packet operations, and
notification subscriptions. Characteristics receive virtual attribute handles.
Classic Bluetooth, arbitrary HCI radio access, independent Linux pairing,
passive scanning, long prepared writes and peripheral mode are outside scope.

## Build and validation

Enable Linux `CONFIG_BT`, `CONFIG_BT_LE` and `CONFIG_BT_HCIVHCI`.
Run `bash bluetooth/build.sh` after building the Kiln compiler image and
before packaging userspace. Run `node web/ble.test.js` after preparing
browser assets. Set `BLE_INIT=build/init.cpio` to override the browser's
initramfs. The test injects a synthetic Web Bluetooth chooser and peripheral.
It checks kernel discovery, GATT reads, notifications, a write to a simulated
128-bit characteristic, service filtering and disconnect cleanup. It never
requests physical Bluetooth access.
