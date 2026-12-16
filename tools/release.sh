#!/usr/bin/env bash
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/project-env.sh" || exit 1
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
OUT=${RELEASE_DIR:-$BUILD_ROOT/release}
VERSION=${VERSION:-development}
EPOCH=${SOURCE_DATE_EPOCH:-0}
GO=${GO:-go}
case "$OUT" in "$BUILD_ROOT"/*|"$MEMENTO_RUN_ROOT"/*) project_path_usable "$OUT" || exit 1;; *) echo "Release output must be beneath BUILD_ROOT or isolated MEMENTO_RUN_ROOT" >&2; exit 1;; esac
rm -rf "$OUT"
mkdir -p "$OUT"
for ARCH in amd64 arm64; do
  STAGE="$OUT/memento-go-$VERSION-linux-$ARCH"
  mkdir -p "$STAGE"
  if [ "$ARCH" = amd64 ]; then AMD=GOAMD64=v1; else AMD=; fi
  env CGO_ENABLED=0 GOOS=linux GOARCH="$ARCH" $AMD "$GO" build -trimpath -buildvcs=false -ldflags="-s -w -X 'main.version=$VERSION' -X 'github.com/rcarmo/memento/internal/service.BuildVersion=$VERSION'" -o "$STAGE/memento-go" ./cmd/memento-go
  env CGO_ENABLED=0 GOOS=linux GOARCH="$ARCH" $AMD "$GO" build -trimpath -buildvcs=false -ldflags="-s -w" -o "$STAGE/memento-embed-go" ./cmd/memento-embed-go
  env CGO_ENABLED=0 GOOS=linux GOARCH="$ARCH" $AMD "$GO" build -trimpath -buildvcs=false -ldflags="-s -w" -o "$STAGE/memento-needle-go" ./cmd/memento-needle-go
  env CGO_ENABLED=0 GOOS=linux GOARCH="$ARCH" $AMD "$GO" build -trimpath -buildvcs=false -ldflags="-s -w" -o "$STAGE/memento-needle-model-go" ./cmd/memento-needle-model-go
  env CGO_ENABLED=0 GOOS=linux GOARCH="$ARCH" $AMD "$GO" build -trimpath -buildvcs=false -ldflags="-s -w" -o "$STAGE/memento-skill-import-go" ./cmd/memento-skill-import-go
  cp "$ROOT/LICENSE" "$STAGE/LICENSE"
  GO="$GO" GOOS=linux GOARCH="$ARCH" bash "$ROOT/tools/package-notices.sh" > "$STAGE/THIRD-PARTY-NOTICES.txt"
  chmod 0644 "$STAGE/LICENSE" "$STAGE/THIRD-PARTY-NOTICES.txt"
  printf '%s\n' "$VERSION" > "$STAGE/VERSION"
  chmod 0755 "$STAGE/memento-go" "$STAGE/memento-embed-go" "$STAGE/memento-needle-go" "$STAGE/memento-needle-model-go" "$STAGE/memento-skill-import-go"
  touch -d "@$EPOCH" "$STAGE"/*
  tar --sort=name --mtime="@$EPOCH" --owner=0 --group=0 --numeric-owner -C "$OUT" -czf "$OUT/memento-go-$VERSION-linux-$ARCH.tar.gz" "$(basename "$STAGE")"
  rm -rf "$STAGE"
done
(cd "$OUT" && sha256sum ./*.tar.gz | LC_ALL=C sort -k2 > SHA256SUMS)
