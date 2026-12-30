#!/usr/bin/env bash
# Builds (unless --no-build) and installs the signed APK onto the connected phone (preferring USB cable over wireless ADB).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [ "${1:-}" != "--no-build" ]; then
  ./build.sh
fi

apk="$(ls -1 out/miic-*.apk 2>/dev/null | head -n 1 || true)"
if [ -z "$apk" ] || [ ! -f "$apk" ]; then
  echo "No built APK found in out/. Run ./build.sh first." >&2
  exit 1
fi

adb_bin="${ADB_BIN:-$(command -v adb || echo "$HOME/Android/Sdk/platform-tools/adb")}"
devices="$("$adb_bin" devices | awk 'NR>1 && $2=="device" {print $1}')"
if [ -z "$devices" ]; then
  echo "No online adb device found." >&2
  exit 1
fi

# Prefer USB serial over wireless mDNS/IP transport when both are connected.
target="$(printf '%s\n' "$devices" | grep -vE '(_adb-tls-connect|:)' | head -n 1 || true)"
if [ -z "$target" ]; then
  target="$(printf '%s\n' "$devices" | head -n 1)"
fi

echo "Installing $apk onto $target..."
"$adb_bin" -s "$target" install -r "$apk"
