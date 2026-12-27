# WebUSB and Linux USB/IP

The browser bridge maps a selected USB interface to a full-speed device on Linux's virtual USB host controller. Linux handles enumeration and binds its own driver. The helper in the guest imports the device on port zero via a private AF_VSOCK stream on port 4285. The link carries [USB/IP submit and unlink packets](https://docs.kernel.org/usb/usbip_protocol.html) without exposing a TCP listener or requiring an Ethernet adapter.

After building the ARM64 toolchain, run `bash usb/build.sh` before generating the initramfs. The helper is a Wasm executable at `/usr/bin/kiln-usb`. The browser's boot arguments must include `kiln.hardware=1` to start it. For SDK integration use `usbBridge(vsock, { onChange })` from `web/usb.js` with the VM's existing vsock device. Call `connect()` directly from a user action, `disconnect()` to release the interface and `close()` on teardown. The bridge never searches previously paired devices.

A [WebUSB](https://wicg.github.io/webusb/)-capable browser in a secure context must show its device chooser. Browser restrictions or a driver already claiming the interface may prevent access. Do not select hardware unless the guest and connected equipment are trusted. The guest can transmit arbitrary bytes through the selected interface's endpoints.

The bridge accepts a single configuration with one vendor-specific interface (number 0, alternate 0), bulk or interrupt endpoints and packets up to 64 bytes. Multi-interface, protected class and isochronous devices are unsupported. Standard descriptors come from the interface metadata and omit strings and serial numbers. Device-specific control requests are limited to a subset of serial operations for FT232R (0403:6001), CP210x (10c4:ea60) and CH340 (1a86:7523). There is no arbitrary control-transfer passthrough. Some board revisions or host platforms may need other transactions.

To inspect an attached device in the guest, run `cat /sys/devices/platform/vhci_hcd.0/status`, `lsusb` and `ls -l /dev/ttyUSB*`. The separate Web Serial adapter uses an HVC console.

## Hardware-free test

After building the guest and browser assets, run `node usb/test.mjs`. For a candidate initramfs use `USB_INIT=build/usb-integrated.cpio node usb/test.mjs`. The test replaces navigator.usb before loading the bridge. It supplies synthetic endpoint data to Chromium, checks the actual Linux kernel serial drivers, transfers bytes in both directions through /dev/ttyUSB0 and verifies detachment. It never connects to physical hardware.
