#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

if [[ "${1:-}" == start ]]; then
  npm run build
  exec npm start
fi

exec node scripts/compose.mjs "$@"
