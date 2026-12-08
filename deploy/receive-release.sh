#!/usr/bin/env bash
set -Eeuo pipefail

# Root-owned SSH forced-command and workstation tarball receiver installed at
# /usr/local/sbin/multiimageclient-release. Accepts only:
#   release-tarball <40-hex-commit> <64-hex-sha256> [--wait-minutes N]
# Streams the .tar.gz payload from stdin, verifies SHA-256 and safe archive
# paths, checks that installed root-owned helpers match the release manifest,
# enforces the idle gate across both instances, updates original (AVE) under /opt,
# and updates Vibecoders.

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || die "run as root"

request=${SSH_ORIGINAL_COMMAND:-$*}
if [[ $request =~ ^(/usr/local/sbin/multiimageclient-release\ )?release-tarball\ ([0-9a-f]{40})\ ([0-9a-f]{64})(\ --wait-minutes\ ([0-9]{1,4}))?$ ]]; then
    commit=${BASH_REMATCH[2]}
    expected_sha256=${BASH_REMATCH[3]}
    wait_minutes=${BASH_REMATCH[5]:-0}
else
    printf "multiimageclient-release: accepts only 'release-tarball <40-hex-commit> <64-hex-sha256> [--wait-minutes N]'; refused: '%s'\n" "$request" >&2
    exit 2
fi

checker=/usr/local/lib/multiimageclient-update/check-unfinished-work.py
updater=/usr/local/sbin/multiimageclient-update
vibecoders=/usr/local/lib/multiimageclient-update/update-vibecoders.sh
for tool in "$checker" "$updater" "$vibecoders"; do
    [[ -f $tool && ! -L $tool ]] || die "missing root-owned helper $tool — run install-agent-deploy.sh"
done

exec 9>/run/multiimageclient-release.lock
if ! flock -n 9; then
    echo "BUSY: another MultiImageClient release is already in progress" >&2
    exit 75
fi

workdir=$(mktemp -d /var/tmp/mic-release-XXXXXX)
chmod 0700 "$workdir"
staging=$(mktemp -d /var/tmp/mic-staging-XXXXXX)
chmod 0755 "$staging"
trap 'rm -rf "$workdir" "$staging"' EXIT

tarball="$workdir/release.tar.gz"

# Bounded stdin read + SHA-256 verification + strict path-safe extraction.
# Duplicate original stdin onto fd 3 before binding fd 0 to the heredoc script.
/usr/bin/python3 -I - "$tarball" "$expected_sha256" "$staging" 3<&0 <<'PY'
import hashlib
import os
import sys
import tarfile
from pathlib import Path, PurePosixPath

tarball_path = Path(sys.argv[1])
expected_sha256 = sys.argv[2]
staging_root = Path(sys.argv[3]).resolve()
max_bytes = 250 * 1024 * 1024

digest = hashlib.sha256()
total = 0
with os.fdopen(3, "rb") as stream, open(tarball_path, "wb") as out:
    while True:
        chunk = stream.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise SystemExit(f"ERROR: release tarball exceeds {max_bytes} byte limit")
        digest.update(chunk)
        out.write(chunk)

if total == 0:
    raise SystemExit("ERROR: empty stdin; expected release .tar.gz stream")
actual_sha256 = digest.hexdigest()
if actual_sha256 != expected_sha256:
    raise SystemExit(f"ERROR: tarball SHA-256 mismatch: expected {expected_sha256}, got {actual_sha256}")

with tarfile.open(tarball_path, "r:gz") as tf:
    members = tf.getmembers()
    targets = []
    for member in members:
        if member.name in ("", ".", "./"):
            continue
        if member.name.startswith("/") or "\\" in member.name or "\x00" in member.name:
            raise SystemExit(f"ERROR: unsafe tar member path: {member.name!r}")
        rel = PurePosixPath(member.name)
        if ".." in rel.parts:
            raise SystemExit(f"ERROR: path traversal in tar member: {member.name!r}")
        if not (member.isreg() or member.isdir()):
            raise SystemExit(f"ERROR: unsupported non-file/dir tar member: {member.name!r}")
        dest = (staging_root / Path(*rel.parts)).resolve()
        if dest != staging_root and not dest.is_relative_to(staging_root):
            raise SystemExit(f"ERROR: tar member escapes staging root: {member.name!r}")
        targets.append((member, dest))

    for member, dest in targets:
        if member.isdir():
            dest.mkdir(parents=True, exist_ok=True)
            os.chmod(dest, 0o755)
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            src = tf.extractfile(member)
            if src is None:
                raise SystemExit(f"ERROR: unreadable tar file member: {member.name!r}")
            with src, open(dest, "wb") as out:
                while buf := src.read(1024 * 1024):
                    out.write(buf)
            os.chmod(dest, 0o755 if (member.mode & 0o111) else 0o644)
PY

manifest="$staging/deploy-helpers.sha256"
[[ -f $manifest && ! -L $manifest ]] || die "staged tarball missing deploy-helpers.sha256"

# Verify every installed root-owned helper matches the release manifest before touching /opt.
/usr/bin/python3 -I - "$manifest" <<'PY'
import hashlib
import os
import sys
from pathlib import Path

expected_paths = {
    "/usr/local/sbin/multiimageclient-release",
    "/usr/local/sbin/multiimageclient-update",
    "/usr/local/lib/multiimageclient-update/check-unfinished-work.py",
    "/usr/local/lib/multiimageclient-update/create-environment.py",
    "/usr/local/lib/multiimageclient-update/update-vibecoders.sh",
}

seen = set()
for raw in Path(sys.argv[1]).read_text(encoding="utf-8").splitlines():
    if not raw.strip():
        continue
    parts = raw.split("  ", 1)
    if len(parts) != 2 or len(parts[0]) != 64:
        raise SystemExit(f"ERROR: malformed deploy-helpers.sha256 line: {raw!r}")
    want_hash, path_str = parts
    if path_str not in expected_paths or path_str in seen:
        raise SystemExit(f"ERROR: unexpected or duplicate helper path in manifest: {path_str}")
    seen.add(path_str)
    installed = Path(path_str)
    if not installed.is_file() or installed.is_symlink():
        raise SystemExit(f"ERROR: missing root-owned helper {path_str} — run install-agent-deploy.sh as root")
    got_hash = hashlib.sha256(installed.read_bytes()).hexdigest()
    if got_hash != want_hash:
        raise SystemExit(
            f"ERROR: {path_str} differs from release manifest — "
            "as root run deploy/install-agent-deploy.sh, then rerun"
        )

missing = expected_paths - seen
if missing:
    raise SystemExit(f"ERROR: deploy-helpers.sha256 missing paths: {sorted(missing)}")
PY

rm -f "$manifest"

echo "multiimageclient-release: checking idle state"
/usr/bin/python3 -I "$checker" --wait-minutes "$wait_minutes" \
    multiimageclient-ui multiimageclient-env-vibecoders-ai-generation

echo "multiimageclient-release: original (AVE)"
"$updater" --staging "$staging" --wait-minutes "$wait_minutes"

echo "multiimageclient-release: Vibecoders"
"$vibecoders" --commit "$commit" --wait-minutes "$wait_minutes"

echo "multiimageclient-release: done at ${commit:0:12}"
