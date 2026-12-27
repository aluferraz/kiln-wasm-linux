# Browser video capture

The Kiln V4L2 driver registers a single capture node, normally `/dev/video0`, when the browser attaches its private virtio camera. It accepts one fixed format, 320 × 240 YUYV 4:2:2 with limited-range BT.601 values. Each frame contains 153600 bytes. Video4Linux2 and videobuf2 handle the Linux read, poll and streaming queue operations. The Wasm guest can consume frames with `read`. The ARM64 translator handles capture discovery and read mode. Its V4L2 memory-mapped buffer API is unavailable.

Use **Devices → Camera** to explicitly enable video. The browser requests video only. A guest read cannot trigger permission prompts. While disabled, reads fail with an I/O error. Disabling, ending the track or stopping the machine releases the stream. Bytes already handed to Linux may remain in its memory or files. Enable only for guests you trust.

```sh
cat /sys/class/video4linux/video0/name
/run/busybox dd if=/dev/video0 of=/tmp/capture.yuyv bs=153600 count=3
wc -c /tmp/capture.yuyv
```

Expect 460800 bytes for three full frames. For browser SDK use, pass `cameraDevice().plugin` to the kernel, keeping the returned camera object for `enable()`, `disable()` and `close()`. Call `enable()` from an explicit user action. The browser must support getUserMedia and requestVideoFrameCallback in a secure context.

Run `node web/camera.test.js` with a built kernel. It launches a disposable Chromium instance with a synthetic camera, checks disabled reads, compares the hashes of three guest frames, restarts capture and checks both tracks ended. Use `CAMERA_KERNEL=/absolute/path/to/vmlinux.wasm` to test a candidate kernel before replacing the local build.
