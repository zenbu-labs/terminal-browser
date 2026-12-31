#!/bin/bash
set -euo pipefail

VERSION=1.5.0
PACKAGE="@oven/bun-${1/arm64/aarch64}"
OUT="$2"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
ARCHIVE="$(cd "$TMP" && npm pack --silent "$PACKAGE@$VERSION")"
tar -xzf "$TMP/$ARCHIVE" -C "$TMP"
cp "$TMP/package/bin/bun" "$OUT/bun"
curl -fsSL --retry 3 "https://raw.githubusercontent.com/oven-sh/bun/bun-v$VERSION/LICENSE.md" -o "$OUT/bun.LICENSE.md"
