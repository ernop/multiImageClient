#!/usr/bin/env bash
# Runs unit tests and builds the signed release APK under out/miic-<versionName>.apk.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [ -z "${JAVA_HOME:-}" ]; then
  jdk_match="$(ls -d "$HOME"/.local/opt/jdk-21* 2>/dev/null | sort -V | tail -n 1 || true)"
  if [ -n "$jdk_match" ] && [ -x "$jdk_match/bin/java" ]; then
    export JAVA_HOME="$jdk_match"
  elif command -v java >/dev/null 2>&1; then
    java_bin="$(readlink -f "$(command -v java)")"
    export JAVA_HOME="$(cd "$(dirname "$java_bin")/.." && pwd)"
  else
    echo "JAVA_HOME is unset and no JDK 21 installation was found." >&2
    exit 1
  fi
fi
export PATH="$JAVA_HOME/bin:$PATH"

if [ -z "${ANDROID_HOME:-}" ]; then
  if [ -d "$HOME/Android/Sdk" ]; then
    export ANDROID_HOME="$HOME/Android/Sdk"
  else
    echo "ANDROID_HOME is unset and $HOME/Android/Sdk does not exist." >&2
    exit 1
  fi
fi

if [ ! -f signing/miic.p12 ] || [ ! -f signing/password.txt ]; then
  echo "No signing key in $SCRIPT_DIR/signing/: run ./new-signing-key.sh once." >&2
  exit 1
fi

rm -f out/miic-*.apk
./gradlew --no-daemon --quiet :app:testDebugUnitTest :app:assembleRelease

version="$(sed -n 's/^ *versionName = "\(.*\)"$/\1/p' app/build.gradle.kts)"
apk="out/miic-$version.apk"
mkdir -p out
cp app/build/outputs/apk/release/app-release.apk "$apk"

if [ -f signing/expected-cert.sha256 ]; then
  expected_sha="$(tr -d '[:space:]' < signing/expected-cert.sha256)"
  apksigner_bin="$(ls -d "$ANDROID_HOME"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -n 1 || true)"
  if [ -z "$apksigner_bin" ] || [ ! -x "$apksigner_bin" ]; then
    echo "Missing apksigner in $ANDROID_HOME/build-tools/ to verify signing/expected-cert.sha256." >&2
    exit 1
  fi
  actual_sha="$("$apksigner_bin" verify --print-certs "$apk" | sed -n 's/.*certificate SHA-256 digest: \([0-9a-fA-F]*\).*/\1/p' | head -n 1)"
  if [ "$actual_sha" != "$expected_sha" ]; then
    rm -f "$apk"
    echo "Certificate mismatch: got $actual_sha, expected $expected_sha." >&2
    exit 1
  fi
fi

echo "Built $apk"
