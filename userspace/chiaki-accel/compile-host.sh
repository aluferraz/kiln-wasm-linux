#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [ ! -d build/chiaki/src/.git ]; then
  git clone --depth 1 --branch v1.10.1 https://github.com/chiaki-ng/chiaki-ng build/chiaki/src
fi
test "$(git -C build/chiaki/src rev-parse HEAD)" = f30da0aaeb96fc0026cc03683153f682352e7d7c
git -C build/chiaki/src submodule update --init --depth 1 --jobs 4 -- third-party/nanopb third-party/jerasure third-party/gf-complete third-party/curl
python3 userspace/chiaki-accel/prepare.py
docker run --rm --network none -v "$PWD/build/chiaki:/work" -v "$PWD/build/chiaki/kiln-main.qml:/work/src/gui/src/qml/Main.qml:ro" -v "$PWD/build/chiaki/kiln-window.cpp:/work/src/gui/src/qmlmainwindow.cpp:ro" -v "$PWD/userspace/chiaki-accel:/ext:ro" kiln-chiaki-qt sh /ext/compile.sh
