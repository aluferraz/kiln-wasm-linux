#!/bin/bash
# Run the same benchmark on a separate OS. Docker setup and one-time
# file transfer are outside the measured host-invocation latency.
set -euo pipefail
cd "$(dirname "$0")/../../.."
p="$PWD/build/portable"
mkdir -p "$p/linux-test"
exec docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges \
  --read-only --user "$(id -u):$(id -g)" -v "$PWD/server/checkpoint:/lab/server/checkpoint:ro" \
  -v "$PWD/build/live/target/release/kiln-wasm-host:/host:ro" \
  -v "$PWD/build/workstation.erofs:/lab/build/workstation.erofs:ro" \
  -v "$p/linux-test:/lab/build/portable" -v "$p/snapshot:/source/snapshot:ro" \
  -v "$p/modules:/source/modules:ro" -v "$p/init.cpio:/source/init.cpio:ro" \
  -v "$p/kernel.wasm:/source/kernel.wasm:ro" -v "$p/ready.json:/source/ready.json:ro" -w /lab \
  -e KILN_TEST_HOST=/host --entrypoint bash kiln-kbuild:nixos -ec '
    cd build/portable
    for f in snapshot modules init.cpio kernel.wasm ready.json; do ln -sfn "/source/$f" "$f"; done
    cd /lab
    if [ "$1" = latency ]; then exec python3 -B server/checkpoint/portable/latency.py; fi
    exec python3 -B server/checkpoint/portable/test.py load --users "$1"
  ' -- "${1:-1}"
