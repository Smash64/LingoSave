#!/bin/bash
set -u
data="$HOME/Library/Application Support/LingoSave"
if [[ ! -r "$data/mac-session" ]]; then
    printf 'LingoSave 未运行。\n'
    exit 0
fi
read -r port launch_id < "$data/mac-session"
if [[ ! "$port" =~ ^[0-9]{4,5}$ || ! "$launch_id" =~ ^[0-9a-f]{32}$ ]]; then
    printf 'LingoSave 会话信息不可用。\n'
    exit 1
fi
base="http://127.0.0.1:$port"
health="$(/usr/bin/curl -fsS --noproxy '*' --max-time 2 "$base/api/health" 2>/dev/null)" || exit 0
if [[ "$health" != *"\"launchId\":\"$launch_id\""* ]]; then
    exit 0
fi
tray="$(/usr/bin/curl -fsS --noproxy '*' --max-time 2 "$base/api/tray")" || exit 1
if [[ "$tray" != *'"activeCount":0'* || "$tray" != *'"queuedCount":0'* ]]; then
    printf '仍有进行中或排队的任务。请等待下载完成或在界面暂停任务后再退出。\n'
    exit 1
fi
: > "$data/shutdown.request"
printf '正在退出 LingoSave。\n'
