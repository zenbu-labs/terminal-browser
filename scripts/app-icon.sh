#!/usr/bin/env bash
# Regenerates assets/app-icon/terminal-browser.icns from the SVG next to it (needs rsvg-convert).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/assets/app-icon/terminal-browser.svg"
OUT="$ROOT/assets/app-icon/terminal-browser.icns"
SET="$(mktemp -d)/terminal-browser.iconset"
mkdir -p "$SET"
for size in 16 32 128 256 512; do
  rsvg-convert -w "$size" -h "$size" "$SRC" -o "$SET/icon_${size}x${size}.png"
  rsvg-convert -w "$((size * 2))" -h "$((size * 2))" "$SRC" -o "$SET/icon_${size}x${size}@2x.png"
done
iconutil -c icns "$SET" -o "$OUT"
rm -rf "$(dirname "$SET")"
echo "wrote $OUT"
