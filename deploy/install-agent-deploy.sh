#!/usr/bin/env bash
set -Eeuo pipefail

# Root installer: installs the 5 locked-down root-owned release helpers used by
# GitHub Actions (via /usr/local/sbin/multiimageclient-release) and local
# deploy/agent-redeploy.sh. Rerun whenever any of the 5 helper sources changes;
# receive-release.sh checks installed hashes against deploy-helpers.sha256 in
# every release tarball before touching /opt.
#
# Usage on tpbeta as root:
#   bash install-agent-deploy.sh [--src-dir DIR]

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || die "run as root"

src_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
while (( $# > 0 )); do
    case "$1" in
        --src-dir)
            [[ -d ${2:-} ]] || die "--src-dir requires an existing directory"
            src_dir=$2
            shift 2
            ;;
        *)
            die "usage: install-agent-deploy.sh [--src-dir DIR]"
            ;;
    esac
done

src_release="$src_dir/receive-release.sh"
src_update="$src_dir/update-shared-host.sh"
src_checker="$src_dir/check-unfinished-work.py"
src_env_tool="$src_dir/create-environment.py"
src_vibecoders="$src_dir/update-vibecoders.sh"
for required in "$src_release" "$src_update" "$src_checker" "$src_env_tool" "$src_vibecoders"; do
    [[ -f $required ]] || die "missing $required"
done

# Every file run as root must be a root-owned copy. Install Python dependencies
# before the shell callers so an interrupted install never leaves callers short.
release=/usr/local/sbin/multiimageclient-release
helper=/usr/local/sbin/multiimageclient-update
checker=/usr/local/lib/multiimageclient-update/check-unfinished-work.py
env_tool=/usr/local/lib/multiimageclient-update/create-environment.py
vibecoders=/usr/local/lib/multiimageclient-update/update-vibecoders.sh
install -d -o root -g root -m 0755 "$(dirname "$checker")"
install -o root -g root -m 0644 "$src_checker" "$checker"
install -o root -g root -m 0644 "$src_env_tool" "$env_tool"
install -o root -g root -m 0755 "$src_vibecoders" "$vibecoders"
install -o root -g root -m 0755 "$src_update" "$helper"
install -o root -g root -m 0755 "$src_release" "$release"

# Releases now stream directly to root@tpbeta; tparkour no longer needs sudo.
rm -f /etc/sudoers.d/multiimageclient-agent-deploy

printf '\nInstalled.\n'
printf '  release:    %s\n' "$release"
printf '  helper:     %s\n' "$helper"
printf '  checker:    %s\n' "$checker"
printf '  env_tool:   %s\n' "$env_tool"
printf '  vibecoders: %s\n' "$vibecoders"
