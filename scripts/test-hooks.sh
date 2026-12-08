#!/bin/bash
# hook 端到端测试：在临时 HOME 里模拟所有 agent，验证 安装 → 幂等 → 事件解析 → 卸载还原。
#   bash scripts/test-hooks.sh
set -euo pipefail
cd "$(dirname "$0")/.."
PY=${PYTHON:-python3}
T=$(mktemp -d)/home
trap 'rm -rf "$(dirname "$T")"' EXIT
mkdir -p "$T/.claude" "$T/.codex" "$T/.trae/cli" "$T/.trae-cn" "$T/.workbuddy-ai" "$T/.gemini/tmp" \
         "$T/.gemini/config" "$T/.config/opencode" "$T/.openclaw"
echo '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo user-hook"}]}]}}' > "$T/.claude/settings.json"
printf 'model = "x"\nnotify = ["/bin/echo", "orig"]\n' > "$T/.codex/config.toml"
echo '{"plugins":{"entries":{"other":{"enabled":true}}}}' > "$T/.openclaw/openclaw.json"
cp "$T/.claude/settings.json" "$T/claude.orig"; cp "$T/.codex/config.toml" "$T/codex.orig"; cp "$T/.openclaw/openclaw.json" "$T/openclaw.orig"

run() { node hook/bundle.js "$1" | HOME="$T" "$PY" - | sed -n 's/^AGENT_NOTIFY_RESULT //p'; }
fail() { echo "FAIL: $*"; exit 1; }

r1=$(run install); r2=$(run install)
echo "$r2" | "$PY" -c 'import sys,json; d=json.load(sys.stdin); bad=[k for k,v in d.items() if isinstance(v,str) and "已安装" in v and "无变化" not in v]; sys.exit(1 if bad else 0)' \
  || fail "第二次安装不是幂等的: $r2"

H="$T/.agent-notify/hook.py"
e() { HOME="$T" "$PY" "$H" "$@" >/dev/null; }
echo '{"session_id":"t1","cwd":"/p/a","hook_event_name":"UserPromptSubmit","prompt":"任务A"}' | e trae
echo '{"session_id":"t1","cwd":"/p/a","hook_event_name":"Stop","last_assistant_message":"完成A"}' | e trae
echo '{"session_id":"t1","hook_event_name":"Notification","notification_type":"idle_prompt"}' | e trae
echo '{"session_id":"g1","cwd":"/p/b","hook_event_name":"AfterAgent","prompt":"任务B","prompt_response":"完成B"}' | e gemini
echo '{"session_id":"g1","hook_event_name":"AfterAgent","stop_hook_active":true}' | e gemini
echo '{"session_id":"w1","cwd":"/p/c","hook_event_name":"Stop","last_assistant_message":"完成C"}' | e workbuddy
echo '{"kind":"done","session":"o1","cwd":"/p/d","task":"任务D","result":"完成D"}' | e opencode
echo '{"kind":"error","session":"c1","task":"任务E","result":"超时"}' | e openclaw
e codex '{"type":"agent-turn-complete","cwd":"/p/f","input-messages":["任务F"],"last-assistant-message":"完成F"}'

got=$("$PY" -c 'import json,sys
for l in open(sys.argv[1]):
    e=json.loads(l); print("%s:%s:%s" % (e["agent"], e["kind"], e["task"]))' "$T/.agent-notify/events.jsonl")
want=$'trae:done:任务A\ngemini:done:任务B\nworkbuddy:done:\nopencode:done:任务D\nopenclaw:error:任务E\ncodex:done:任务F'
[ "$got" = "$want" ] || fail "事件不符合预期:\n$got"
[ ! -s "$T/.agent-notify/hook-error.log" ] || fail "hook 报错: $(cat "$T/.agent-notify/hook-error.log")"

run uninstall >/dev/null
for f in claude codex openclaw; do
  case $f in claude) p=.claude/settings.json;; codex) p=.codex/config.toml;; openclaw) p=.openclaw/openclaw.json;; esac
  "$PY" - "$T/$f.orig" "$T/$p" <<'EOF' || fail "$p 卸载后未还原"
import json, sys
a, b = (open(x).read() for x in sys.argv[1:])
try: ok = json.loads(a) == json.loads(b)
except ValueError: ok = a.strip() == b.strip()
sys.exit(0 if ok else 1)
EOF
done
[ ! -e "$T/.config/opencode/plugins/agent-notify.js" ] || fail "OpenCode 插件未删除"
[ ! -e "$T/.openclaw/agent-notify-plugin" ] || fail "OpenClaw 插件未删除"
echo "hook tests passed"
