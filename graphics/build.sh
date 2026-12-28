#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/gl build/extra
run() {
  docker run --rm --platform linux/arm64 --entrypoint bash \
    -v "$PWD/graphics:/src:ro" -v "$PWD/build/gl:/work" -v "$PWD/build/extra:/dest" \
    kiln-arm64-build:llvm22 -eu -c "$1"
}
if ! test -e build/gl/usr/include/GLES3/gl3.h; then
  run 'cd /tmp
    apt-get download libgles-dev libegl-dev libgl-dev libglvnd-core-dev
    for f in *.deb; do dpkg-deb -x "$f" /work; done'
fi
node graphics/generate.mjs
run '
  W=/dest/usr
  A=/dest/opt/arm64/gl
  for dst in "$W" "$A"; do
    mkdir -p "$dst"/{bin,lib,include,share/licenses/kiln-gl,share/kiln-gl}
    cp -r usr/include/{EGL,GL,GLES2,GLES3,KHR} "$dst/include/"
    cp usr/share/doc/libgles-dev/copyright "$dst/share/licenses/kiln-gl/"
    cp /src/demo.c "$dst/share/kiln-gl/"
  done
  flags="-std=c11 -O2 -Wall -Werror -I/work -I/work/usr/include -fno-stack-protector"
  wasm="--target=wasm32 -matomics -mbulk-memory -msimd128 -isystem /cross/include"
  clang $flags $wasm -c /src/client.c -o client.o
  llvm-ar rcs "$W/lib/libGLESv2.a" client.o
  for n in GL EGL; do ln -sf libGLESv2.a "$W/lib/lib$n.a"; done
  clang $flags $wasm -nostdlib -Wl,--import-memory,--shared-memory,--max-memory=4294967296,--export-table \
    /cross/lib/crt1.o /src/demo.c -L"$W/lib" -lEGL -lGLESv2 /cross/lib/libc.a \
    /usr/lib/llvm-22/lib/clang/22/lib/wasi/libclang_rt.builtins-wasm32.a -o "$W/bin/gl-demo"
  # Link only to common libc symbols so either distro loader can supply them.
  clang $flags -fuse-ld=lld -shared -nostdlib -fPIC -Wl,-soname,libGLESv2.so.2 /src/client.c -o "$A/lib/libGLESv2.so.2"
  for n in GLESv2 EGL GL EGL.so.1 GL.so.1; do
    case "$n" in *.1) file=lib$n;; *) file=lib$n.so;; esac
    ln -sf libGLESv2.so.2 "$A/lib/$file"
  done
  clang $flags -fuse-ld=lld /src/demo.c -L"$A/lib" -lEGL -lGLESv2 -Wl,-rpath,/usr/lib -o "$A/bin/gl-demo-gnu"
  chmod 755 "$A/bin/gl-demo-gnu" "$W/bin/gl-demo"
'
docker run --rm --platform linux/arm64 \
  -v "$PWD/graphics:/src:ro" -v "$PWD/build/extra/opt/arm64/gl:/gl" \
  alpine:3.22 sh -ec '
  apk add -q gcc musl-dev
  gcc -O2 -I/gl/include /src/demo.c -L/gl/lib -lEGL -lGLESv2 -o /gl/bin/gl-demo-arm64
  chmod 755 /gl/bin/gl-demo-arm64'
bash graphics/wayland-build.sh
bash graphics/vulkan-build.sh
bash graphics/video-build.sh
