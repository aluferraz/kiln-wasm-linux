#!/bin/bash
# Qt5 Wayland clients of Mir, distinct from the shell's XID driver.
set -euo pipefail
cd "$(dirname "$0")/.."
dest=build/touch/app-egl
flags=(-DKILN_WAYLAND -DKILN_MIR_APP)
if [[ ${KILN_GL_TEST:-0} == 1 ]]; then
  dest=build/touch/test-app-egl
  flags+=(-DKILN_GL_TEST)
fi
dest=${KILN_MIR_APP_DEST:-$dest}
if [[ ! -f build/gtk/usr/include/wayland-client.h ]]; then
  echo 'Prepare the headers with bash graphics/wayland-build.sh' >&2; exit 1
fi
mkdir -p "$dest"
# Qt loads GLES before its Wayland plugin. Resolve Wayland symbols through
# the client library that is already installed in the target distribution.
linkdir=$(mktemp -d "$PWD/build/wayland-link.XXXXXXXX")
trap 'rm -rf "$linkdir"' EXIT
docker run --rm --network none --entrypoint cat kiln-touch:base \
  /usr/lib/aarch64-linux-gnu/libwayland-client.so.0 >"$linkdir/libwayland-client.so.0"
docker run --rm --network none --entrypoint clang -v "$PWD/graphics:/src:ro" \
  -v "$PWD/build/gl:/work:ro" -v "$PWD/build/gtk/usr/include:/headers:ro" \
  -v "$linkdir:/link:ro" -v "$(cd "$dest" && pwd):/dest" kiln-arm64-build:llvm22 \
  -I/work -I/work/usr/include -I/headers -D_GNU_SOURCE "${flags[@]}" \
  -O2 -fPIC -shared -Wall -Werror -fuse-ld=lld -Wl,-Bsymbolic-functions,-soname,libEGL.so.1 \
  /src/client.c /link/libwayland-client.so.0 -Wl,-z,defs -o /dest/libEGL.so.1
for lib in libEGL.so libGLESv2.so libGLESv2.so.2; do ln -sf libEGL.so.1 "$dest/$lib"; done
cp build/gtk/usr/share/doc/libwayland-dev/copyright "$dest/wayland-copyright"
