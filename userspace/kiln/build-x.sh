#!/bin/sh
set -eu
cd /tmp
curl -fLsS --retry 3 https://www.x.org/releases/individual/xserver/xorg-server-21.1.26.tar.xz -o server.tar.xz
echo 'dbf13bcfc3f6bcc0d2ad201d993003d0f4e583f1eae8e39f9a4c13418ac1ce459ba3f1f79a060b98f6731839048e1962b2f03e6aaf1b03b3fa83bdfc01eddd86  server.tar.xz' | sha512sum -c -
tar xf server.tar.xz
cd xorg-server-21.1.26
meson setup out --prefix=/usr --buildtype=release -Dxorg=false -Dxvfb=true -Dxnest=false \
 -Dxdmcp=false -Dsecure-rpc=false -Dglx=false -Dglamor=false -Ddrm=false \
 -Ddri1=false -Ddri2=false -Ddri3=false -Dudev=false -Dudev_kms=false -Dmitshm=false \
 -Ddocs=false -Ddevel-docs=false -Dxkb_output_dir=/tmp -Dxkb_dir=/usr/share/X11/xkb \
 -Ddefault_font_path=/usr/share/fonts/misc,built-ins
ninja -j6 -C out hw/vfb/Xvfb
cp out/hw/vfb/Xvfb /bin-out/Xvfb
strip /bin-out/*
