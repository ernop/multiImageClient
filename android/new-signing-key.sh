#!/usr/bin/env bash
# Creates the MIIC Android signing key once. Android installs an update only
# when signed with the same key as the installed app, so this refuses to replace one.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SIGNING="$SCRIPT_DIR/signing"
KEYSTORE="$SIGNING/miic.p12"
KEYPASS="$SIGNING/password.txt"

if [ -z "${JAVA_HOME:-}" ]; then
  jdk_match="$(ls -d "$HOME"/.local/opt/jdk-21* 2>/dev/null | sort -V | tail -n 1 || true)"
  if [ -n "$jdk_match" ] && [ -x "$jdk_match/bin/keytool" ]; then
    JAVA_HOME="$jdk_match"
  elif command -v keytool >/dev/null 2>&1; then
    keytool_bin="$(readlink -f "$(command -v keytool)")"
    JAVA_HOME="$(cd "$(dirname "$keytool_bin")/.." && pwd)"
  else
    echo "JAVA_HOME is unset and no JDK keytool was found." >&2
    exit 1
  fi
fi

if [ -e "$KEYSTORE" ] || [ -e "$KEYPASS" ]; then
  echo "A signing key already exists in $SIGNING. Builds must keep using it." >&2
  exit 1
fi

mkdir -p "$SIGNING"
chmod 700 "$SIGNING"
(umask 077 && head -c 32 /dev/urandom | base64 | tr -d '\n' > "$KEYPASS")

"$JAVA_HOME/bin/keytool" -genkeypair -noprompt \
  -keystore "$KEYSTORE" -storetype PKCS12 \
  -storepass:file "$KEYPASS" \
  -alias miic -keyalg RSA -keysize 4096 -validity 36500 \
  -dname "CN=MultiImageClient"
chmod 600 "$KEYSTORE"
echo "Created $KEYSTORE"
