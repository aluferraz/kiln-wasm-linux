#!/bin/bash
# Optional Linux deployment benchmark using the sealed archive. Keep guest
# files on Linux storage to avoid crossing the Mac Docker bind mount on faults.
set -euo pipefail
cd "$(dirname "$0")/../../.."
volume=kiln-wasm-opencode-portable
identity="$(id -u):$(id -g)"
if [[ ${1:-} == install ]]; then
  docker volume create "$volume" >/dev/null
  docker run --rm --network none -v "$volume:/lab" --entrypoint bash kiln-kbuild:nixos -ec \
    'mkdir -m 700 /lab/build && chown "$1" /lab/build' -- "$identity"
  zstd -dc build/opencode-wasm.tar.zst | docker run --rm -i --network none --cap-drop ALL \
    --user "$identity" -v "$volume:/lab" -w /lab --entrypoint tar kiln-kbuild:nixos -xf -
  op=verify
else
  op=${1:-latency}
fi
exec docker run --rm --network none --user "$identity" --cap-drop ALL --read-only \
  --security-opt no-new-privileges -v "$volume:/lab" -w /lab \
  -v "$PWD/server/checkpoint:/lab/server/checkpoint:ro" \
  -v "$PWD/build/live/target/release/kiln-wasm-host:/host:ro" \
  -e KILN_TEST_HOST=/host --entrypoint bash kiln-kbuild:nixos -ec '
    case "$1" in
      verify) exec python3 -B server/checkpoint/portable/release.py verify ;;
      prepare) exec python3 -B server/checkpoint/portable/client.py prepare ;;
      latency) exec python3 -B server/checkpoint/portable/latency.py ;;
      *) exec python3 -B server/checkpoint/portable/test.py load --users "$1" ;;
    esac' -- "$op"
