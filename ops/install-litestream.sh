#!/bin/sh
# Build step on Render: puts the pinned Litestream binary in ./bin. Skipped when it is already there.
# Set LITESTREAM_SHA256 (of the tar.gz for this version and arch) to have the download verified.
set -eu
VERSION="${LITESTREAM_VERSION:-0.3.13}"
case "$(uname -m)" in
  x86_64) ARCH=amd64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) echo "litestream: unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac
[ -x bin/litestream ] && { echo "litestream: bin/litestream already installed"; exit 0; }
mkdir -p bin
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
URL="https://github.com/benbjohnson/litestream/releases/download/v${VERSION}/litestream-v${VERSION}-linux-${ARCH}.tar.gz"
curl -fsSL "$URL" -o "$TMP/litestream.tar.gz"
if [ -n "${LITESTREAM_SHA256:-}" ]; then
  echo "${LITESTREAM_SHA256}  $TMP/litestream.tar.gz" | sha256sum -c -
else
  echo "litestream: LITESTREAM_SHA256 not set, download not verified" >&2
fi
tar -xzf "$TMP/litestream.tar.gz" -C "$TMP" litestream
mv "$TMP/litestream" bin/litestream
chmod +x bin/litestream
bin/litestream version
