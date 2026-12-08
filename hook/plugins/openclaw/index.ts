// Agent Notify — OpenClaw 插件（由 Agent Notify 自动安装，卸载 hooks 时会自动删除）
// 每次 agent 运行结束（agent_end），把事件交给 ~/.agent-notify/hook.py，由 Mac 上的守护进程弹通知。
import { spawn } from "node:child_process";

const PYTHON = "__PYTHON__";
const HOOK = "__HOOK__";

function textOf(message: any): string {
  if (!message) return "";
  const content = message.content ?? message.text;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c: any) => (typeof c === "string" ? c : c?.type === "text" ? c.text ?? "" : ""))
      .join("\n");
  }
  return "";
}

export default function register(api: any) {
  api.on(
    "agent_end",
    async (event: any, ctx: any) => {
      try {
        const sessionKey = String(ctx?.sessionKey ?? event?.sessionKey ?? "");
        if (sessionKey.includes(":subagent:")) return; // 子 agent 不通知

        const messages: any[] = Array.isArray(event?.messages) ? event.messages : [];
        const reversed = [...messages].reverse();
        const lastUser = reversed.find((m) => m?.role === "user");
        const lastAssistant = reversed.find((m) => m?.role === "assistant");
        const ok = event?.success !== false;

        const payload = {
          kind: ok ? "done" : "error",
          session: sessionKey,
          cwd: String(ctx?.workspaceDir ?? event?.context?.workspaceDir ?? ""),
          task: textOf(lastUser),
          result: ok ? textOf(lastAssistant) : String(event?.error ?? "运行出错"),
          source: "OpenClaw",
        };

        const child = spawn(PYTHON, [HOOK, "openclaw"], { stdio: ["pipe", "ignore", "ignore"], detached: true });
        child.on("error", () => {});
        child.stdin.end(JSON.stringify(payload));
        child.unref();
      } catch {
        // 通知失败绝不影响 OpenClaw 本身
      }
    },
    { priority: 0 },
  );
}
