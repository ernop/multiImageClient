#!/usr/bin/env bash
set -Eeuo pipefail

# Installs the newest .NET 10 SDK+runtime (workstation default) or ASP.NET Core
# runtime only (--runtime-only, for runtime-only servers like tpbeta) into
# ~/.dotnet, replacing the dotnet launcher atomically by rename, and optionally
# prunes superseded version directories.
#
# Production (runtime-only + prune, as root/tparkour on tpbeta):
#   ssh tpbeta-root \
#     'sudo -u tparkour -H bash /path/to/update-dotnet.sh --runtime-only --prune'
# Workstation (full SDK):
#   bash deploy/update-dotnet.sh [--prune]

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

runtime_only=false
prune=false
while (( $# > 0 )); do
    case "$1" in
        --runtime-only) runtime_only=true; shift ;;
        --prune) prune=true; shift ;;
        *) die "usage: update-dotnet.sh [--runtime-only] [--prune]" ;;
    esac
done

# The .NET SDK sends usage data to Microsoft unless this is set.
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
root="$HOME/.dotnet"
work=$(mktemp -d "$HOME/dotnet-update.XXXXXX")
trap 'rm -rf "$work"' EXIT

curl -sSfL -m 120 https://dot.net/v1/dotnet-install.sh -o "$work/dotnet-install.sh"
install_args=(--channel 10.0 --install-dir "$root" --skip-non-versioned-files --no-path --keep-zip --zip-path "$work/dotnet.tar.gz")
if [[ $runtime_only == true ]]; then
    install_args+=(--runtime aspnetcore)
fi

# Linux refuses to overwrite a program while it runs, and the services run
# the dotnet launcher, so the install skips it and a rename replaces it.
bash "$work/dotnet-install.sh" "${install_args[@]}"

# Microsoft's script exits without downloading when the newest version is
# already installed.
if [[ -s $work/dotnet.tar.gz ]]; then
    member=$(tar -tzf "$work/dotnet.tar.gz" | grep -x -E '(\./)?dotnet')
    tar -xzf "$work/dotnet.tar.gz" -C "$work" "$member"
    install -m 755 "$work/dotnet" "$root/dotnet.new"
    mv -f "$root/dotnet.new" "$root/dotnet"
fi

# Reports queued before the opt-out would otherwise wait to be sent.
rm -f "$root"/TelemetryStorageService/*.trn

if [[ $prune == true ]]; then
    # Keep the newest 2 installed runtime/fxr versions so an un-restarted process
    # keeps its mapped libraries until the next release restart, plus newest SDK.
    python3 - "$root" "$runtime_only" <<'PY'
import os
import re
import shutil
import sys
from pathlib import Path

root = Path(sys.argv[1])
runtime_only = sys.argv[2] == "true"

def ver_key(name: str):
    parts = re.split(r"[.\-]", name)
    return [int(p) if p.isdigit() else p for p in parts]

def prune_container(parent: Path, keep: int):
    if not parent.is_dir():
        return
    dirs = sorted((d for d in parent.iterdir() if d.is_dir()), key=lambda d: ver_key(d.name))
    if len(dirs) <= keep:
        return
    for old in dirs[:-keep]:
        print(f"Pruning superseded .NET directory: {old}")
        shutil.rmtree(old)

prune_container(root / "host" / "fxr", 2)
prune_container(root / "shared" / "Microsoft.NETCore.App", 2)
prune_container(root / "shared" / "Microsoft.AspNetCore.App", 2)
if runtime_only:
    for sdk_dir in ("sdk", "sdk-manifests", "sdk-advertising", "packs", "templates", "TelemetryStorageService"):
        p = root / sdk_dir
        if p.exists():
            print(f"Removing SDK directory on runtime-only host: {p}")
            shutil.rmtree(p)
else:
    prune_container(root / "sdk", 1)
    prune_container(root / "templates", 1)
    for pack_parent in (root / "packs").glob("*") if (root / "packs").is_dir() else ():
        if pack_parent.is_dir():
            prune_container(pack_parent, 1)
PY
fi

if [[ $runtime_only == false ]]; then
    "$root/dotnet" --list-sdks
fi
"$root/dotnet" --list-runtimes
