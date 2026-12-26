#!/bin/sh
set -eu
cd "$(dirname "$0")"

target=$(node -p 'process.platform + "-" + process.arch')
case "$target" in
  darwin-arm64) runtime=node-bin-darwin-arm64 ;;
  darwin-x64|linux-x64|linux-arm64) runtime=node-$target ;;
  *) echo "Unsupported target $target" >&2; exit 1 ;;
esac
version=26.12.0

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
app=$stage/app
mkdir -p "$app/bin"
cp -R dist package.json package-lock.json "$app/"
(cd "$app" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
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
tar -czf "app-$target.tar.gz" -C "$stage" app
