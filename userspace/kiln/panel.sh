#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p build/extra/opt/kiln-os
docker build --platform linux/arm64 --target compiler -t kiln-os-compiler -f userspace/kiln/Dockerfile userspace
docker run --rm --network none -v "$PWD/userspace/kiln:/src:ro" kiln-os-compiler sh -ec '
  cc -O2 -Wall -Wextra -Werror -s /src/panel.c -lX11 -o /tmp/panel
  cat /tmp/panel' >build/extra/opt/kiln-os/kiln-panel.part
mv build/extra/opt/kiln-os/kiln-panel{.part,}
chmod 755 build/extra/opt/kiln-os/kiln-panel
