#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
docker run --rm --network none -v "$PWD/build/chiaki:/work" -v "$PWD/userspace/chiaki-accel:/ext:ro" kiln-chiaki-qt \
  cc -O2 -ffunction-sections -Wl,--gc-sections -s -static -pthread -I/work/qt-obj/lib/include -I/work/src/lib/include -I/work/src/third-party/curl/include /ext/probe.c -o /work/playback-probe
