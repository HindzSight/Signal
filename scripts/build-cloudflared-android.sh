#!/usr/bin/env bash
# Builds the cloudflared binary bundled in the Android APK.
#
# Cloudflare's prebuilt linux-arm64 binary can't resolve DNS on Android (no
# /etc/resolv.conf), so we build the pinned release from source with one extra
# file (android/cloudflared/android_dns.go) and strip debug info, which also
# shrinks it by about a third.
#
# Usage: scripts/build-cloudflared-android.sh [version]   (needs git + go)
set -euo pipefail

# Keep in step with VERSION in scripts/fetch-cloudflared.mjs.
VERSION="${1:-2026.12.0}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/android/app/src/main/jniLibs/arm64-v8a/libcloudflared.so"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

git clone -q --depth 1 --branch "$VERSION" https://github.com/cloudflare/cloudflared.git "$WORK/src"
cp "$ROOT/android/cloudflared/android_dns.go" "$WORK/src/cmd/cloudflared/"
mkdir -p "$(dirname "$OUT")"
(cd "$WORK/src" && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 GOTOOLCHAIN=auto go build -trimpath \
  -ldflags "-s -w -X main.Version=$VERSION -X main.BuildTime=$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  -o "$OUT" ./cmd/cloudflared)
echo "Built $OUT ($(du -h "$OUT" | cut -f1))"
