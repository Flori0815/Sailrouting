#!/usr/bin/env bash
# Baut den Router nach web/src/pkg. wasm-bindgen-cli muss exakt zur Version in Cargo.lock passen
# und wird sonst installiert.
set -euo pipefail
cd "$(dirname "$0")/../router"
WANT=$(grep -A1 '^name = "wasm-bindgen"$' Cargo.lock | sed -n 's/^version = "\(.*\)"/\1/p')
if [ "$(wasm-bindgen --version 2>/dev/null)" != "wasm-bindgen $WANT" ]; then
  cargo install wasm-bindgen-cli --version "$WANT" --locked
fi
cargo build --release --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir ../web/src/pkg "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/router.wasm"
