#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
server/wasm-host/build.sh
export CARGO_TARGET_DIR="$PWD/build/pool/target"
cargo build --manifest-path server/broker/Cargo.toml --release --locked
