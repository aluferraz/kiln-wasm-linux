#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/gl build/extra
docker run --rm --platform linux/arm64 --entrypoint bash \
  -v "$PWD/graphics:/src:ro" -v "$PWD/build/gl:/work" -v "$PWD/build/extra:/dest" \
  kiln-arm64-build:llvm22 -eu -c '
  if ! test -x usr/bin/glslangValidator; then
    (cd /tmp
     apt-get download libvulkan-dev glslang-tools
     for f in *.deb; do dpkg-deb -x "$f" /work; done)
  fi
  if ! test -f loader/usr/lib/aarch64-linux-gnu/libvulkan.so.1; then
    curl -fsSL --retry 3 https://deb.debian.org/debian/pool/main/v/vulkan-loader/libvulkan1_1.3.239.0-1_arm64.deb -o loader.deb
    echo "3a21d49fef3a9799a21ffd5faa5bd7a1bd35604417cd9f5cf74155afd3b5282e  loader.deb" | sha256sum -c -
    dpkg-deb -x loader.deb loader
  fi
  W=/dest/usr
  A=/dest/opt/arm64/gl
  for dst in "$W" "$A"; do
    mkdir -p "$dst"/{bin,lib,include,share/licenses/kiln-gl,share/kiln-gl}
    mkdir -p "$dst/include/vulkan"
    cp usr/include/vulkan/*.h "$dst/include/vulkan/"
    cp -r usr/include/vk_video "$dst/include/"
    cp usr/share/doc/libvulkan-dev/copyright "$dst/share/licenses/kiln-gl/vulkan.copyright"
    cp /src/{vector.comp,vk-demo.c} "$dst/share/kiln-gl/"
  done
  mkdir -p "$A/share/vulkan/icd.d"
  cp /src/kiln.json "$A/share/vulkan/icd.d/"
  grep -oE "^\w+ vk\w+\(" /src/vulkan.c | cut -d" " -f2 | sed -e "s/(/)/" -e "s/^/PROC(/" > vk-procs.h
  usr/bin/glslangValidator -V /src/vector.comp --vn vector_code -o vector.h
  cp vector.h "$A/share/kiln-gl/"
  cp vector.h "$W/share/kiln-gl/"
  flags="-std=c11 -O2 -Wall -Werror -I/work -I/work/usr/include -fno-stack-protector"
  wasm="--target=wasm32 -matomics -mbulk-memory -msimd128 -isystem /cross/include"
  clang $flags $wasm -c /src/vulkan.c -o vulkan.o
  llvm-ar rcs "$W/lib/libvulkan.a" vulkan.o
  clang $flags $wasm -nostdlib -Wl,--import-memory,--shared-memory,--max-memory=4294967296,--export-table \
    /cross/lib/crt1.o /src/vk-demo.c -L"$W/lib" -lvulkan /cross/lib/libc.a \
    /usr/lib/llvm-22/lib/clang/22/lib/wasi/libclang_rt.builtins-wasm32.a -o "$W/bin/vk-demo"
  clang $flags -fuse-ld=lld -shared -nostdlib -fPIC -Wl,-Bsymbolic,-soname,libkiln_vk.so /src/vulkan.c -o "$A/lib/libkiln_vk.so"
  ln -sf libkiln_vk.so "$A/lib/libvulkan.so"
  ln -sf libkiln_vk.so "$A/lib/libvulkan.so.1"
  # Exercise the upstream Khronos loader and ICD discovery on glibc.
  mkdir -p "$A/lib/gnu"
  cp -L loader/usr/lib/aarch64-linux-gnu/libvulkan.so.1 "$A/lib/gnu/"
  cp loader/usr/share/doc/libvulkan1/copyright "$A/share/licenses/kiln-gl/loader.copyright"
  clang $flags -fuse-ld=lld /src/vk-demo.c "$A/lib/gnu/libvulkan.so.1" \
    -Wl,--disable-new-dtags,-rpath,/opt/kiln-gl/lib/gnu -o "$A/bin/vk-demo-gnu"
  chmod 755 "$A/bin/vk-demo-gnu" "$W/bin/vk-demo"
'
docker run --rm --platform linux/arm64 \
  -v "$PWD/graphics:/src:ro" -v "$PWD/build/extra/opt/arm64/gl:/gl" \
  alpine:3.22 sh -ec '
  apk add -q gcc musl-dev
  gcc -O2 -I/gl/include -I/gl/share/kiln-gl /src/vk-demo.c -L/gl/lib -lvulkan -o /gl/bin/vk-demo-arm64
  chmod 755 /gl/bin/vk-demo-arm64'
