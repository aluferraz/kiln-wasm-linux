#!/bin/bash
# Mir's X11 display platform uses native XIDs. Keep its EGL ABI separate
# from clients that need Mesa, Wayland or Kiln's surfaceless EGL driver.
set -euo pipefail
cd "$(dirname "$0")/.."
dest=${KILN_MIR_DEST:-build/touch/egl}
flags=(-DKILN_MIR_X11)
if [[ ${KILN_GL_TEST:-0} == 1 ]]; then
  dest=${KILN_MIR_DEST:-build/touch/test-egl}
  flags+=(-DKILN_GL_TEST)
fi
for required in protocol.h stubs.h procs.h usr/include/GLES3/gl3.h; do
  [[ -f build/gl/$required ]] || { echo 'Build the graphics headers first with bash graphics/build.sh' >&2; exit 1; }
done
mkdir -p "$dest"
docker run --rm --network none --platform linux/arm64 --entrypoint clang \
  -v "$PWD/graphics:/src:ro" -v "$PWD/build/gl:/work:ro" -v "$(cd "$dest" && pwd):/dest" \
  kiln-arm64-build:llvm22 -I/work -I/work/usr/include -D_GNU_SOURCE "${flags[@]}" \
  -O2 -Wall -Werror -fPIC -shared -pthread -fuse-ld=lld -Wl,-Bsymbolic-functions,-z,defs,-soname,libEGL.so.1 \
  /src/client.c -o /dest/libEGL.so.1
for lib in libEGL.so libGLESv2.so libGLESv2.so.2; do ln -sf libEGL.so.1 "$dest/$lib"; done
