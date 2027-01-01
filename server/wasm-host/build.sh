#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export CARGO_HOME="$PWD/build/rust-probe/cargo" CARGO_TARGET_DIR="$PWD/build/wasm-host/target"
cargo build --release --locked --manifest-path server/wasm-host/Cargo.toml
