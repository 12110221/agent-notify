#!/usr/bin/env python3
"""agent-notify hook: 把各 agent 的"完成 / 等待确认"事件记录到 ~/.agent-notify/events.jsonl。
用法:
  python3 hook.py <agent> [--event <事件名>]    stdin: 该 agent 的 hook JSON
      agent = claude | workbuddy | trae | trae-cn | trae-cli | gemini | antigravity | opencode | openclaw
  python3 hook.py codex [--chain <原 notify 命令...>] <payload-json>
无论发生什么都以 0 退出，绝不影响 agent 本身。兼容 Python 3.6+。
"""
import json
import os
import socket
import subprocess
import sys
import time
import uuid

VERSION = "__VERSION__"
# 部分 agent（如 Trae CLI 2.0）的 stdin 不带事件名，安装时用 --event <名字> 传入
EVENT_ARG = sys.argv[sys.argv.index("--event") + 1] if "--event" in sys.argv[:-1] else ""
BASE = os.path.join(os.path.expanduser("~"), ".agent-notify")
EVENTS = os.path.join(BASE, "events.jsonl")
MAX_BYTES = 2 * 1024 * 1024


def clip(s, n):
    s = " ".join((s or "").split())
    return s if len(s) <= n else s[: n - 1] + "…"


def text_of(content):
    """从 Claude 消息 content 中取出纯文本（忽略 tool_result 等）。"""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for b in content:
            if isinstance(b, dict) and b.get("type") == "text":
                parts.append(b.get("text") or "")
        return "\n".join(parts)
    return ""


def is_real_prompt(t):
    t = (t or "").strip()
    if not t:
        return False
    # 跳过斜杠命令回显、系统注入、caveat 等
    return not t.startswith("<") and not t.startswith("[Request interrupted")


def claude_transcript(path):
    task, result = "", ""
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - 4 * 1024 * 1024))  # 只读最后 4MB
            lines = f.read().decode("utf-8", "replace").splitlines()
    except Exception:
        return task, result
    for line in reversed(lines):
        try:
            o = json.loads(line)
        except Exception:
            continue
        if o.get("isSidechain") or o.get("isMeta"):
            continue
        msg = o.get("message") or {}
        if o.get("type") == "assistant" and not result:
            result = text_of(msg.get("content"))
        elif o.get("type") == "user":
            t = text_of(msg.get("content"))
            if is_real_prompt(t):
                task = t
                break
    return task, result


def parent_cmd():
    try:
        out = subprocess.check_output(["ps", "-o", "command=", "-p", str(os.getppid())],
                                      stderr=subprocess.DEVNULL, timeout=2)
        return out.decode("utf-8", "replace")
    except Exception:
        return ""


def terminal_label():
    tp = os.environ.get("TERM_PROGRAM", "")
    if tp == "vscode":
        return "VS Code 终端"
    if tp:
        return "终端 " + tp.replace(".app", "")
    return "终端"


# ---------- 任务描述缓存：部分 agent 的完成事件不带用户指令，在 UserPromptSubmit 时先存下来 ----------
PROMPTS = os.path.join(BASE, "prompts")


def _prompt_file(agent, session):
    safe = "".join(c for c in (session or "default") if c.isalnum() or c in "-_")[:80] or "default"
    return os.path.join(PROMPTS, "%s-%s.txt" % (agent, safe))


def save_prompt(agent, session, prompt):
    if not prompt:
        return
    os.makedirs(PROMPTS, exist_ok=True)
    with open(_prompt_file(agent, session), "w", encoding="utf-8") as f:
        f.write(prompt[:2000])
    # 顺手清理一天前的缓存
    cutoff = time.time() - 86400
    for n in os.listdir(PROMPTS):
        p = os.path.join(PROMPTS, n)
        try:
            if os.path.getmtime(p) < cutoff:
                os.remove(p)
        except OSError:
            pass


def load_prompt(agent, session):
    try:
        with open(_prompt_file(agent, session), encoding="utf-8") as f:
            return f.read()
    except OSError:
        return ""


def handle_claude(data, agent="claude", source=None):
    ev_name = data.get("hook_event_name") or "Stop"
    # Trae IDE 兼容读取 ~/.claude/settings.json：在 Trae 里触发的归到 Trae（守护进程会去重）
    if agent == "claude" and os.environ.get("TRAE_PROJECT_DIR"):
        return handle_trae(data, "trae")
    if ev_name == "UserPromptSubmit":
        save_prompt(agent, data.get("session_id"), data.get("prompt") or "")
        return None
    if ev_name == "Stop" and data.get("stop_hook_active"):
        return None
    task, result = claude_transcript(data.get("transcript_path") or "")
    task = task or load_prompt(agent, data.get("session_id"))
    result = result or data.get("last_assistant_message") or ""
    if source:
        kind = "waiting" if ev_name == "Notification" else "done"
        if kind == "waiting":
            result = data.get("message") or "需要你确认"
        return dict(agent=agent, kind=kind, cwd=data.get("cwd") or os.getcwd(), task=task,
                    result=result, source=source, app=APP_NAMES.get(agent, ""),
                    session=data.get("session_id", ""))
    entry = os.environ.get("CLAUDE_CODE_ENTRYPOINT", "")
    if entry == "claude-vscode":
        src = "VS Code"
    elif entry.startswith("sdk") and entry != "sdk-cli":
        src = "SDK"
    elif entry == "claude-desktop":
        src = "桌面应用"
    else:
        src = terminal_label()
    kind = "done"
    if ev_name == "Notification":
        kind = "waiting"
        result = data.get("message") or "需要你确认"
    return dict(agent="claude", kind=kind, cwd=data.get("cwd") or os.getcwd(),
                task=task, result=result, source=src, session=data.get("session_id", ""))


def handle_antigravity(data):
    reason = data.get("terminationReason") or ""
    if reason == "USER_CANCELED" or data.get("fullyIdle") is False:
        return None
    tp = data.get("transcriptPath") or ""
    if "antigravity-cli" in tp:
        src = terminal_label()
    elif "antigravity-ide" in tp:
        src = "IDE 扩展"
    else:
        src = "Antigravity 应用"
    kind = "error" if reason == "ERROR" else "done"
    result = data.get("error") or ("" if reason in ("", "NO_TOOL_CALL") else reason)
    ws = data.get("workspacePaths") or []
    return dict(agent="antigravity", kind=kind, cwd=data.get("cwd") or (ws[0] if ws else ""),
                task=data.get("lastUserInput") or "", result=result, source=src,
                session=data.get("conversationId", ""))


def codex_thread_kind(thread_id):
    """根据会话文件判断线程类型: 'user' / 'subagent' / None(无会话文件, 如生成标题等内部线程)。"""
    if not thread_id:
        return "user"
    import glob
    home = os.environ.get("CODEX_HOME") or os.path.join(os.path.expanduser("~"), ".codex")
    pattern = os.path.join(home, "sessions", "*", "*", "*", "*%s.jsonl" % thread_id)
    for _ in range(3):  # 会话文件可能稍晚落盘
        files = glob.glob(pattern)
        if files:
            try:
                with open(files[0], encoding="utf-8", errors="replace") as f:
                    meta = json.loads(f.readline()).get("payload") or {}
            except Exception:
                return "user"
            src = meta.get("source")
            if meta.get("thread_source") == "subagent" or (isinstance(src, dict) and "subagent" in src):
                return "subagent"
            return "user"
        time.sleep(0.3)
    return None


def handle_codex(data):
    if data.get("type") != "agent-turn-complete":
        return None
    if codex_thread_kind(data.get("thread-id")) != "user":
        return None  # 子 agent / 内部线程不通知
    msgs = data.get("input-messages") or []
    task = msgs[-1] if msgs else ""
    if not isinstance(task, str):
        task = json.dumps(task, ensure_ascii=False)
    pc = parent_cmd()
    if "app-server" in pc:
        src = "VS Code" if (".vscode" in pc or "openai.chatgpt" in pc) else "Codex 应用"
    else:
        src = terminal_label()
    return dict(agent="codex", kind="done", cwd=data.get("cwd") or os.getcwd(), task=task,
                result=data.get("last-assistant-message") or "", source=src,
                session=data.get("thread-id", ""))


# 点击通知时要激活的 macOS 应用名
APP_NAMES = {"trae": "Trae", "trae-cn": "Trae CN", "workbuddy": "WorkBuddy"}
WAITING_TYPES = ("permission_prompt", "ask_user_question", "document_review", "browser_interaction",
                 "ToolPermission")


def handle_trae(data, variant):
    """Trae IDE / Trae CN / Trae CLI 2.0。variant: trae / trae-cn / trae-cli。"""
    ev_name = data.get("hook_event_name") or EVENT_ARG or "Stop"
    session = data.get("session_id", "")
    if ev_name == "UserPromptSubmit":
        save_prompt("trae", session, data.get("prompt") or "")
        return None
    if ev_name == "Stop":
        if data.get("stop_hook_active"):
            return None
        kind, result = "done", data.get("last_assistant_message") or ""
    elif ev_name == "Notification":
        if data.get("notification_type") not in WAITING_TYPES:
            return None  # idle_prompt 与 Stop 重复
        kind, result = "waiting", data.get("message") or "需要你确认"
    else:
        return None
    if variant == "trae-cli":
        src, app = terminal_label(), ""
    else:
        src, app = ("Trae CN 应用" if variant == "trae-cn" else "Trae 应用"), APP_NAMES[variant]
    return dict(agent="trae", kind=kind, cwd=data.get("cwd") or os.environ.get("TRAE_PROJECT_DIR") or os.getcwd(),
                task=load_prompt("trae", session), result=result, source=src, app=app, session=session)


def handle_gemini(data):
    ev_name = data.get("hook_event_name") or ""
    if ev_name == "AfterAgent":
        if data.get("stop_hook_active"):
            return None
        kind, task, result = "done", data.get("prompt") or "", data.get("prompt_response") or ""
    elif ev_name == "Notification":
        kind, task, result = "waiting", "", data.get("message") or "需要你确认"
    else:
        return None
    return dict(agent="gemini", kind=kind, cwd=data.get("cwd") or os.getcwd(), task=task,
                result=result, source=terminal_label(), session=data.get("session_id", ""))


def handle_plugin(data, agent):
    """OpenCode / OpenClaw 插件直接把整理好的字段传进来。"""
    kind = data.get("kind") if data.get("kind") in ("done", "waiting", "error") else "done"
    src = data.get("source") or (terminal_label() if agent == "opencode" else "OpenClaw")
    return dict(agent=agent, kind=kind, cwd=data.get("cwd") or "", task=data.get("task") or "",
                result=data.get("result") or "", source=src, session=data.get("session") or "")


def append(ev):
    if not os.path.isdir(BASE):
        os.makedirs(BASE, exist_ok=True)
    line = json.dumps(ev, ensure_ascii=False) + "\n"
    try:
        import fcntl
    except ImportError:
        fcntl = None
    with open(EVENTS, "a+", encoding="utf-8") as f:
        if fcntl:
            fcntl.flock(f, fcntl.LOCK_EX)
        f.write(line)
        f.flush()
        if f.tell() > MAX_BYTES:  # 截断，只保留最近 300 行
            f.seek(0)
            keep = f.readlines()[-300:]
            f.seek(0)
            f.truncate()
            f.writelines(keep)
        if fcntl:
            fcntl.flock(f, fcntl.LOCK_UN)


def main():
    argv = sys.argv[1:]
    agent = argv[0] if argv else ""
    chain = []
    if agent == "codex":
        payload = argv[-1] if len(argv) >= 2 else "{}"
        if "--chain" in argv:
            i = argv.index("--chain")
            chain = argv[i + 1:-1]
        if chain:  # 保留用户原来的 codex notify 程序
            try:
                subprocess.Popen(chain + [payload], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL, start_new_session=True)
            except Exception:
                pass
        data = json.loads(payload)
        ev = handle_codex(data)
    else:
        raw = sys.stdin.read()
        data = json.loads(raw) if raw.strip() else {}
        if agent == "claude":
            ev = handle_claude(data)
        elif agent == "workbuddy":
            ev = handle_claude(data, "workbuddy", "WorkBuddy 应用")
        elif agent in ("trae", "trae-cn", "trae-cli"):
            ev = handle_trae(data, agent)
        elif agent == "gemini":
            ev = handle_gemini(data)
        elif agent in ("opencode", "openclaw"):
            ev = handle_plugin(data, agent)
        else:
            ev = handle_antigravity(data)
    if not ev:
        return
    # 供点击通知时定位窗口：终端程序名 / macOS 宿主应用的 bundle id
    ev.update(term=os.environ.get("TERM_PROGRAM", ""), bundle=os.environ.get("__CFBundleIdentifier", ""))
    ev.update(id=uuid.uuid4().hex, ts=time.time(), host=socket.gethostname(), v=VERSION,
              task=clip(ev.get("task"), 160), result=clip(ev.get("result"), 160))
    append(ev)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # 记录错误但不影响 agent
        try:
            os.makedirs(BASE, exist_ok=True)
            with open(os.path.join(BASE, "hook-error.log"), "a") as f:
                f.write("%s %r %r\n" % (time.strftime("%F %T"), sys.argv[1:2], e))
        except Exception:
            pass
    if sys.argv[1:2] in (["antigravity"], ["gemini"]):
        sys.stdout.write("{}")  # 这两个 agent 会把 stdout 当 JSON 解析
    sys.exit(0)
