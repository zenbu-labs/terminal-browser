#!/bin/sh
set -eu
cd "$(dirname "$0")"

target=$(node -p 'process.platform + "-" + process.arch')
case "$target" in
  darwin-arm64) runtime=node-bin-darwin-arm64 ;;
  darwin-x64|linux-x64|linux-arm64) runtime=node-$target ;;
  *) echo "Unsupported target $target" >&2; exit 1 ;;
esac
version=22.24.0
name=$(node -p 'require("./package.json").name.replace(/^@/, "").replace("/", "-")')
case "$name" in
  ""|.*|-*|*[!a-zA-Z0-9._~-]*)
    # fixme: placeholder copy
    echo "Choose a package name that can be used as an archive directory." >&2
    exit 1 ;;
esac

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
app=$stage/out/$name
mkdir -p "$app/bin"
cp -R dist package.json package-lock.json "$app/"
(cd "$app" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
node "$app/node_modules/@zenbu-labs/pixel/scripts/download-engine.mjs" "$target"
rm "$app/package-lock.json"

archive=$(cd "$stage" && npm pack --silent --ignore-scripts "$runtime@$version")
tar -xzf "$stage/$archive" -C "$stage" package/bin/node package/LICENSE
mv "$stage/package/bin/node" "$app/bin/node"
mv "$stage/package/LICENSE" "$app/bin/node.LICENSE"

cat > "$app/run" <<'LAUNCH'
#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname "$0")" && pwd -P)
exec "$root/bin/node" "$root/node_modules/@zenbu-labs/pixel/dist/bin.js" "$root" -- "$@"
LAUNCH
chmod +x "$app/run"
(cd "$app" && bin/node -e 'require("@zenbu-labs/pixel")')
tar -czf "$name-$target.tar.gz" -C "$stage/out" "$name"
