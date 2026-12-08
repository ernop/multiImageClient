#!/usr/bin/env bash
set -Eeuo pipefail

# Build MultiImageClient locally from a clean detached git worktree of HEAD and
# stream the release tarball to tpbeta (/usr/local/sbin/multiimageclient-release),
# which verifies SHA-256, checks helper hashes, enforces the idle gate, and
# updates both original (AVE) and Vibecoders instances.
#
# Usage from workstation:
#   bash deploy/agent-redeploy.sh [--wait-minutes N] [--host tpbeta-root]

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

wait_minutes=0
host="tpbeta-root"
while (( $# > 0 )); do
    case "$1" in
        --wait-minutes)
            [[ ${2:-} =~ ^[0-9]+$ ]] || die "--wait-minutes requires digits"
            wait_minutes=$2
            shift 2
            ;;
        --host)
            [[ -n ${2:-} ]] || die "--host requires an SSH target"
            host=$2
            shift 2
            ;;
        *)
            die "usage: agent-redeploy.sh [--wait-minutes N] [--host SSH_HOST]"
            ;;
    esac
done

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[[ -d $repo/.git ]] || die "git checkout not found at $repo"

if [[ -n $(git -C "$repo" status --porcelain) ]]; then
    echo "NOTE: uncommitted local changes are not deployed; building committed HEAD only."
fi

wt=$(mktemp -d)
workdir=$(mktemp -d)
cleanup() {
    git -C "$repo" worktree remove --force "$wt" 2>/dev/null || rm -rf "$wt"
    rm -rf "$workdir"
}
trap cleanup EXIT

git -C "$repo" worktree add -q --detach "$wt" HEAD
tarball="$workdir/release.tar.gz"
meta="$workdir/release.env"
bash "$wt/deploy/package-release.sh" --repo "$wt" --output "$tarball" --meta "$meta"

COMMIT=""
SHA256=""
# shellcheck source=/dev/null
source "$meta"
[[ $COMMIT =~ ^[0-9a-f]{40}$ ]] || die "unexpected commit from package-release.sh: $COMMIT"
[[ $SHA256 =~ ^[0-9a-f]{64}$ ]] || die "unexpected sha256 from package-release.sh: $SHA256"

remote_cmd="release-tarball $COMMIT $SHA256"
if (( wait_minutes > 0 )); then
    remote_cmd+=" --wait-minutes $wait_minutes"
fi

echo "Streaming release ${COMMIT:0:12} to $host..."
ssh -T -o ServerAliveInterval=30 -o ServerAliveCountMax=6 "$host" \
    "/usr/local/sbin/multiimageclient-release $remote_cmd" < "$tarball"
