#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
dir="$PWD/build/rust-probe"
out="$PWD/evidence/server-footprint"
mkdir -p "$dir" "$out"
export CARGO_HOME="$dir/cargo" CARGO_TARGET_DIR="$dir/target"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-9}"
cargo test --locked --release --manifest-path server/rust-probe/Cargo.toml
cargo build --locked --release --manifest-path server/rust-probe/Cargo.toml
prog="$CARGO_TARGET_DIR/release/kiln-wasmtime-probe"
node server/rust-probe/emit.mjs >"$dir/rust-inputs.json"
"$prog" >"$dir/rust-in-process.json"
"$prog" --split >"$dir/rust-split.json"
"${NODE_JSPI:-node}" --experimental-wasm-jspi server/rust-probe/control.mjs >"$dir/rust-node-control.json"
for report in inputs in-process split node-control; do
  cp "$dir/rust-$report.json" "$out/"
done
