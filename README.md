<p align="center"><img src="docs/images/icon.png" width="96" alt="Agent Notify"></p>

<h1 align="center">Agent Notify</h1>

<p align="center"><b>Free your attention.</b><br>别再隔几分钟切回去看 agent 跑完没有。<br>任务一结束，Mac 立刻告诉你是哪台机器、哪个 agent、做的什么，点一下直接跳到对应窗口。</p>

<p align="center">Claude Code · Codex · Antigravity · Gemini CLI · Trae · OpenCode · WorkBuddy · OpenClaw · Manus</p>

---

## 为什么做这个

同时开着好几个 agent 终端和窗口时，你大概也有过这种习惯：每隔一会儿就切过去看看「跑完了没」。大多数时候它还没跑完，你白切了一次；等它真跑完了，你又可能正埋头做别的事，过了很久才发现。

这种「定时巡检」的代价比看起来大：

- **切换本身很贵。** 一项对信息工作者的现场观察研究发现，人们平均每 11 分钟左右就会切换一次手头的工作，57% 的工作片段会被打断；而被打断的工作平均要 **25 分 26 秒** 才会被重新拾起，中间往往还穿插了两件多别的事。([Mark, Gonzalez & Harris, CHI 2005](https://doi.org/10.1145/1054972.1055017))
- **被打断后你会更累。** 实验显示，被打断的人为了追回进度会做得更快，但代价是更高的压力、挫败感、时间紧迫感和脑力消耗。([Mark, Gudith & Klocke, CHI 2008](https://doi.org/10.1145/1357054.1357072))
- **注意力会「残留」。** 从任务 A 切到任务 B 时，一部分注意力还挂在 A 上，B 的表现会因此下降；A 越是悬而未决，残留越多。([Leroy, 2009](https://doi.org/10.1016/j.obhdp.2009.04.002)) 一个不知道跑没跑完的 agent，恰好就是最典型的「悬而未决」。

Agent Notify 的思路很简单：**把「你去问 agent」变成「agent 来告诉你」**。你只管专心做手头的事，哪个 agent 完成、出错或者在等你确认，通知会主动找上门，点一下就回到它那里。

## 通知长什么样

<p align="center"><img src="docs/images/notification-clickable.png" width="460" alt="可点击通知"></p>

每条通知包含：

| 位置 | 内容 |
|---|---|
| 标题 | 状态图标 + 服务器（`~/.ssh/config` 里的 Host 别名，或「本机」）+ agent 名称 |
| 副标题 | 任务在哪里跑（VS Code / 桌面应用 / 哪个终端）+ 项目目录 |
| 正文 | 你给 agent 的最后一条指令，以及 agent 最后回复的摘要 |

状态分三种：✅ 完成、⏳ 等待你确认（agent 请求权限时）、❌ 出错。

### 两种通知方式

| | 可点击通知（默认） | 兜底通知 |
|---|---|---|
| 发送者 | 「Agent Notify」（扩展自带的小程序） | 「脚本编辑器」（`osascript`） |
| 点击后 | 跳到对应窗口 | 无动作 |
| 何时使用 | 已授予 Agent Notify 通知权限 | 还没授权或权限被关闭 |

<p align="center"><img src="docs/images/notification-fallback.png" width="460" alt="兜底通知"></p>

扩展启动时会自动检测通知权限：

- **从未授权过**：自动弹出系统授权窗口，点「允许」即可。
- **权限被关闭**：VS Code 里弹提示，可以一键打开「系统设置 → 通知 → Agent Notify」。
- 授权之前的通知会用兜底方式发出，一条都不会漏。打开权限后，下一条通知就恢复可点击。

### 提示音

自带三种合成音效，不用看屏幕也能听出是哪种状态：

<p align="center"><img src="docs/images/sounds.png" width="460" alt="三种提示音的波形"></p>

| 音效 | 含义 | 听起来 |
|---|---|---|
| `AgentNotify-Done` | 完成 | 明亮的上行三音，「叮—叮—叮」 |
| `AgentNotify-Waiting` | 等待确认 | 两声轻敲，像有人在敲门 |
| `AgentNotify-Error` | 出错 | 下行两音，偏低沉 |

运行 `Agent Notify: 试听提示音` 可以逐个试听。也可以在设置 `agentNotify.sound` 里换成系统音效或静音。音效文件在 [`sounds/`](sounds)，由 `sounds/make_sounds.py` 生成，可以自己改音高和时长再生成。

### 点击后跳到哪里

| 任务在哪跑 | 点击后 |
|---|---|
| VS Code 里的 agent 扩展（本机或 Remote-SSH） | 聚焦该服务器上包含这个项目的 VS Code 窗口；没有打开的就新开一个 |
| Codex 桌面应用 | 打开 Codex 并定位到这个会话 |
| Antigravity / Trae / Trae CN / WorkBuddy 桌面应用 | 切到对应应用 |
| Manus（云端） | 在浏览器中打开这个任务 |
| 本机终端（Terminal、iTerm2、Warp、Ghostty 等） | 切到对应的终端应用 |
| 服务器上的终端 | 聚焦该服务器的 VS Code 窗口 |

## 支持范围

| Agent | 形态 | 接入方式 |
|---|---|---|
| Claude Code | VS Code 扩展、`claude` CLI | `~/.claude/settings.json` 的 `Stop` / `Notification` hook |
| Codex | VS Code 扩展、桌面应用、`codex` CLI | `~/.codex/config.toml` 的 `notify`（已有的 notify 会保留并串联执行） |
| Antigravity | VS Code 扩展、桌面应用、`agy` CLI | `~/.gemini/config/plugins/agent-notify` 插件的 `Stop` hook |
| Gemini CLI | `gemini` CLI | `~/.gemini/settings.json` 的 `AfterAgent` / `Notification` hook |
| Trae / Trae CN | 桌面应用 | `~/.trae/hooks.json`、`~/.trae-cn/hooks.json` |
| Trae CLI 2.0 | `trae` CLI | `~/.trae/cli/hooks.json` |
| WorkBuddy | 桌面应用 | `~/.workbuddy/settings.json`、`~/.workbuddy-ai/settings.json` |
| OpenCode | `opencode` CLI / TUI | `~/.config/opencode/plugins/agent-notify.js` 插件 |
| OpenClaw | Gateway | `~/.openclaw/agent-notify-plugin` 插件，注册到 `openclaw.json` |
| Manus | 云端 | 守护进程用你的 API Key 每 30 秒轮询一次任务列表 |

安装器只会处理机器上实际存在的 agent，没装的直接跳过。

子 agent 不会触发通知：Codex 的子 agent 线程和内部线程（例如生成标题）、OpenCode 的子会话、OpenClaw 的 subagent 会话、Manus 的子任务都会被过滤掉，Claude Code 的 `SubagentStop` 不监听。

几点说明：

- **OpenCode**：装好插件后需要重启 OpenCode。
- **OpenClaw**：装好后需要重启 OpenClaw Gateway。为了在通知里显示任务和回复摘要，插件申请了 `hooks.allowConversationAccess` 权限；这些内容只写入你本机的事件文件。
- **Trae CLI 1.0**（`~/.trae/traecli.yaml`）没有 hook 机制，暂不支持，升级到 2.0 后重新安装即可。
- 配置文件如果不是标准 JSON（例如带注释），安装器不会去改它，会提示你手动添加。

## 安装

**要求**：macOS 11+、VS Code 1.90+、Node.js。服务器上需要 `python3`（3.6+），并且能用 `~/.ssh/config` 里的别名免密登录（`ssh <host>` 不需要输入密码）。

1. 从 [Releases](../../releases) 下载 `agent-notify-x.y.z.vsix`，或者自己构建（见下文）。
2. 在 VS Code 中运行 `Extensions: Install from VSIX...`，选择这个文件。
3. 安装后右下角会弹出「一键安装」，点它。也可以在命令面板运行 `Agent Notify: 一键安装`。
4. 系统弹出通知授权窗口时，点「允许」。
5. 运行 `Agent Notify: 发送测试通知` 确认一切正常。

「一键安装」会做这几件事：

- 在本机和 `~/.ssh/config` 里的每台服务器上安装 hook。修改前会把原配置备份为 `*.bak-agent-notify-时间戳`。
- 在 `~/.agent-notify/` 下安装通知程序和后台守护进程，并把提示音装到 `~/Library/Sounds`。守护进程由 launchd 托管，开机自启，**关掉 VS Code 也照样能收到通知**。

### 接入 Manus

1. 在 Manus 的设置里创建一个 API Key。
2. 运行 `Agent Notify: 设置 Manus API Key`，粘贴进去。

Key 保存在 VS Code 的 SecretStorage（系统钥匙串）里，另外写一份权限为 `0600` 的 `~/.agent-notify/manus-header` 供守护进程读取。请求时通过 `curl -H @文件` 传入，不会出现在进程参数里。守护进程启动后的第一轮只记录现有任务的状态，之后任务变成完成、等待确认或出错时才通知。要停用，再运行一次该命令并清空输入即可。

### 不用 VS Code，只装 hook

```bash
node hook/bundle.js install   | python3 -           # 本机
node hook/bundle.js install   | ssh <host> python3 - # 某台服务器
node hook/bundle.js uninstall | ssh <host> python3 - # 卸载并还原配置
```

守护进程本身仍需要在 Mac 上运行（`node daemon/daemon.js`）。

## 使用

状态栏右下角的 🔔 `3/3` 表示已连上的服务器数量，鼠标悬停可以看每台的状态。如果图标带点，说明没开通知权限，正在用兜底通知。

命令面板中输入 `Agent Notify`：

| 命令 | 作用 |
|---|---|
| 一键安装 | 安装守护进程，并给本机和所有服务器装 hook |
| 安装/更新 hooks | 选择部分机器安装或更新 hook |
| 卸载 hooks | 从选中的机器上移除 hook，恢复原来的配置 |
| 检测通知权限 | 重新检测并引导开启通知权限 |
| 设置 Manus API Key | 接入或停用 Manus 云端任务通知 |
| 试听提示音 | 逐个播放三种提示音 |
| 发送测试通知 | 弹一条测试通知 |
| 查看最近通知 | 列出最近 50 条通知 |
| 查看服务器连接状态 | 查看各服务器的连接状态，可以重启守护进程或打开日志 |
| 停止并移除通知守护进程 | 停掉守护进程并取消开机自启 |

## 设置

| 设置项 | 默认值 | 说明 |
|---|---|---|
| `agentNotify.servers` | `[]` | 要监听的服务器。留空表示使用 `~/.ssh/config` 里的全部 Host |
| `agentNotify.excludeServers` | `[]` | 自动发现时要排除的 Host |
| `agentNotify.sound` | `AgentNotify` | 提示音。`AgentNotify` 为自带的三种音效，也可选系统音效，留空为静音 |
| `agentNotify.notifyWaiting` | `true` | agent 等待授权时是否通知 |
| `agentNotify.showResult` | `true` | 通知里是否附带 agent 回复的摘要 |
| `agentNotify.nodePath` | `""` | 守护进程使用的 node 路径，留空自动查找 |

想让通知停在屏幕上直到你点击：在「系统设置 → 通知 → Agent Notify」里把样式改成「提醒」。

## 工作原理

```
服务器 / 本机                                   Mac
┌──────────────────────────────┐           ┌──────────────────────────────────┐
│ Claude / Gemini / Trae /     │           │ agent-notify 守护进程（launchd）   │
│ WorkBuddy ─────── hooks ─┐   │           │   · 每台服务器一条 ssh 长连接       │
│ Codex ─────────── notify ┼─► │  ssh      │   · 断线自动重连，补发断线期间的事件  │
│ Antigravity / OpenCode / │   │  tail -F  │   · 15 秒内同一会话去重             │
│ OpenClaw ─────── 插件 ───┘   │ ────────► │   · 计算点击后要打开的窗口           │
│   ~/.agent-notify/events.jsonl│          │   · 轮询 Manus API（可选）          │
└──────────────────────────────┘           │            │                     │
                                           │            ▼                     │
                                           │ AgentNotify.app → 系统通知中心      │
                                           │ （没有权限时 → osascript 兜底）     │
                                           └──────────────────────────────────┘
```

- **hook**（`hook/hook.py`）：agent 完成一轮回复时运行，把事件追加到本机的 `~/.agent-notify/events.jsonl`。事件内容包括 agent、来源、目录、任务、回复摘要。对于结束事件里不带用户指令的 agent，会在提交指令时先缓存下来。hook 出任何错都以 0 退出，不会影响 agent 本身。
- **插件**（`hook/plugins/`）：OpenCode 和 OpenClaw 没有命令式 hook，用各自的插件机制监听会话结束，再调用同一个 `hook.py`。
- **安装器**（`hook/install.py` + `hook/bundle.js`）：打包成一个自包含的 Python 脚本，经 `ssh host python3 -` 执行，只增删本工具自己的条目，修改前备份。
- **守护进程**（`daemon/daemon.js`）：只用 Node 内置模块。本机的事件文件直接轮询；每台服务器各开一条 `ssh <host> tail -F` 长连接，所以服务器上不需要额外开端口。
- **通知程序**（`notifier/`）：基于 `UNUserNotificationCenter` 的小程序，负责发出可点击的通知，并在点击时执行打开窗口的命令。
- **VS Code 扩展**（`extension.js`）：负责安装和更新 hook、管理守护进程、检测通知权限、保存 Manus Key、显示状态栏。

## 隐私

- 事件只保存在你自己的机器和服务器上（`~/.agent-notify/`），通过你自己的 ssh 连接传输。没有任何遥测。
- 唯一的外部请求是你主动配置 Manus 之后对 Manus 官方 API 的轮询。
- 通知里的任务和结果都会截断到 80 字以内。事件文件超过 2 MB 会自动截断，只保留最近 300 条。

## 卸载

1. 运行 `Agent Notify: 卸载 hooks`，选中所有机器。
2. 运行 `Agent Notify: 停止并移除通知守护进程`。
3. 在 VS Code 中卸载扩展。
4. 可选：删除 `~/.agent-notify/`（本机和服务器上都有）以及 `~/Library/Sounds/AgentNotify-*.aiff`。

## 从源码构建

```bash
git clone <this repo> && cd agent-notify
bash scripts/package.sh        # 需要 Xcode Command Line Tools（swiftc）
code --install-extension agent-notify-*.vsix
```

`notifier/build.sh` 会编译 arm64 + x86_64 通用二进制并做 ad-hoc 签名。部分版本的 Command Line Tools 里有一份重复的 `SwiftBridging` modulemap，会导致编译失败，构建脚本会用 VFS overlay 自动绕过，不会修改系统文件。

### 测试

```bash
bash scripts/test-hooks.sh     # 在临时 HOME 中模拟所有 agent：安装 → 幂等 → 事件解析 → 卸载还原
node scripts/test-daemon.js    # 守护进程离线测试：音效、去重、点击动作、Manus 状态变化
```

README 里的截图由 `docs/screenshot-src/` 下的脚本渲染，用的都是虚构的示例数据。

## 常见问题

**收不到通知？**
1. 运行 `Agent Notify: 检测通知权限`。
2. 检查「系统设置 → 通知」里 Agent Notify 和「脚本编辑器」是否允许通知。
3. 检查是否开了专注模式或勿扰模式。
4. 查看 `~/.agent-notify/daemon.log`。

**某台服务器一直显示断开？** 先在终端里执行 `ssh <host> echo ok`，确认不需要输入密码就能连上。守护进程使用 `BatchMode=yes`，不会弹出密码提示。

**某台服务器的 Codex 显示「跳过」？** 说明那台机器上的 `~/.codex/config.toml` 当前用户没有读写权限，常见于软链接指向了别人的目录。

**服务器上直接装了 Antigravity CLI，但没有 `~/.gemini`？** 先运行一次 `agy`，再重新执行「安装/更新 hooks」。

**后装的 agent 没有通知？** 安装器只处理当时已存在的 agent。装好新 agent 并运行过一次后，重新执行「安装/更新 hooks」。

**Manus 状态显示断开？** 查看「查看服务器连接状态」里的错误信息。常见原因是 Key 无效，或者网络需要代理（守护进程会自动读取系统代理设置）。

## License

[MIT](LICENSE)
