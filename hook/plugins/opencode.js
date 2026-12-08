// Agent Notify — OpenCode 插件（由 Agent Notify 自动安装，卸载 hooks 时会自动删除）
// 会话结束 / 出错 / 等待授权时，把事件交给 ~/.agent-notify/hook.py，由 Mac 上的守护进程弹通知。
import { spawn } from "node:child_process"

const PYTHON = "__PYTHON__"
const HOOK = "__HOOK__"

const textOf = (parts) =>
  (parts || [])
    .filter((p) => p && p.type === "text" && !p.synthetic)
    .map((p) => p.text || "")
    .join("\n")

export const AgentNotify = async ({ client, directory }) => {
  const busy = new Set()
  const lastSent = new Map()

  async function sessionInfo(id) {
    let session = null
    let messages = []
    try { session = (await client.session.get({ path: { id } }))?.data } catch {}
    try { messages = (await client.session.messages({ path: { id } }))?.data || [] } catch {}
    const rev = [...messages].reverse()
    const lastUser = rev.find((m) => m?.info?.role === "user")
    const lastAssistant = rev.find((m) => m?.info?.role === "assistant")
    return {
      parent: session?.parentID,
      task: textOf(lastUser?.parts) || session?.title || "",
      result: textOf(lastAssistant?.parts),
      cwd: session?.directory || directory,
    }
  }

  function emit(payload) {
    try {
      const child = spawn(PYTHON, [HOOK, "opencode"], { stdio: ["pipe", "ignore", "ignore"], detached: true })
      child.on("error", () => {})
      child.stdin.end(JSON.stringify(payload))
      child.unref()
    } catch {}
  }

  async function report(id, kind, detail) {
    if (!id) return
    const now = Date.now()
    if (now - (lastSent.get(id + kind) || 0) < 5000) return // session.idle 与 session.status 可能同时到达
    lastSent.set(id + kind, now)
    const info = await sessionInfo(id)
    if (info.parent) return // 子 agent 会话不通知
    emit({ kind, session: id, cwd: info.cwd, task: info.task, result: detail || info.result })
  }

  return {
    event: async ({ event }) => {
      try {
        const p = event?.properties || {}
        switch (event?.type) {
          case "session.status":
            if (p.status?.type === "busy") busy.add(p.sessionID)
            else if (p.status?.type === "idle" && busy.delete(p.sessionID)) await report(p.sessionID, "done")
            break
          case "session.idle": // 旧版本事件
            busy.delete(p.sessionID)
            await report(p.sessionID, "done")
            break
          case "session.error":
            if (p.error?.name === "MessageAbortedError") break // 用户主动中断
            await report(p.sessionID, "error", p.error?.data?.message || p.error?.name || "出错")
            break
          case "permission.asked":
          case "permission.updated":
            await report(p.sessionID, "waiting", p.title || "需要你确认")
            break
        }
      } catch {}
    },
  }
}
