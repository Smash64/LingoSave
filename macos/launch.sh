#!/bin/bash
set -u
umask 077
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
bundle="$(cd -- "$(dirname -- "$0")/.." && pwd -P)"
export LINGOSAVE_DATA_DIR="$HOME/Library/Application Support/LingoSave"

alert() {
    /usr/bin/osascript - "$1" <<'APPLESCRIPT'
on run argv
    display alert "LingoSave" message (item 1 of argv)
end run
APPLESCRIPT
}

if [[ "$(/usr/bin/uname -m)" != arm64 ]]; then
    alert "这个安装包适用于运行 macOS 27 的 Apple 芯片 Mac。"
    exit 1
fi
missing=()
for tool in pwsh yt-dlp ffmpeg ffprobe; do
    command -v "$tool" >/dev/null 2>&1 || missing+=("$tool")
done
if (( ${#missing[@]} )); then
    alert "缺少运行依赖：${missing[*]}。请按安装说明安装依赖后重新打开。"
    exit 1
fi

if ! pwsh -NoProfile -NonInteractive -Command 'if ($PSVersionTable.PSVersion -lt [version]"7.6") { exit 1 }' >/dev/null 2>&1; then
    alert "本版本需要 PowerShell 7.6 或更新版本。"
    exit 1
fi

mkdir -p "$LINGOSAVE_DATA_DIR" || exit 1
session="$LINGOSAVE_DATA_DIR/mac-session"
is_ours() {
    [[ "$1" =~ ^[0-9]{4,5}$ && "$2" =~ ^[0-9a-f]{32}$ ]] &&
        /usr/bin/curl -fsS --noproxy '*' --max-time 1 "http://127.0.0.1:$1/api/health" 2>/dev/null |
        /usr/bin/grep -Fq "\"launchId\":\"$2\""
}
if [[ -r "$session" ]] && read -r running_port running_id < "$session" && is_ours "$running_port" "$running_id"; then
    /usr/bin/open "http://127.0.0.1:$running_port/"
    exit $?
fi

port=""
for candidate in 8765 8766 8767 8768 8769 8770 8771 8772; do
    if ! /usr/bin/nc -z 127.0.0.1 "$candidate" 2>/dev/null; then
        port="$candidate"
        break
    fi
done
if [[ -z "$port" ]]; then
    alert "本机服务端口暂不可用。"
    exit 1
fi
launch_id="$(/usr/bin/uuidgen | /usr/bin/tr -d '-' | /usr/bin/tr '[:upper:]' '[:lower:]')"
log="$LINGOSAVE_DATA_DIR/startup.log"
pwsh -NoProfile -NonInteractive -File "$bundle/Resources/app/run.ps1" -Port "$port" -ParentPid "$$" -LaunchId "$launch_id" > "$log" 2>&1 &
worker="$!"
request_stop() {
    if is_ours "$port" "$launch_id"; then
        : > "$LINGOSAVE_DATA_DIR/shutdown.request"
    fi
}
trap request_stop TERM INT HUP
for (( trial=0; trial<100; trial++ )); do
    if is_ours "$port" "$launch_id"; then
        printf '%s %s\n' "$port" "$launch_id" > "$session"
        /usr/bin/open "http://127.0.0.1:$port/"
        wait "$worker"
        exit $?
    fi
    kill -0 "$worker" 2>/dev/null || break
    /bin/sleep 0.2
done
request_stop
alert "下载服务未能启动。诊断记录位于：$log"
exit 1
