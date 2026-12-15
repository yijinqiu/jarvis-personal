#!/bin/sh
# Manual foreground launcher. No installation, daemon, agent, or default SSH config.
set -eu
umask 077
fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
    printf '%s\n' '用法: sh relay/start-tunnel.sh [--check] SSH服务器 /绝对路径/专用私钥 /绝对路径/known_hosts [SSH端口]'
    exit 2
}
check_only=0
if [ "${1-}" = '--check' ]; then check_only=1; shift; fi
[ "$#" -ge 3 ] && [ "$#" -le 4 ] || usage
relay_host=$1
identity=$2
known_hosts=$3
relay_port=${4-22}
case "$relay_host" in ''|-*|*[!A-Za-z0-9.-]*) fail 'SSH 服务器须为 IPv4 或普通域名。';; esac
case "$relay_port" in ''|*[!0-9]*|??????*) fail 'SSH 端口无效。';; esac
[ "$relay_port" -ge 1 ] && [ "$relay_port" -le 65535 ] || fail 'SSH 端口须在 1–65535 内。'
[ "$(uname -s)" = Darwin ] || fail '此脚本仅在运行贾维斯的 Mac 上执行。'
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
client_config=$script_dir/ssh-client.conf
[ -f "$client_config" ] || fail '缺少同目录的 ssh-client.conf。'
for required in ssh curl lsof; do command -v "$required" >/dev/null 2>&1 || fail "缺少工具: $required"; done
owner=$(id -u)
for file in "$identity" "$known_hosts"; do
    case "$file" in /*) ;; *) fail '私钥和 known_hosts 必须使用绝对路径。';; esac
    case "$file" in *'"'*|*'\'*|*'%'*|*'$'*|*'
'*) fail '文件路径不能包含引号、反斜线、百分号、美元符号或换行。';; esac
    [ -f "$file" ] && [ ! -L "$file" ] || fail '私钥和 known_hosts 须为现有普通文件，不能是符号链接。'
    [ "$(stat -f %u "$file")" = "$owner" ] || fail '私钥和 known_hosts 须属于当前用户。'
    case "$(stat -f %Lp "$file")" in 400|600) ;; *) fail '请先将私钥和 known_hosts 权限设为 600（或 400）。';; esac
done

# Disable user curl settings and proxies. Only send fixed, unauthenticated
# probes to the Mac loopback listener, without following any redirect.
local_status() {
    curl -q --noproxy '*' --proto '=http' --max-time 3 --connect-timeout 2 -sS -o /dev/null -w '%{http_code}' "$@"
}
check_local() {
    # Reject a wildcard/LAN listener even when a separate loopback listener exists.
    listeners=$(LC_ALL=C lsof -nP -a -iTCP:47834 -sTCP:LISTEN -Fn 2>/dev/null) || fail '47834 尚未监听；先在贾维斯本机启用自建入口。'
    found=0
    while IFS= read -r item; do
        case "$item" in
            n127.0.0.1:47834) found=1;;
            'n[::1]:47834') ;;
            n*) fail '拒绝连接：47834 存在非回环监听，请先在本机修正。';;
        esac
    done <<EOF
$listeners
EOF
    [ "$found" -eq 1 ] || fail '未找到 127.0.0.1:47834 监听。'
    # Probe only unauthenticated rejection paths; never send a token, PIN or key.
    status=$(local_status -H 'Host: relay.example.com' -H 'Origin: https://relay.example.com' -H 'X-Jarvis: 1' \
        -H 'Content-Type: application/json' --data '{}' http://127.0.0.1:47834/jarvis/api/me) || fail '本机自建入口未响应。'
    [ "$status" = 401 ] || fail '本机入口身份检查不符（预期 401）；未连接云端。'
    status=$(local_status -H 'Host: relay.example.com' -H 'Origin: https://relay.example.com' -H 'X-Jarvis: 1' \
        -H 'Content-Type: application/json' --data '{}' http://127.0.0.1:47834/jarvis/api/enroll) || fail '本机配对拒绝检查失败。'
    [ "$status" = 403 ] || fail '本机入口没有明确拒绝 PIN 配对；未连接云端。'
    status=$(local_status -H 'Host: relay.example.com' -H 'Origin: https://invalid.example' -H 'X-Jarvis: 1' \
        -H 'Content-Type: application/json' --data '{}' http://127.0.0.1:47834/jarvis/api/me) || fail '本机来源检查失败。'
    [ "$status" = 403 ] || fail '本机入口未拒绝错误来源；未连接云端。'
    status=$(local_status -H 'Host: invalid.example' http://127.0.0.1:47834/jarvis/) || fail '本机 Host 检查失败。'
    [ "$status" = 403 ] || fail '本机入口未拒绝错误 Host；未连接云端。'
}
check_local
if [ "$check_only" -eq 1 ]; then
    printf '%s\n' '本机检查通过；未连接 SSH，也未读取私钥内容。'
    exit 0
fi
printf '%s\n' '入口 https://relay.example.com/jarvis/ 将转发至 Mac。云服务器可解密此流量。' \
    '转发地址为 127.0.0.1:14784 → Mac 127.0.0.1:47834。' \
    '保持此终端打开；Ctrl+C 停止。私钥有口令时，仅 SSH 会在终端请求解锁。'
child=''
cleanup() {
    if [ -n "$child" ]; then kill -TERM "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; child=''; fi
}
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM
trap 'cleanup; exit 129' HUP
trap cleanup EXIT
attempt=0
while :; do
    check_local
    attempt=$((attempt + 1))
    started=$(date +%s)
    printf '正在连接专用隧道（本轮第 %s 次）…\n' "$attempt"
    # The child remains owned by this foreground launcher and is always cleaned up.
    # -F excludes user/system defaults, including any accidental extra forwards.
    ssh -F "$client_config" -n -N -T -p "$relay_port" \
        -o "HostName=$relay_host" -o "UserKnownHostsFile=\"$known_hosts\"" \
        -i "$identity" jarvis-relay &
    child=$!
    result=0
    wait "$child" || result=$?
    child=''
    elapsed=$(( $(date +%s) - started ))
    [ "$elapsed" -lt 60 ] || attempt=0
    [ "$attempt" -lt 5 ] || fail '连续 5 次未稳定连接，已停止。请核对服务器指纹、密钥、账号限制及端口，再手动重试。'
    printf '隧道已断开（退出码 %s），5 秒后重试；Ctrl+C 停止。\n' "$result"
    sleep 5 &
    child=$!
    wait "$child" || true
    child=''
done
