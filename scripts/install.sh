#!/bin/bash
set -euo pipefail

VERSION="__VERSION__"
CHANNEL="__CHANNEL__"

PLATFORMS="__PLATFORMS__"

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) TARGET=darwin-arm64 ;;
  Darwin-x86_64)
    if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then
      TARGET=darwin-arm64
    else
      TARGET=darwin-x64
    fi
    ;;
  Linux-x86_64|Linux-amd64) TARGET=linux-x64 ;;
  Linux-aarch64|Linux-arm64) TARGET=linux-arm64 ;;
  *)
    echo "terminal-browser does not support $(uname -s) $(uname -m)" >&2
    exit 1
    ;;
esac

ROW="$(printf '%s\n' "$PLATFORMS" | awk -v t="$TARGET" '$1 == t')"
if [ -z "$ROW" ]; then
  echo "terminal-browser $VERSION has no build for $TARGET" >&2
  exit 1
fi
read -r _ DOWNLOAD_URL SHA256 SIZE <<EOF
$ROW
EOF

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

TARBALL="$TMP/terminal-browser.tar.gz"
echo "downloading terminal-browser $VERSION ($((SIZE / 1000000)) MB)"
curl -fL --retry 3 --retry-delay 2 --progress-bar "$DOWNLOAD_URL" -o "$TARBALL"

if command -v sha256sum >/dev/null 2>&1; then
  CHECK="sha256sum -c -"
else
  CHECK="shasum -a 256 -c -"
fi
echo "$SHA256  $TARBALL" | $CHECK >/dev/null || {
  echo "download corrupted (checksum mismatch), try again" >&2
  exit 1
}

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
BIN_HOME="${XDG_BIN_HOME:-$HOME/.local/bin}"

mkdir -p "$DATA_HOME/terminal-browser/builds"
INSTALLS="$(cd "$DATA_HOME/terminal-browser" && pwd -P)"
APP="$INSTALLS/app"
BUILD="$INSTALLS/builds/$VERSION-${SHA256:0:12}"

if [ ! -d "$BUILD" ]; then
  STAGING="$INSTALLS/builds/.staging-$$"
  rm -rf "$STAGING"
  mkdir "$STAGING"
  trap 'rm -rf "$TMP" "$STAGING"' EXIT
  tar -xzf "$TARBALL" -C "$STAGING" --strip-components 1
  if ! "$STAGING/bin/terminal-browser" --version >/dev/null; then
    # fixme: placeholder copy
    echo "terminal-browser $VERSION does not start on this machine, so it was not installed" >&2
    exit 1
  fi
  mv "$STAGING" "$BUILD"
fi

if [ -d "$APP" ] && [ ! -L "$APP" ]; then
  pkill -f "$APP/browser/dist/main\.js" 2>/dev/null || true
  rm -rf "$APP"
fi
ln -s "builds/${BUILD##*/}" "$APP.$$"
if [ "$(uname -s)" = Darwin ]; then mv -fh "$APP.$$" "$APP"; else mv -fT "$APP.$$" "$APP"; fi

RUNNING="$(ps -A -ww -o command=)"
for old in "$INSTALLS/builds"/*; do
  [ "$old" != "$BUILD" ] || continue
  case "$RUNNING" in
    *"$old/"*) ;;
    *) rm -rf "$old" ;;
  esac
done
find "$INSTALLS/builds" -maxdepth 1 -name '.staging-*' -mtime +1 -exec rm -rf {} +

mkdir -p "$BIN_HOME"
cat > "$BIN_HOME/terminal-browser" <<EOF
#!/bin/sh
exec "$APP/bin/terminal-browser" "\$@"
EOF
chmod +x "$BIN_HOME/terminal-browser"

TB="$BIN_HOME/tb"
FOUND_TB="$(command -v tb || true)"
short=1
if [ "$(readlink "$TB" 2>/dev/null)" != terminal-browser ]; then
  if [ -e "$TB" ] || [ -L "$TB" ] || [ -n "$FOUND_TB" ]; then
    short=0
  else
    ln -s terminal-browser "$TB"
  fi
elif [ -n "$FOUND_TB" ] && ! [ "$FOUND_TB" -ef "$TB" ]; then
  short=0
fi

echo "installed terminal-browser $(cat "$APP/VERSION")${CHANNEL:+ ($CHANNEL)}"

ready=1
if [ -z "${TERMINAL_BROWSER_SKIP_SETUP:-}" ]; then
  echo
  if ( : </dev/tty ) 2>/dev/null; then
    "$APP/bin/terminal-browser" setup </dev/tty || ready=0
  else
    "$APP/bin/terminal-browser" setup </dev/null || ready=0
  fi
fi
case ":$PATH:" in
  *":$BIN_HOME:"*) ;;
  *)
    echo
    echo "add $BIN_HOME to your PATH first:"
    case "${SHELL:-}" in
      */zsh) echo "  echo 'export PATH=\"$BIN_HOME:\$PATH\"' >> ~/.zshrc && exec zsh" ;;
      */bash) echo "  echo 'export PATH=\"$BIN_HOME:\$PATH\"' >> ~/.bashrc && exec bash" ;;
      *) echo "  export PATH=\"$BIN_HOME:\$PATH\" (add it to your shell's rc file)" ;;
    esac
    ;;
esac
if [ "$ready" = 1 ]; then
  echo
  if [ "$short" = 1 ]; then
    echo "Run terminal-browser or tb to start"
  else
    # fixme: placeholder copy
    echo "Run terminal-browser to start"
  fi
fi
