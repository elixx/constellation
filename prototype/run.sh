#!/usr/bin/env bash
# Rebuild both pages from the read-only sources, then headless-verify them. Same pipeline as the Refresh button.
set -euo pipefail
cd "$(dirname "$0")"
PY=python3
command -v py >/dev/null 2>&1 && PY="py -3"
exec $PY refresh.py --verify "$@"
