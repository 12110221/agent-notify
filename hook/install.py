# agent-notify 安装器：在目标机器（本机或远端，经 `ssh host python3 -` 执行）上安装/卸载 hooks。
# 由调用方在本文件前面注入:
#   HOOK_B64    = "<hook.py 的 base64>"
#   PLUGINS_B64 = {"opencode.js": "<base64>", "openclaw/index.ts": "<base64>", ...}
#   ACTION      = "install" | "uninstall" | "status"
# 原则：只改动本工具自己的条目；修改前备份；解析不了的配置文件一律不碰。兼容 Python 3.6+。
import base64
import json
import os
import re
import shutil
import sys
import time

HOME = os.path.expanduser("~")
BASE = os.path.join(HOME, ".agent-notify")
HOOK = os.path.join(BASE, "hook.py")
PY = sys.executable or "/usr/bin/python3"
MARK = ".agent-notify/hook.py"
report = {}


def q(s):
    return '"' + s.replace('"', '\\"') + '"'


def cmd_for(agent, event=None):
    c = "%s %s %s" % (q(PY), q(HOOK), agent)
    return c + (" --event " + event if event else "")


def backup(path):
    if os.path.exists(path):
        shutil.copy2(path, path + ".bak-agent-notify-" + time.strftime("%Y%m%d%H%M%S"))


def write_file(path, data, mode=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp-agent-notify"
    with open(tmp, "wb") as f:
        f.write(data if isinstance(data, bytes) else data.encode("utf-8"))
    if os.path.exists(path):
        shutil.copymode(path, tmp)
    elif mode:
        os.chmod(tmp, mode)
    os.replace(tmp, path)


def plugin_source(name):
    src = base64.b64decode(PLUGINS_B64[name]).decode("utf-8")  # noqa: F821
    return src.replace("__PYTHON__", json.dumps(PY)[1:-1]).replace("__HOOK__", json.dumps(HOOK)[1:-1])


def write_hook():
    os.makedirs(BASE, exist_ok=True)
    with open(HOOK, "wb") as f:
        f.write(base64.b64decode(HOOK_B64))  # noqa: F821
    os.chmod(HOOK, 0o755)
    p = os.path.join(BASE, "events.jsonl")
    if not os.path.exists(p):
        open(p, "a").close()


# ---------- 通用：合并 JSON 配置里的 hooks 对象 ----------
def merge_json_hooks(path, entries, action, top=None, key="hooks"):
    """entries: {事件名: hook 组(dict)}。先删掉本工具的旧条目，install 时再追加新条目。"""
    data = {}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            txt = f.read()
        try:
            data = json.loads(txt) if txt.strip() else {}
        except ValueError:
            return "%s 不是标准 JSON（可能含注释），未修改，请手动添加" % path
    elif action != "install":
        return "无变化"
    before = json.dumps(data, sort_keys=True)
    hooks = data.get(key) or {}
    for ev in list(hooks.keys()):
        groups = hooks[ev] if isinstance(hooks[ev], list) else []
        new = [g for g in groups if MARK not in json.dumps(g)]
        if new:
            hooks[ev] = new
        else:
            del hooks[ev]
    if action == "install":
        for ev, group in entries.items():
            hooks.setdefault(ev, []).append(group)
        for k, v in (top or {}).items():
            data.setdefault(k, v)
    if hooks:
        data[key] = hooks
    else:
        data.pop(key, None)
    if json.dumps(data, sort_keys=True) == before:
        return "无变化（已安装）" if action == "install" else "无变化"
    backup(path)
    write_file(path, json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    return ("已安装 %s" % "/".join(entries)) if action == "install" else "已移除"


def group(command, timeout=10, **extra):
    g = dict(extra)
    g["hooks"] = [{"type": "command", "command": command, "timeout": timeout}]
    return g


def each_dir(dirs, fn, action, missing):
    """对每个存在的配置目录执行 fn，汇总结果。"""
    found = [d for d in dirs if os.path.isdir(os.path.join(HOME, d))]
    if not found:
        return missing
    return "；".join("%s: %s" % (d, fn(os.path.join(HOME, d), action)) for d in found)


# ---------- Claude Code: ~/.claude/settings.json ----------
def claude(action):
    if not os.path.isdir(os.path.join(HOME, ".claude")):
        return "未安装，跳过"
    c = cmd_for("claude")
    return merge_json_hooks(os.path.join(HOME, ".claude", "settings.json"), {
        "Stop": group(c),
        "Notification": group(c, matcher="permission_prompt"),
    }, action)


# ---------- WorkBuddy（腾讯，Claude Code 风格）: ~/.workbuddy 与 ~/.workbuddy-ai ----------
def workbuddy(action):
    c = cmd_for("workbuddy")
    return each_dir([".workbuddy", ".workbuddy-ai"], lambda d, a: merge_json_hooks(
        os.path.join(d, "settings.json"), {
            "UserPromptSubmit": group(c, matcher="*"),
            "Stop": group(c, matcher="*"),
            "Notification": group(c, matcher="permission_prompt"),
        }, a), action, "未安装，跳过")


# ---------- Trae IDE / Trae CN: ~/.trae/hooks.json、~/.trae-cn/hooks.json；Trae CLI 2.0: ~/.trae/cli/hooks.json ----------
def trae(action):
    results = []
    for d, variant in ((".trae", "trae"), (".trae-cn", "trae-cn")):
        if os.path.isdir(os.path.join(HOME, d)):
            c = cmd_for(variant)
            results.append("%s: %s" % (d, merge_json_hooks(os.path.join(HOME, d, "hooks.json"), {
                "UserPromptSubmit": group(c, matcher="*"),
                "Stop": group(c, matcher="*", loop_limit=5),
                "Notification": group(c, matcher="*"),
            }, action, top={"version": 1})))
    if os.path.isdir(os.path.join(HOME, ".trae", "cli")):
        results.append("Trae CLI 2.0: %s" % merge_json_hooks(os.path.join(HOME, ".trae", "cli", "hooks.json"), {
            ev: group(cmd_for("trae-cli", ev)) for ev in ("UserPromptSubmit", "Stop", "Notification")
        }, action))
    elif os.path.exists(os.path.join(HOME, ".trae", "traecli.yaml")) and action == "install":
        results.append("检测到 Trae CLI 1.0（traecli.yaml），暂不支持，升级到 2.0 后重新安装")
    return "；".join(results) or "未安装，跳过"


# ---------- Gemini CLI: ~/.gemini/settings.json（AfterAgent / Notification，timeout 单位为毫秒） ----------
def gemini(action):
    g = os.path.join(HOME, ".gemini")
    markers = ("settings.json", "tmp", "oauth_creds.json", "google_accounts.json")
    if not any(os.path.exists(os.path.join(g, m)) for m in markers):
        return "未安装，跳过"  # ~/.gemini 也可能只是 Antigravity 的目录
    c = cmd_for("gemini")
    return merge_json_hooks(os.path.join(g, "settings.json"), {
        "AfterAgent": {"hooks": [{"type": "command", "name": "agent-notify", "command": c, "timeout": 10000}]},
        "Notification": {"hooks": [{"type": "command", "name": "agent-notify", "command": c, "timeout": 10000}]},
    }, action)


# ---------- Codex: ~/.codex/config.toml 顶层 notify ----------
NOTIFY_RE = re.compile(r"^notify\s*=\s*(.+?)\s*$")


def parse_toml_array(s):
    try:
        return json.loads(s)
    except Exception:
        import ast
        return list(ast.literal_eval(s))


def codex(action):
    d = os.path.join(os.environ.get("CODEX_HOME") or os.path.join(HOME, ".codex"))
    p = os.path.join(d, "config.toml")
    try:
        if not os.path.isdir(d):
            return "未安装，跳过"
        lines = open(p, encoding="utf-8").read().splitlines() if os.path.exists(p) else []
    except PermissionError:
        return "无权限读取 %s（可能是指向他人目录的软链接），跳过" % p
    idx, orig = None, []
    for i, line in enumerate(lines):
        if line.lstrip().startswith("["):
            break  # 只看顶层
        m = NOTIFY_RE.match(line)
        if m:
            idx = i
            orig = parse_toml_array(m.group(1))
            break
    if MARK in " ".join(orig):  # 已是本工具 → 取出被串联的原命令
        orig = orig[orig.index("--chain") + 1:] if "--chain" in orig else []
    if action == "install":
        new = [PY, HOOK, "codex"] + (["--chain"] + orig if orig else [])
        newline = "notify = " + json.dumps(new, ensure_ascii=False)
    else:
        newline = ("notify = " + json.dumps(orig, ensure_ascii=False)) if orig else None
    if idx is not None and newline is not None and lines[idx] == newline:
        return "无变化（已安装）"
    if idx is None and newline is None:
        return "无变化"
    if idx is None:
        lines.insert(0, newline)
    elif newline is None:
        del lines[idx]
    else:
        lines[idx] = newline
    backup(p)
    write_file(p, "\n".join(lines) + "\n")
    if action == "install":
        return "已设置 notify" + ("（保留原 notify 串联执行）" if orig else "")
    return "已恢复原 notify" if orig else "已移除 notify"


# ---------- Antigravity: ~/.gemini/config/plugins/agent-notify ----------
def antigravity(action):
    cfg = os.path.join(HOME, ".gemini", "config")
    pdir = os.path.join(cfg, "plugins", "agent-notify")
    if action != "install":
        if os.path.isdir(pdir):
            shutil.rmtree(pdir)
            return "已移除插件"
        return "无变化"
    if not os.path.isdir(cfg):
        return "未安装，跳过"
    files = {
        "plugin.json": json.dumps({"name": "agent-notify", "description": "任务完成时发送 Mac 通知"}, indent=2),
        "hooks.json": json.dumps({"agent-notify": {"Stop": [
            {"type": "command", "command": cmd_for("antigravity"), "timeout": 10}]}}, indent=2),
    }
    if all(os.path.exists(os.path.join(pdir, n)) and open(os.path.join(pdir, n)).read() == c for n, c in files.items()):
        return "无变化（已安装）"
    for n, c in files.items():
        write_file(os.path.join(pdir, n), c)
    return "已安装 Stop hook 插件"


# ---------- OpenCode: ~/.config/opencode/plugins/agent-notify.js ----------
def opencode(action):
    cfg = os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.join(HOME, ".config"), "opencode")
    p = os.path.join(cfg, "plugins", "agent-notify.js")
    if action != "install":
        if os.path.exists(p):
            os.remove(p)
            return "已移除插件"
        return "无变化"
    if not os.path.isdir(cfg):
        return "未安装，跳过"
    src = plugin_source("opencode.js")
    if os.path.exists(p) and open(p, encoding="utf-8").read() == src:
        return "无变化（已安装）"
    write_file(p, src)
    return "已安装插件（重启 OpenCode 生效）"


# ---------- OpenClaw: ~/.openclaw/agent-notify-plugin + openclaw.json 注册 ----------
OC_ID = "agent-notify"


def openclaw(action):
    oc = os.path.join(HOME, ".openclaw")
    pdir = os.path.join(oc, "agent-notify-plugin")
    conf = os.path.join(oc, "openclaw.json")
    if not os.path.isdir(oc):
        return "未安装，跳过"
    data = {}
    if os.path.exists(conf):
        try:
            with open(conf, encoding="utf-8") as f:
                txt = f.read()
            data = json.loads(txt) if txt.strip() else {}
        except ValueError:
            data = None
    if action == "install":
        for name in ("index.ts", "openclaw.plugin.json", "package.json"):
            write_file(os.path.join(pdir, name), plugin_source("openclaw/" + name))
    elif os.path.isdir(pdir):
        shutil.rmtree(pdir)
    if data is None:
        return ("插件文件已写入 %s，但 openclaw.json 含注释无法自动修改：请在 plugins.load.paths 中加入该目录，"
                "并设置 plugins.entries.%s = {enabled: true, hooks: {allowConversationAccess: true}}" % (pdir, OC_ID)
                if action == "install" else "已删除插件文件；openclaw.json 含注释，请手动移除 %s 的注册" % OC_ID)
    before = json.dumps(data, sort_keys=True)
    plugins = data.setdefault("plugins", {})
    load = plugins.setdefault("load", {})
    paths = [x for x in (load.get("paths") or []) if x != pdir]
    entries = plugins.setdefault("entries", {})
    allow = plugins.get("allow")
    if action == "install":
        paths.append(pdir)
        # 读取消息内容需要 conversation access（用于显示任务描述和回复摘要）
        entries[OC_ID] = {"enabled": True, "hooks": {"allowConversationAccess": True}}
        if isinstance(allow, list) and allow and OC_ID not in allow:
            allow.append(OC_ID)  # 用户启用了插件白名单时才需要加入
    else:
        entries.pop(OC_ID, None)
        if isinstance(allow, list) and OC_ID in allow:
            allow.remove(OC_ID)
    load["paths"] = paths
    for k, v in (("paths", paths), ("entries", entries)):
        if not v:
            (load if k == "paths" else plugins).pop(k, None)
    if not load:
        plugins.pop("load", None)
    if not plugins:
        data.pop("plugins", None)
    if json.dumps(data, sort_keys=True) == before:
        return "无变化（已安装）" if action == "install" else "无变化"
    backup(conf)
    write_file(conf, json.dumps(data, ensure_ascii=False, indent=2) + "\n", mode=0o600)
    return "已安装插件（重启 OpenClaw Gateway 生效）" if action == "install" else "已移除插件"


AGENTS = [("claude", claude), ("codex", codex), ("antigravity", antigravity), ("gemini", gemini),
          ("trae", trae), ("workbuddy", workbuddy), ("opencode", opencode), ("openclaw", openclaw)]


def run(name, fn):
    try:
        report[name] = fn(ACTION)  # noqa: F821
    except Exception as e:
        report[name] = "失败: %r" % (e,)


if ACTION == "install":  # noqa: F821
    write_hook()
if ACTION in ("install", "uninstall"):  # noqa: F821
    for name, fn in AGENTS:
        run(name, fn)
report["hook"] = os.path.exists(HOOK)
report["python"] = PY
print("AGENT_NOTIFY_RESULT " + json.dumps(report, ensure_ascii=False))
