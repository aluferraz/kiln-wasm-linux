#!/bin/sh
set -eu
scripts/config --enable VIRTIO_MENU --enable DRM --enable DRM_VIRTIO_GPU \
  --enable DRM_VIRTIO_GPU_KMS --enable DRM_FBDEV_EMULATION \
  --enable FB_DEVICE --enable DRM_CLIENT_DEFAULT_FBDEV --disable FRAMEBUFFER_CONSOLE
