#!/usr/bin/env bash
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/project-env.sh" || exit 1
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
OUT=${RELEASE_DIR:-$BUILD_ROOT/release}
VERSION=${VERSION:-development}
GO=${GO:-go}
cd "$OUT"
sha256sum -c SHA256SUMS
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
for ARCH in amd64 arm64; do
  ARCHIVE="memento-go-$VERSION-linux-$ARCH.tar.gz"
  EXPECTED="$TMP/expected-$ARCH"
  cat > "$EXPECTED" <<EOF
memento-go-$VERSION-linux-$ARCH/
memento-go-$VERSION-linux-$ARCH/LICENSE
memento-go-$VERSION-linux-$ARCH/THIRD-PARTY-NOTICES.txt
memento-go-$VERSION-linux-$ARCH/VERSION
memento-go-$VERSION-linux-$ARCH/memento-embed-go
memento-go-$VERSION-linux-$ARCH/memento-go
memento-go-$VERSION-linux-$ARCH/memento-needle-go
memento-go-$VERSION-linux-$ARCH/memento-needle-model-go
memento-go-$VERSION-linux-$ARCH/memento-skill-import-go
EOF
  tar -tzf "$ARCHIVE" > "$TMP/list-$ARCH"
  diff -u "$EXPECTED" "$TMP/list-$ARCH"
  tar -xzf "$ARCHIVE" -C "$TMP"
  NOTES="$TMP/memento-go-$VERSION-linux-$ARCH/THIRD-PARTY-NOTICES.txt"
  grep -q '^Pierre Trees 1.3.0' "$NOTES"
  grep -q 'Preact 11.0.0-beta.0' "$NOTES"
  grep -q 'modernc.org/sqlite@' "$NOTES"
  for NAME in memento-go memento-embed-go memento-needle-go memento-needle-model-go memento-skill-import-go; do
    BIN="$TMP/memento-go-$VERSION-linux-$ARCH/$NAME"
    file "$BIN" | grep -q 'statically linked'
    if readelf -d "$BIN" 2>/dev/null | grep -q NEEDED; then echo "$BIN has dynamic dependencies" >&2; exit 1; fi
    case "$ARCH" in amd64) file "$BIN" | grep -q 'x86-64';; arm64) file "$BIN" | grep -q 'ARM aarch64';; esac
  done
done
"$TMP/memento-go-$VERSION-linux-amd64/memento-go" version | grep -F "memento-go $VERSION"
