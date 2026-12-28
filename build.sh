#!/usr/bin/env bash
# Build the VoidLance core to WebAssembly and stage it for the web front end.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
blood="${BLOOD:-blood}"
if ! command -v "$blood" >/dev/null 2>&1 && [ -x "$HOME/.blood/bin/blood" ]; then
    blood="$HOME/.blood/bin/blood"
fi

cd "$here"
mkdir -p "$here/web"
"$blood" build voidlance --cdylib --target wasm32-unknown-unknown -o "$here/web/voidlance.wasm"
printf 'built %s (%s bytes)\n' "$here/web/voidlance.wasm" "$(wc -c < "$here/web/voidlance.wasm" | tr -d ' ')"
sha256sum "$here/web/voidlance.wasm"
