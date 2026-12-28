#!/usr/bin/env bash
# Serve the VoidLance web interface locally (HTTP, not file://).
# Usage: ./play.sh [port]    (default port 8140)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
port="${1:-8140}"

printf 'Serving VoidLance at http://127.0.0.1:%s/index.html\n' "$port"
printf 'Press Ctrl-C to stop.\n'
exec python3 -m http.server "$port" --bind 127.0.0.1 --directory "$here/web"
