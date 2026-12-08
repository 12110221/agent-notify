'use strict';
// Agent Notify —— VS Code 端：负责安装 hooks（本机 + 各服务器）、管理常驻守护进程、显示连接状态。
// 通知本身由守护进程（launchd）发出，因此 VS Code 关掉后，终端 CLI / 桌面应用里的任务完成依然会通知。
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');

const BASE = path.join(os.homedir(), '.agent-notify');
const LABEL = 'com.agent-notify.daemon';
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', LABEL + '.plist');
const DAEMON_DST = path.join(BASE, 'daemon.js');
const STATUS = path.join(BASE, 'status.json');
const HISTORY = path.join(BASE, 'history.jsonl');
const LOCAL = '本机';
const AGENT_LABELS = {
  claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', gemini: 'Gemini CLI',
  trae: 'Trae', workbuddy: 'WorkBuddy', opencode: 'OpenCode', openclaw: 'OpenClaw', manus: 'Manus',
};

let ctx, out, statusItem, version;

function cfg() {
  return vscode.workspace.getConfiguration('agentNotify');
}

function sshHosts() {
  try {
    const txt = fs.readFileSync(path.join(os.homedir(), '.ssh', 'config'), 'utf8');
    const hosts = [];
    for (const line of txt.split('\n')) {
      const m = line.match(/^\s*Host\s+(.+)$/i);
      if (!m) continue;
      for (const h of m[1].trim().split(/\s+/)) if (!/[*?!]/.test(h)) hosts.push(h);
    }
    return [...new Set(hosts)];
  } catch (e) {
    return [];
  }
}

function servers() {
  const list = cfg().get('servers') || [];
  const ex = new Set(cfg().get('excludeServers') || []);
  return (list.length ? list : sshHosts()).filter((h) => !ex.has(h));
}

// ---------- 守护进程 ----------
function writeDaemonConfig() {
  fs.mkdirSync(BASE, { recursive: true });
  const c = {
    servers: servers(),
    sound: cfg().get('sound'),
    notifyWaiting: cfg().get('notifyWaiting'),
    showResult: cfg().get('showResult'),
    manus: fs.existsSync(MANUS_HEADER),
  };
  fs.writeFileSync(path.join(BASE, 'config.json'), JSON.stringify(c, null, 2));
}

// ---------- Manus API Key：存在 VS Code SecretStorage（系统钥匙串），同时写一份 0600 的 header 文件给守护进程 ----------
const MANUS_HEADER = path.join(BASE, 'manus-header');
const MANUS_SECRET = 'agentNotify.manusApiKey';

function writeManusHeader(key) {
  fs.mkdirSync(BASE, { recursive: true });
  if (!key) {
    try { fs.unlinkSync(MANUS_HEADER); } catch (e) { /* ignore */ }
    return;
  }
  // 写入前确认没有换行，防止 header 注入
  if (/[\r\n]/.test(key)) throw new Error('API Key 含非法字符');
  fs.writeFileSync(MANUS_HEADER, `x-manus-api-key: ${key}\n`, { mode: 0o600 });
  fs.chmodSync(MANUS_HEADER, 0o600);
}

async function setManusKey() {
  const key = await vscode.window.showInputBox({
    title: 'Manus API Key',
    prompt: '在 manus.im → 设置 → API 中创建。只保存在本机（系统钥匙串）。留空表示关闭 Manus 通知。',
    password: true,
    ignoreFocusOut: true,
    placeHolder: 'sk-...',
  });
  if (key === undefined) return;
  const k = key.trim();
  if (k) await ctx.secrets.store(MANUS_SECRET, k);
  else await ctx.secrets.delete(MANUS_SECRET);
  writeManusHeader(k);
  writeDaemonConfig();
  vscode.window.showInformationMessage(k ? '已开启 Manus 任务通知（每 30 秒检查一次）。' : '已关闭 Manus 任务通知。');
}

function findNode() {
  const c = cfg().get('nodePath');
  const cands = [c, '/opt/homebrew/bin/node', '/usr/local/bin/node'].filter(Boolean);
  for (const p of cands) if (fs.existsSync(p)) return { bin: p, env: {} };
  try {
    const p = execFileSync('/bin/zsh', ['-lc', 'command -v node'], { timeout: 5000 }).toString().trim();
    if (p && fs.existsSync(p)) return { bin: p, env: {} };
  } catch (e) { /* ignore */ }
  // 退路：用 VS Code 自带的 Electron 当 node 跑
  return { bin: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
}

function xml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function launchctl(args) {
  try {
    execFileSync('/bin/launchctl', args, { stdio: 'pipe' });
    return true;
  } catch (e) {
    return false;
  }
}

function installDaemon(restart) {
  fs.mkdirSync(BASE, { recursive: true });
  writeDaemonConfig();
  const src = path.join(ctx.extensionPath, 'daemon', 'daemon.js');
  const srcCode = fs.readFileSync(src, 'utf8');
  const changed = !fs.existsSync(DAEMON_DST) || fs.readFileSync(DAEMON_DST, 'utf8') !== srcCode;
  if (changed) fs.writeFileSync(DAEMON_DST, srcCode);
  installNotifierApp();
  try { installSounds(); } catch (e) { out.appendLine('安装提示音失败: ' + e.message); }
  const node = findNode();
  const envXml = Object.entries(Object.assign({ PATH: '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'zh_CN.UTF-8' }, node.env))
    .map(([k, v]) => `<key>${xml(k)}</key><string>${xml(v)}</string>`).join('');
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(node.bin)}</string><string>${xml(DAEMON_DST)}</string></array>
  <key>EnvironmentVariables</key><dict>${envXml}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(path.join(BASE, 'daemon.log'))}</string>
  <key>StandardErrorPath</key><string>${xml(path.join(BASE, 'daemon.log'))}</string>
</dict></plist>
`;
  const plistChanged = !fs.existsSync(PLIST) || fs.readFileSync(PLIST, 'utf8') !== plist;
  if (plistChanged) {
    fs.mkdirSync(path.dirname(PLIST), { recursive: true });
    fs.writeFileSync(PLIST, plist);
  }
  const domain = `gui/${process.getuid()}`;
  const loaded = launchctl(['print', `${domain}/${LABEL}`]);
  if (!loaded || plistChanged) {
    if (loaded) launchctl(['bootout', `${domain}/${LABEL}`]);
    launchctl(['bootstrap', domain, PLIST]);
  } else if (changed || restart) {
    launchctl(['kickstart', '-k', `${domain}/${LABEL}`]);
  }
  out.appendLine(`守护进程已就绪（node: ${node.bin}）`);
}

// 可点击通知的小程序：复制到 ~/.agent-notify 并注册到 LaunchServices（点击通知时 macOS 靠它找到 app）
function installNotifierApp() {
  const src = path.join(ctx.extensionPath, 'notifier', 'AgentNotify.app');
  const dst = path.join(BASE, 'AgentNotify.app');
  if (!fs.existsSync(src)) return;
  const bin = 'Contents/MacOS/AgentNotify';
  const same = fs.existsSync(path.join(dst, bin)) &&
    fs.readFileSync(path.join(src, bin)).equals(fs.readFileSync(path.join(dst, bin)));
  if (!same) {
    fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(src, dst, { recursive: true });
    fs.chmodSync(path.join(dst, bin), 0o755); // vsix 解压可能丢失可执行位
    try {
      execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-f', dst]);
    } catch (e) { out.appendLine('lsregister 失败: ' + e.message); }
    out.appendLine('通知程序已安装: ' + dst);
  }
}

// ---------- 通知权限检测 ----------
const NOTIFIER_BIN = path.join(BASE, 'AgentNotify.app', 'Contents', 'MacOS', 'AgentNotify');
const NOTIF_SETTINGS_URL = 'x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.agent-notify.notifier';

function notifierStatus() {
  return new Promise((resolve) => {
    if (!fs.existsSync(NOTIFIER_BIN)) return resolve('missing');
    execFile(NOTIFIER_BIN, ['status'], { timeout: 10000 }, (err, stdout) => resolve(String(stdout || '').trim() || 'unknown'));
  });
}

function requestAuth() {
  execFile('/usr/bin/open', ['-g', path.join(BASE, 'AgentNotify.app'), '--args', 'auth']);
}

async function checkPermission(interactive) {
  let s = await notifierStatus();
  if (s === 'notDetermined') {
    requestAuth(); // 弹出系统授权窗口
    await new Promise((r) => setTimeout(r, 8000));
    s = await notifierStatus();
  }
  if (s === 'authorized' || s === 'provisional') {
    if (interactive) vscode.window.showInformationMessage('Agent Notify 通知权限已开启，点击通知可跳转到对应窗口。');
    return s;
  }
  if (s === 'missing') return s;
  if (!interactive && ctx.globalState.get('permissionMuted')) return s;
  const msg = s === 'notDetermined'
    ? 'Agent Notify 正在请求通知权限，请在右上角弹出的系统窗口中点「允许」。在此之前会用系统脚本通知兜底（点击不能跳转）。'
    : 'Agent Notify 没有通知权限，目前用系统脚本通知兜底（点击不能跳转到窗口）。请在系统设置中允许「Agent Notify」的通知。';
  const actions = s === 'notDetermined' ? ['重新请求授权', '打开通知设置'] : ['打开通知设置', '重新检测', '不再提醒'];
  vscode.window.showWarningMessage(msg, ...actions).then((x) => {
    if (x === '打开通知设置') execFile('/usr/bin/open', [NOTIF_SETTINGS_URL]);
    if (x === '重新请求授权') requestAuth();
    if (x === '重新检测') checkPermission(true);
    if (x === '不再提醒') ctx.globalState.update('permissionMuted', true);
  });
  return s;
}

// ---------- 自带提示音：放进 ~/Library/Sounds，NSSound 和 osascript 都按名字查找 ----------
const SOUND_NAMES = ['AgentNotify-Done', 'AgentNotify-Waiting', 'AgentNotify-Error'];
const USER_SOUNDS = path.join(os.homedir(), 'Library', 'Sounds');

function installSounds() {
  fs.mkdirSync(USER_SOUNDS, { recursive: true });
  for (const n of SOUND_NAMES) {
    const src = path.join(ctx.extensionPath, 'sounds', n + '.aiff');
    const dst = path.join(USER_SOUNDS, n + '.aiff');
    if (!fs.existsSync(src)) continue;
    if (!fs.existsSync(dst) || !fs.readFileSync(src).equals(fs.readFileSync(dst))) fs.copyFileSync(src, dst);
  }
}

async function previewSound() {
  const labels = { 'AgentNotify-Done': '✅ 完成', 'AgentNotify-Waiting': '⏳ 等待确认', 'AgentNotify-Error': '❌ 出错' };
  const pick = await vscode.window.showQuickPick(
    SOUND_NAMES.map((n) => ({ label: labels[n], description: n, name: n })),
    { title: 'Agent Notify 自带提示音', placeHolder: '选一个试听' });
  if (!pick) return;
  installSounds();
  execFile('/usr/bin/afplay', [path.join(USER_SOUNDS, pick.name + '.aiff')]);
}

function stopDaemon() {
  launchctl(['bootout', `gui/${process.getuid()}/${LABEL}`]);
  try { fs.unlinkSync(PLIST); } catch (e) { /* ignore */ }
}

// ---------- hooks 安装（本机 python3 / 远端 ssh python3 -） ----------
function installerScript(action) {
  return require('./hook/bundle').installerScript(action, version, ctx.extensionPath);
}

function runInstaller(host, action) {
  return new Promise((resolve) => {
    const isLocal = host === LOCAL;
    const p = isLocal
      ? spawn('/usr/bin/python3', ['-'], { stdio: 'pipe' })
      : spawn('/usr/bin/ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', host, 'python3 -'], { stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { p.kill(); stderr += '超时(60s)'; }, 60000);
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('error', (e) => (stderr += e.message));
    p.on('close', () => {
      clearTimeout(timer);
      const m = stdout.match(/AGENT_NOTIFY_RESULT (.+)/);
      if (m) {
        try { return resolve({ host, ok: true, report: JSON.parse(m[1]) }); } catch (e) { /* fallthrough */ }
      }
      resolve({ host, ok: false, error: (stderr.replace(/Welcome to JumpServer SSH Server\s*/g, '').trim() || stdout.trim() || '未知错误').slice(-300) });
    });
    p.stdin.end(installerScript(action));
  });
}

async function runOnHosts(hosts, action) {
  const verb = action === 'install' ? '安装' : '卸载';
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Agent Notify：${verb} hooks`, cancellable: false },
    async (progress) => {
      let done = 0;
      const results = await Promise.all(hosts.map((h) => runInstaller(h, action).then((r) => {
        progress.report({ message: `${++done}/${hosts.length} ${h}`, increment: 100 / hosts.length });
        return r;
      })));
      out.appendLine(`\n===== ${verb} hooks ${new Date().toLocaleString()} =====`);
      for (const r of results) {
        if (r.ok) {
          out.appendLine(`[${r.host}] ✓`);
          for (const [k, name] of Object.entries(AGENT_LABELS)) {
            if (r.report[k] !== undefined) out.appendLine(`    ${name.padEnd(12)} ${r.report[k]}`);
          }
        } else {
          out.appendLine(`[${r.host}] ✗  ${r.error}`);
        }
      }
      const bad = results.filter((r) => !r.ok);
      const warn = results.filter((r) => r.ok && JSON.stringify(r.report).includes('无权限'));
      const msg = `${verb}完成：成功 ${results.length - bad.length}/${results.length}` +
        (bad.length ? `，失败：${bad.map((r) => r.host).join(', ')}` : '') +
        (warn.length ? `（${warn.map((r) => r.host).join(', ')} 有部分跳过）` : '');
      (bad.length || warn.length ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(msg, '查看详情')
        .then((x) => x && out.show());
      return results;
    });
}

async function pickHosts(title) {
  const all = [LOCAL, ...servers()];
  const picks = await vscode.window.showQuickPick(all.map((h) => ({ label: h, picked: true })), { canPickMany: true, title });
  return picks && picks.map((p) => p.label);
}

// ---------- 状态栏 ----------
function readStatus() {
  try { return JSON.parse(fs.readFileSync(STATUS, 'utf8')); } catch (e) { return null; }
}

function daemonAlive(st) {
  if (!st || !st.pid) return false;
  try { process.kill(st.pid, 0); return true; } catch (e) { return false; }
}

function refreshStatusBar() {
  const st = readStatus();
  if (!fs.existsSync(PLIST)) {
    statusItem.text = '$(bell-slash) Agent Notify';
    statusItem.tooltip = '未安装，点击一键安装';
    statusItem.command = 'agentNotify.setup';
    return statusItem.show();
  }
  statusItem.command = 'agentNotify.status';
  if (!daemonAlive(st)) {
    statusItem.text = '$(bell-slash) 通知未运行';
    statusItem.tooltip = '守护进程未运行，点击查看';
    return statusItem.show();
  }
  const entries = Object.entries(st.servers || {}).filter(([n]) => n !== LOCAL);
  const ok = entries.filter(([, s]) => s.state === 'connected').length;
  const clickable = st.notifier === 'authorized' || st.notifier === 'provisional';
  statusItem.text = `$(${clickable ? 'bell' : 'bell-dot'}) ${ok}/${entries.length}`;
  const md = new vscode.MarkdownString(`**Agent Notify** 服务器连接\n\n${clickable ? '' : '⚠️ 未开启通知权限，正在用系统脚本通知兜底（不可点击跳转）。运行「Agent Notify: 检测通知权限」\n\n'}`);
  for (const [n, s] of entries) md.appendMarkdown(`${s.state === 'connected' ? '🟢' : s.state === 'connecting' ? '🟡' : '🔴'} ${n}${s.error ? ` — ${s.error.slice(0, 80)}` : ''}\n\n`);
  statusItem.tooltip = md;
  statusItem.show();
}

// ---------- 命令 ----------
async function setup() {
  installDaemon(false);
  checkPermission(false);
  await runOnHosts([LOCAL, ...servers()], 'install');
  ctx.globalState.update('installedVersion', version);
  setTimeout(refreshStatusBar, 3000);
}

function showHistory() {
  let lines = [];
  try { lines = fs.readFileSync(HISTORY, 'utf8').trim().split('\n').filter(Boolean).slice(-50).reverse(); } catch (e) { /* empty */ }
  const names = AGENT_LABELS;
  const items = lines.map((l) => {
    try {
      const e = JSON.parse(l);
      return {
        label: `${e.kind === 'waiting' ? '⏳' : e.kind === 'error' ? '❌' : '✅'} ${e.server} · ${names[e.agent] || e.agent}`,
        description: `${new Date(e.shownAt).toLocaleString()} · ${e.source || ''} · ${e.cwd ? path.basename(e.cwd) : ''}`,
        detail: `${e.task || ''}${e.result ? '  →  ' + e.result : ''}`,
      };
    } catch (err) { return null; }
  }).filter(Boolean);
  vscode.window.showQuickPick(items.length ? items : [{ label: '暂无通知记录' }], { title: '最近通知', matchOnDetail: true });
}

function showStatus() {
  const st = readStatus();
  const items = [];
  items.push({ label: daemonAlive(st) ? '$(check) 守护进程运行中' : '$(error) 守护进程未运行', description: st ? `pid ${st.pid}` : '', action: 'restart' });
  for (const [n, s] of Object.entries((st && st.servers) || {})) {
    items.push({
      label: `${s.state === 'connected' ? '🟢' : s.state === 'connecting' ? '🟡' : '🔴'} ${n}`,
      description: s.last ? `上次通知 ${new Date(s.last).toLocaleTimeString()}` : '',
      detail: s.error || undefined,
    });
  }
  items.push({ label: '$(debug-restart) 重启守护进程', action: 'restart' });
  items.push({ label: '$(output) 打开守护进程日志', action: 'log' });
  vscode.window.showQuickPick(items, { title: 'Agent Notify 状态' }).then((x) => {
    if (!x) return;
    if (x.action === 'restart') { installDaemon(true); setTimeout(refreshStatusBar, 3000); }
    if (x.action === 'log') vscode.window.showTextDocument(vscode.Uri.file(path.join(BASE, 'daemon.log')));
  });
}

function activate(context) {
  ctx = context;
  version = context.extension.packageJSON.version;
  out = vscode.window.createOutputChannel('Agent Notify');
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  context.subscriptions.push(out, statusItem);

  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  reg('agentNotify.setup', setup);
  reg('agentNotify.installHooks', async () => { const h = await pickHosts('安装/更新 hooks 到哪些机器'); if (h && h.length) await runOnHosts(h, 'install'); });
  reg('agentNotify.uninstallHooks', async () => { const h = await pickHosts('从哪些机器卸载 hooks'); if (h && h.length) await runOnHosts(h, 'uninstall'); });
  reg('agentNotify.checkPermission', () => checkPermission(true));
  reg('agentNotify.setManusKey', setManusKey);
  reg('agentNotify.previewSound', previewSound);
  // 守护进程的 header 文件丢失（例如手动清理了 ~/.agent-notify）时，从钥匙串恢复
  ctx.secrets.get(MANUS_SECRET).then((k) => {
    if (k && !fs.existsSync(MANUS_HEADER)) { writeManusHeader(k); writeDaemonConfig(); }
  });
  reg('agentNotify.test', () => { fs.mkdirSync(BASE, { recursive: true }); fs.writeFileSync(path.join(BASE, 'test'), String(Date.now())); });
  reg('agentNotify.history', showHistory);
  reg('agentNotify.status', showStatus);
  reg('agentNotify.restartDaemon', () => { installDaemon(true); setTimeout(refreshStatusBar, 3000); });
  reg('agentNotify.stopDaemon', () => { stopDaemon(); refreshStatusBar(); vscode.window.showInformationMessage('通知守护进程已停止并移除（hooks 保留，可用"卸载 hooks"移除）'); });

  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('agentNotify') && fs.existsSync(PLIST)) writeDaemonConfig();
  }));

  if (fs.existsSync(PLIST)) {
    // 已安装：确保守护进程是最新版本并在运行；扩展升级后自动更新各机器的 hook
    try { installDaemon(false); } catch (e) { out.appendLine('守护进程更新失败: ' + e.message); }
    checkPermission(false);
    if (context.globalState.get('installedVersion') !== version) {
      context.globalState.update('installedVersion', version);
      runOnHosts([LOCAL, ...servers()], 'install');
    }
  } else if (!context.globalState.get('setupPrompted')) {
    context.globalState.update('setupPrompted', true);
    vscode.window.showInformationMessage(
      `Agent Notify：为本机和 ${servers().length} 台服务器安装任务完成通知（Claude Code / Codex / Antigravity）？`, '一键安装', '稍后')
      .then((x) => x === '一键安装' && setup());
  }

  refreshStatusBar();
  const t = setInterval(refreshStatusBar, 5000);
  context.subscriptions.push({ dispose: () => clearInterval(t) });
}

function deactivate() {}

module.exports = { activate, deactivate };
