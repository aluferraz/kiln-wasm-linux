#!/bin/bash
# Same GLES wire commands as the base driver, plus the Wayland EGL ABI.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/gtk build/extra/opt/gnome/gtk
if [ ! -f build/gtk/usr/include/wayland-egl-backend.h ] || [ ! -f build/gtk/usr/include/wayland-client.h ]; then
  docker run --rm --entrypoint sh -v "$PWD/build/gtk:/work" kiln-arm64-build:llvm22 -ec '
    cd /tmp
    apt-get download libwayland-dev libwayland-egl-backend-dev
    for f in *.deb; do dpkg-deb -x "$f" /work; done'
fi
dest=build/extra/opt/gnome/gtk
docker run --rm --network none --entrypoint clang -v "$PWD/graphics:/src:ro" \
  -v "$PWD/build/gl:/work:ro" -v "$PWD/build/gtk/usr/include:/headers:ro" \
  -v "$PWD/$dest:/dest" kiln-arm64-build:llvm22 \
  -I/work -I/work/usr/include -I/headers -DKILN_WAYLAND -D_GNU_SOURCE \
  -O2 -fPIC -shared -Wall -Werror -fuse-ld=lld -Wl,-Bsymbolic-functions,-soname,libEGL.so.1 \
  /src/client.c -o /dest/libEGL.so.1
ln -sf libEGL.so.1 "$dest/libGLESv2.so.2"
cp build/gtk/usr/share/doc/libwayland-dev/copyright "$dest/wayland-copyright"
