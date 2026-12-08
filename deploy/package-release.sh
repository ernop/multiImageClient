#!/usr/bin/env bash
set -Eeuo pipefail

# Build and package a framework-dependent linux-x64 release tarball plus a SHA-256
# manifest of the root-owned deploy helpers expected on tpbeta. Both GitHub Actions
# and deploy/agent-redeploy.sh invoke this single script so CI and workstation
# builds emit identical release payloads.

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
output=""
meta=""
while (( $# > 0 )); do
    case "$1" in
        --repo) repo=${2:-}; shift 2 ;;
        --output) output=${2:-}; shift 2 ;;
        --meta) meta=${2:-}; shift 2 ;;
        *) die "usage: package-release.sh [--repo DIR] --output FILE.tar.gz [--meta ENVFILE]" ;;
    esac
done

[[ -n $output ]] || die "--output is required"
[[ -d $repo/.git || -f $repo/.git ]] || die "git checkout not found at $repo"

export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
dotnet_bin="${DOTNET_ROOT:-$HOME/.dotnet}/dotnet"
if [[ ! -x $dotnet_bin ]]; then
    dotnet_bin="$(command -v dotnet || true)"
fi
[[ -x $dotnet_bin ]] || die "dotnet SDK not found"

commit=$(git -C "$repo" rev-parse HEAD)
[[ $commit =~ ^[0-9a-f]{40}$ ]] || die "unexpected git HEAD commit: $commit"

stage=$(mktemp -d)
tmp_tar=$(mktemp "$(dirname "$output")/.mic-release.XXXXXX.tar.gz")
trap 'rm -rf "$stage" "$tmp_tar"' EXIT

"$dotnet_bin" publish "$repo/MultiImageClient/MultiImageClient.csproj" \
    -c Release -r linux-x64 --self-contained false \
    -o "$stage" --nologo

[[ -f $stage/MultiImageClient.dll ]] || die "publish produced no MultiImageClient.dll"
[[ -f $stage/Ui/wwwroot/index.html ]] || die "publish missing Ui/wwwroot/index.html"
grep -q ram-status "$stage/Ui/wwwroot/index.html" \
    || die "publish missing ram-status marker in index.html"

helper_specs=(
    "deploy/receive-release.sh:/usr/local/sbin/multiimageclient-release"
    "deploy/update-shared-host.sh:/usr/local/sbin/multiimageclient-update"
    "deploy/check-unfinished-work.py:/usr/local/lib/multiimageclient-update/check-unfinished-work.py"
    "deploy/create-environment.py:/usr/local/lib/multiimageclient-update/create-environment.py"
    "deploy/update-vibecoders.sh:/usr/local/lib/multiimageclient-update/update-vibecoders.sh"
)
manifest="$stage/deploy-helpers.sha256"
: > "$manifest"
for spec in "${helper_specs[@]}"; do
    rel=${spec%%:*}
    dest=${spec#*:}
    src="$repo/$rel"
    [[ -f $src ]] || die "missing helper source: $src"
    hash=$(sha256sum "$src" | awk '{print $1}')
    printf '%s  %s\n' "$hash" "$dest" >> "$manifest"
done

tar -C "$stage" -czf "$tmp_tar" .
mv -f "$tmp_tar" "$output"
sha256=$(sha256sum "$output" | awk '{print $1}')

if [[ -n $meta ]]; then
    printf 'COMMIT=%s\nSHA256=%s\n' "$commit" "$sha256" > "$meta"
fi
printf 'commit=%s sha256=%s size=%s\n' "$commit" "$sha256" "$(stat -c %s "$output")"
