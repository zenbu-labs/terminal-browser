#!/usr/bin/env bash
# Copies pixel's Electron.app to a terminal-browser.app whose executable, name, bundle id and icon
# are terminal-browser's, so macOS prompts, the Dock and Activity Monitor say terminal-browser.
set -euo pipefail
SRC="${1:?usage: brand-app.sh <Electron.app> <terminal-browser.app> <bundle id>}"
DEST="${2:?usage: brand-app.sh <Electron.app> <terminal-browser.app> <bundle id>}"
BUNDLE_ID="${3:?usage: brand-app.sh <Electron.app> <terminal-browser.app> <bundle id>}"
ICON="$(cd "$(dirname "$0")/.." && pwd)/assets/app-icon/terminal-browser.icns"

rm -rf "$DEST"
mkdir -p "$(dirname "$DEST")"
ditto "$SRC" "$DEST"
mv "$DEST/Contents/MacOS/pixel" "$DEST/Contents/MacOS/terminal-browser"
cp "$ICON" "$DEST/Contents/Resources/terminal-browser.icns"
/usr/libexec/PlistBuddy \
  -c "Set :CFBundleExecutable terminal-browser" \
  -c "Set :CFBundleName terminal-browser" \
  -c "Set :CFBundleDisplayName terminal-browser" \
  -c "Set :CFBundleIdentifier $BUNDLE_ID" \
  -c "Set :CFBundleIconFile terminal-browser.icns" \
  "$DEST/Contents/Info.plist" >/dev/null
touch "$DEST"
