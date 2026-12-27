#!/bin/sh
# Run in the Linux tree before olddefconfig. The private transport is
# available only in the Wasm kernel and only binds when the UI attaches it.
set -eu
src=$(dirname "$0")
cp "$src/camera.c" drivers/media/v4l2-core/kiln-camera.c
if ! grep -q '^config KILN_CAMERA' drivers/media/Kconfig; then
  cat >> drivers/media/Kconfig <<'CONFIG'

config KILN_CAMERA
        bool
        depends on WASM && VIDEO_DEV && VIRTIO
        default y
        select VIDEOBUF2_V4L2
        select VIDEOBUF2_VMALLOC
CONFIG
  echo 'obj-$(CONFIG_KILN_CAMERA) += kiln-camera.o' >> drivers/media/v4l2-core/Makefile
fi
