#!/usr/bin/env bash
set -Eeuo pipefail

# Install a root-verified staging tree into /opt/multiimageclient and restart
# multiimageclient-ui. Run by /usr/local/sbin/multiimageclient-release or root:
#   /usr/local/sbin/multiimageclient-update --staging /var/tmp/mic-staging-XXXXXX [--wait-minutes N]
#   /usr/local/sbin/multiimageclient-update busy-check [--wait-minutes N]
#   /usr/local/sbin/multiimageclient-update disk-report

die() {
    printf 'ERROR: %s\n' "$*" >&2
    exit 1
}

[[ $EUID -eq 0 ]] || die "run as root"

if [[ "${1:-}" == "disk-report" ]]; then
    echo "=== filesystem ==="
    df -h /
    echo
    echo "=== deploy (/opt/multiimageclient) ==="
    du -sh /opt/multiimageclient
    du -sh /opt/multiimageclient/.playwright 2>/dev/null || true
    echo
    echo "=== data (/var/lib/multiimageclient) ==="
    du -sh /var/lib/multiimageclient
    du -sh /var/lib/multiimageclient/* 2>/dev/null | sort -h
    echo
    if [[ -d /var/lib/multiimageclient/saves ]]; then
        echo "=== saves top-level ==="
        du -sh /var/lib/multiimageclient/saves/* 2>/dev/null | sort -h | tail -40
        echo
        if [[ -d /var/lib/multiimageclient/saves/UiHistory ]]; then
            echo "=== UiHistory ==="
            du -sh /var/lib/multiimageclient/saves/UiHistory
            find /var/lib/multiimageclient/saves/UiHistory -mindepth 1 -maxdepth 1 -type d 2>/dev/null \
                | wc -l | awk '{print "job folders: "$1}'
        fi
    fi
    exit 0
fi

# Both checks invoke the root-owned copy installed alongside this helper.
checker=/usr/local/lib/multiimageclient-update/check-unfinished-work.py
mode=install
publish_staging=""
wait_minutes=0

while (( $# > 0 )); do
    case "$1" in
        busy-check)
            mode=busy-check
            shift
            ;;
        --staging)
            [[ -n ${2:-} ]] || die "--staging requires a directory"
            publish_staging=$2
            shift 2
            ;;
        --wait-minutes)
            [[ ${2:-} =~ ^[0-9]+$ ]] || die "--wait-minutes requires digits"
            wait_minutes=$2
            shift 2
            ;;
        *)
            die "usage: multiimageclient-update [--staging DIR | busy-check | disk-report] [--wait-minutes N]"
            ;;
    esac
done

[[ -f $checker && ! -L $checker ]] || die "missing $checker — run deploy/install-agent-deploy.sh as root"

if [[ $mode == busy-check ]]; then
    exec /usr/bin/python3 -I "$checker" --wait-minutes "$wait_minutes" \
        multiimageclient-ui multiimageclient-env-vibecoders-ai-generation
fi

[[ -n $publish_staging ]] || die "--staging DIR is required"
[[ -d $publish_staging && ! -L $publish_staging ]] || die "invalid staging directory: $publish_staging"
canonical_staging=$(readlink -f "$publish_staging")
[[ $canonical_staging =~ ^/var/tmp/mic-staging-[A-Za-z0-9]{6}$ ]] \
    || die "staging directory must live under /var/tmp/mic-staging-*: $canonical_staging"
[[ $(stat -c %u "$canonical_staging") -eq 0 ]] || die "staging directory must be owned by root"

[[ -f $canonical_staging/MultiImageClient.dll ]] \
    || die "missing staged publish at $canonical_staging"
[[ -f $canonical_staging/Ui/wwwroot/index.html ]] \
    || die "staged publish is missing Ui/wwwroot"
grep -q ram-status "$canonical_staging/Ui/wwwroot/index.html" \
    || die "staged publish is missing ram-status marker — wrong build?"

# Re-check right before touching /opt since jobs can start during staging.
checked=0
/usr/bin/python3 -I "$checker" --wait-minutes "$wait_minutes" multiimageclient-ui || checked=$?
if (( checked != 0 )); then
    rm -rf "$canonical_staging"
    if (( checked == 75 )); then
        exit 75
    fi
    die "cannot confirm the original is idle; nothing changed"
fi

printf 'Installing staged publish into /opt/multiimageclient …\n'
rsync -a --delete "$canonical_staging/" /opt/multiimageclient/
chown -R root:root /opt/multiimageclient

# Playwright's bundled node/chromium must stay world-executable under root:root /opt.
if [[ -d /opt/multiimageclient/.playwright ]]; then
    chmod -R a+rX /opt/multiimageclient/.playwright
    find /opt/multiimageclient/.playwright -type f \( -name node -o -name chrome -o -name chromium -o -name 'chrome-headless-shell' -o -name ffmpeg \) \
        -exec chmod a+x {} +
fi

socket_active=false
if systemctl is-active --quiet multiimageclient-ui.socket; then
    socket_active=true
    systemctl stop multiimageclient-ui.socket
fi
old_pid=$(systemctl show -p MainPID --value multiimageclient-ui 2>/dev/null || true)
systemctl stop multiimageclient-ui 2>/dev/null || true
if [[ -n ${old_pid:-} && $old_pid != 0 ]] && kill -0 "$old_pid" 2>/dev/null; then
    kill -9 "$old_pid" 2>/dev/null || true
    sleep 1
fi
if ss -lntp 2>/dev/null | grep -q ':5960'; then
    die "port 5960 still has a listener after stopping the selected service and socket"
fi
systemctl reset-failed multiimageclient-ui 2>/dev/null || true
if [[ $socket_active == true ]]; then
    systemctl start multiimageclient-ui.socket
fi
systemctl start multiimageclient-ui
sleep 2
systemctl is-active multiimageclient-ui >/dev/null \
    || die "multiimageclient-ui failed to become active"

rm -rf "$canonical_staging"

printf 'OK.\n'
printf '  service=%s pid=%s\n' \
    "$(systemctl is-active multiimageclient-ui)" \
    "$(systemctl show -p MainPID --value multiimageclient-ui)"
grep -c ram-status /opt/multiimageclient/Ui/wwwroot/index.html \
    | awk '{print "  ram-status markers in wwwroot: "$1}'
timeout 5 curl -sS -o /dev/null -w '  http=%{http_code} t=%{time_total}\n' http://127.0.0.1:5960/ \
    || printf '  http probe failed (may still be warming up)\n'
