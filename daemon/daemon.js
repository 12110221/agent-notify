#!/usr/bin/env node
// agent-notify 守护进程：汇总本机 + 各服务器的 agent 完成事件，弹出 macOS 通知。
// 由 launchd 常驻运行（~/Library/LaunchAgents/com.agent-notify.daemon.plist），只依赖 Node 内置模块。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const BASE = path.join(os.homedir(), '.agent-notify');
const CONFIG = path.join(BASE, 'config.json');
const LOCAL_EVENTS = path.join(BASE, 'events.jsonl');
const STATUS = path.join(BASE, 'status.json');
const HISTORY = path.join(BASE, 'history.jsonl');

const AGENT_NAMES = {
  claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', gemini: 'Gemini CLI', trae: 'Trae',
  workbuddy: 'WorkBuddy', opencode: 'OpenCode', openclaw: 'OpenClaw', manus: 'Manus',
};
// 自带提示音：sound 设为 "AgentNotify" 时，按事件类型用三种不同的音效
const CUSTOM_SOUND = 'AgentNotify';
const CUSTOM_SOUNDS = { done: 'AgentNotify-Done', waiting: 'AgentNotify-Waiting', error: 'AgentNotify-Error' };
const KIND = {
  done: { icon: '✅', word: '完成' },
  waiting: { icon: '⏳', word: '等待确认' },
  error: { icon: '❌', word: '出错' },
};

let config = { servers: [], sound: CUSTOM_SOUND, notifyWaiting: true, showResult: true, manus: false };
const status = {}; // name -> {state, since, error, last}
const seen = new Set();
// 同一任务可能经两条路径上报（例如 Trae 同时读取 ~/.trae/hooks.json 和 ~/.claude/settings.json），15 秒内只通知一次
const recent = new Map();
function isDuplicate(ev, server) {
  if (!ev.session) return false;
  const key = `${server}|${ev.agent}|${ev.session}|${ev.kind}`;
  const now = Date.now();
  for (const [k, t] of recent) if (now - t > 15000) recent.delete(k);
  if (recent.has(key)) return true;
  recent.set(key, now);
  return false;
}

function soundFor(kind) {
  if (config.sound === CUSTOM_SOUND) return CUSTOM_SOUNDS[kind] || CUSTOM_SOUNDS.done;
  return config.sound || '';
}
const watchers = new Map(); // server -> watcher

function log(...a) {
  console.log(new Date().toISOString(), ...a);
}

function loadConfig() {
  try {
    config = Object.assign(config, JSON.parse(fs.readFileSync(CONFIG, 'utf8')));
  } catch (e) {
    log('读取配置失败，使用默认值:', e.message);
  }
}

let statusTimer = null;
function writeStatus() {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    try {
      fs.writeFileSync(STATUS, JSON.stringify({ pid: process.pid, updated: Date.now(), notifier: notifierState, servers: status }, null, 2));
    } catch (e) { /* ignore */ }
  }, 200);
}

function setStatus(name, patch) {
  status[name] = Object.assign(status[name] || {}, patch);
  writeStatus();
}

function clip(s, n) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// 事件发生时间（hook 写入的 ts，单位秒）；没有或明显不对时用当前时间。不是今天的加上日期。
function eventTime(ev) {
  const now = Date.now();
  let ms = Number(ev.ts) * 1000;
  if (!Number.isFinite(ms) || Math.abs(ms - now) > 86400 * 1000) ms = now;
  const d = new Date(ms), p = (n) => String(n).padStart(2, '0');
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return d.toDateString() === new Date(now).toDateString() ? hm : `${p(d.getMonth() + 1)}-${p(d.getDate())} ${hm}`;
}

function notify(ev, server) {
  if (!ev || !ev.id || seen.has(ev.id)) return;
  seen.add(ev.id);
  if (seen.size > 5000) seen.delete(seen.values().next().value);
  if (ev.kind === 'waiting' && !config.notifyWaiting) return;
  if (isDuplicate(ev, server)) return;

  const k = KIND[ev.kind] || KIND.done;
  const agent = AGENT_NAMES[ev.agent] || ev.agent || 'Agent';
  const project = ev.cwd ? path.basename(ev.cwd) : '';
  const title = `${k.icon} ${server} · ${agent} ${k.word} · ${eventTime(ev)}`;
  const subtitle = [ev.source, project && `📁 ${project}`].filter(Boolean).join(' · ');
  let body = ev.task ? `任务：${clip(ev.task, 80)}` : '（无任务描述）';
  if (ev.kind === 'waiting' && ev.result) body = `${clip(ev.result, 60)}｜${body}`;
  else if (config.showResult && ev.result) body += `\n结果：${clip(ev.result, 80)}`;

  let cmd = null;
  try { cmd = clickCommand(ev, server); } catch (e) { log('计算点击动作失败:', e.message); }
  post({ title, subtitle, body, sound: soundFor(ev.kind), group: `${server}/${ev.agent}`, cmd });

  const rec = Object.assign({}, ev, { server, shownAt: Date.now(), click: cmd });
  fs.appendFile(HISTORY, JSON.stringify(rec) + '\n', () => trimHistory());
  setStatus(server, { last: Date.now() });
  log('通知:', title, '|', subtitle, '|', body.replace(/\n/g, ' / '));
}

// ---------- 发通知：优先用可点击的 AgentNotify.app，失败退回 osascript ----------
const NOTIFIER = path.join(BASE, 'AgentNotify.app', 'Contents', 'MacOS', 'AgentNotify');

function postOsascript(n) {
  // 通过 argv 传参，避免 AppleScript 注入
  const script = [
    'on run argv',
    'display notification (item 3 of argv) with title (item 1 of argv) subtitle (item 2 of argv)' +
      (n.sound ? ' sound name (item 4 of argv)' : ''),
    'end run',
  ];
  const args = [];
  script.forEach((l) => args.push('-e', l));
  args.push(n.title, n.subtitle, n.body, n.sound);
  execFile('/usr/bin/osascript', args, (err) => err && log('osascript 失败:', err.message));
}

// 通知权限状态：authorized / notDetermined / denied / alertsDisabled / missing
let notifierState = 'unknown';
let lastAuthPrompt = 0;

function checkNotifier(cb) {
  if (!fs.existsSync(NOTIFIER)) { notifierState = 'missing'; writeStatus(); return cb && cb(); }
  execFile(NOTIFIER, ['status'], { timeout: 10000 }, (err, stdout) => {
    const s = String(stdout || '').trim() || 'unknown';
    if (s !== notifierState) log('通知权限状态:', s);
    notifierState = s;
    writeStatus();
    // 从未授权过：经 LaunchServices 启动一次，弹出系统授权窗口（最多每 6 小时一次）
    if (s === 'notDetermined' && Date.now() - lastAuthPrompt > 6 * 3600 * 1000) {
      lastAuthPrompt = Date.now();
      execFile('/usr/bin/open', ['-g', path.join(BASE, 'AgentNotify.app'), '--args', 'auth']);
    }
    if (cb) cb();
  });
}

function post(n) {
  if (!fs.existsSync(NOTIFIER) || (notifierState !== 'authorized' && notifierState !== 'provisional' && notifierState !== 'unknown')) {
    postOsascript(n); // 未授权：用系统脚本通知兜底（不可点击，但不会漏）
    checkNotifier();  // 顺便复查，用户刚开了权限的话下一条就恢复可点击
    return;
  }
  execFile(NOTIFIER, ['post', JSON.stringify(n)], { timeout: 15000 }, (err) => {
    if (err) {
      log('AgentNotify.app 发送失败，改用系统通知:', err.code === 3 ? '未授权' : err.message);
      postOsascript(n);
      checkNotifier();
    }
  });
}

// ---------- 点击通知时执行的命令：打开对应窗口 ----------
const CODE_CLI = [
  '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
  path.join(os.homedir(), 'Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'),
].find((p) => fs.existsSync(p));
const VSCODE_STORAGE = path.join(os.homedir(), 'Library/Application Support/Code/User/globalStorage/storage.json');
const TERM_BUNDLES = {
  Apple_Terminal: 'com.apple.Terminal',
  'iTerm.app': 'com.googlecode.iterm2',
  WarpTerminal: 'dev.warp.Warp-Stable',
  ghostty: 'com.mitchellh.ghostty',
  WezTerm: 'com.github.wez.wezterm',
  Hyper: 'co.zeit.hyper',
  Tabby: 'org.tabby',
  kitty: 'net.kovidgoyal.kitty',
  alacritty: 'org.alacritty',
};

// VS Code 当前打开的窗口（文件夹或 .code-workspace）
function vscodeWindows() {
  try {
    const st = JSON.parse(fs.readFileSync(VSCODE_STORAGE, 'utf8')).windowsState || {};
    const wins = [st.lastActiveWindow, ...(st.openedWindows || [])].filter(Boolean);
    return wins.map((w) => {
      const raw = w.folder || (w.workspace && w.workspace.configPath) || w.workspaceIdentifier && w.workspaceIdentifier.configURIPath;
      if (!raw) return null;
      let u;
      try { u = new URL(raw); } catch (e) { return null; }
      return {
        uri: raw,
        isWorkspace: !w.folder,
        authority: decodeURIComponent(u.host),
        path: decodeURIComponent(u.pathname).replace(/\/+$/, '') || '/',
      };
    }).filter(Boolean);
  } catch (e) {
    return [];
  }
}

function vscodeCommand(server, cwd) {
  if (!CODE_CLI) return null;
  const local = server === '本机';
  const authority = local ? '' : `ssh-remote+${server}`;
  const wins = vscodeWindows().filter((w) => w.authority === authority);
  const dir = (cwd || '').replace(/\/+$/, '');
  // 优先：包含 cwd 的最深的已打开文件夹；其次：该服务器上任意已打开窗口；最后：新开 cwd
  const hit = wins.filter((w) => !w.isWorkspace && dir && (dir === w.path || dir.startsWith(w.path === '/' ? '/' : w.path + '/')))
    .sort((a, b) => b.path.length - a.path.length)[0] || wins[0];
  if (hit) return [CODE_CLI, hit.isWorkspace ? '--file-uri' : '--folder-uri', hit.uri];
  if (!dir) return null;
  return [CODE_CLI, '--folder-uri', local ? 'file://' + encodeURI(dir) : `vscode-remote://${authority}${encodeURI(dir)}`];
}

function clickCommand(ev, server) {
  const src = ev.source || '';
  if (src === '测试') return null;
  if (ev.url && /^https:\/\//.test(ev.url)) return ['/usr/bin/open', ev.url];       // Manus：打开任务页面
  if (ev.app && /^[\w .-]+$/.test(ev.app)) return ['/usr/bin/open', '-a', ev.app];   // Trae / WorkBuddy 等桌面应用
  if (ev.agent === 'openclaw') return null; // OpenClaw 是后台 Gateway，通过聊天渠道交互，没有窗口可跳
  const term = ev.term || '';
  const local = server === '本机';
  if (src.includes('VS Code') || src.includes('IDE 扩展') || term === 'vscode') return vscodeCommand(server, ev.cwd);
  if (ev.agent === 'codex' && src.includes('Codex 应用')) {
    return ev.session ? ['/usr/bin/open', `codex://threads/${ev.session}`] : ['/usr/bin/open', '-b', 'com.openai.codex'];
  }
  if (ev.agent === 'antigravity' && src.includes('Antigravity 应用')) return ['/usr/bin/open', '-b', 'com.google.antigravity'];
  if (src.includes('桌面应用')) return ['/usr/bin/open', '-b', 'com.anthropic.claudefordesktop'];
  // 终端：本机 → 激活对应终端应用；远端 → 环境变量拿不到本地终端，退回到该服务器的 VS Code 窗口
  if (local) {
    const bundle = (ev.bundle && !ev.bundle.includes('vscode')) ? ev.bundle : TERM_BUNDLES[term];
    if (bundle) return ['/usr/bin/open', '-b', bundle];
  }
  return vscodeCommand(server, ev.cwd);
}

let trimming = false;
function trimHistory() {
  if (trimming) return;
  try {
    if (fs.statSync(HISTORY).size < 1024 * 1024) return;
    trimming = true;
    const lines = fs.readFileSync(HISTORY, 'utf8').trim().split('\n').slice(-500);
    fs.writeFileSync(HISTORY, lines.join('\n') + '\n');
  } catch (e) { /* ignore */ } finally { trimming = false; }
}

// ---------- 行解析：处理 tail 输出流 ----------
function lineSplitter(onLine) {
  let buf = '';
  return (chunk) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line.startsWith('{')) onLine(line);
    }
  };
}

// ---------- 本机：轮询 events.jsonl ----------
function watchLocal() {
  const name = '本机';
  fs.mkdirSync(BASE, { recursive: true });
  if (!fs.existsSync(LOCAL_EVENTS)) fs.writeFileSync(LOCAL_EVENTS, '');
  let offset = fs.statSync(LOCAL_EVENTS).size; // 启动时跳过历史
  setStatus(name, { state: 'connected', since: Date.now(), error: '' });
  const read = () => {
    let st;
    try { st = fs.statSync(LOCAL_EVENTS); } catch (e) { return; }
    if (st.size < offset) offset = 0; // 被截断
    if (st.size === offset) return;
    const fd = fs.openSync(LOCAL_EVENTS, 'r');
    const buf = Buffer.alloc(st.size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    fs.closeSync(fd);
    offset = st.size;
    const fresh = Date.now() / 1000 - 600;
    lineSplitter((l) => {
      try {
        const ev = JSON.parse(l);
        if (!ev.ts || ev.ts > fresh) notify(ev, name);
      } catch (e) { /* ignore */ }
    })(buf.toString('utf8').endsWith('\n') ? buf : Buffer.concat([buf, Buffer.from('\n')]));
  };
  fs.watchFile(LOCAL_EVENTS, { interval: 1000 }, read);
}

// ---------- 远端：ssh 长连接 tail -F ----------
// 堡垒机保护：正常情况下每台服务器只保持 1 条长连接，不轮询。
// 断线重连从 60 秒开始翻倍，最长 5 分钟；连接稳定 10 分钟以上才重置间隔，避免"连上就被踢"时高频重连。
// 只有认证失败、主机密钥变化、账号被锁这类重试也不会好的错误才停止重连，等待人工处理。
// 域名解析失败几乎总是本机代理/DNS 临时断开，代理恢复后应自动接回，所以按普通断线持续重试（上限更短）。
const RETRY_MIN = 60, RETRY_MAX = 5 * 60, STABLE_MS = 10 * 60 * 1000;
const DNS_RETRY_MAX = 2 * 60;
const FATAL_SSH = /Permission denied|Too many authentication failures|Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|account (?:is )?(?:locked|disabled|expired)|被锁定|已禁用/i;
const DNS_FAIL = /Could not resolve hostname/i;

// 远端每 25 秒回一行心跳；本机超过 90 秒收不到任何数据就认为连接已静默卡死
// （堡垒机/网络半开时 ssh 进程不会退出，tail 也不再输出），主动断开重连。
const HEARTBEAT_SEC = 25, STALL_MS = 90 * 1000;

function remoteCommand(n) {
  return 'mkdir -p ~/.agent-notify && touch ~/.agent-notify/events.jsonl && ' +
    `( tail -n ${n} -F ~/.agent-notify/events.jsonl & TP=$!; ` +
    `trap 'kill $TP 2>/dev/null' EXIT; ` +
    `while kill -0 $TP 2>/dev/null; do echo '{"_now": '$(date +%s)'}'; sleep ${HEARTBEAT_SEC}; done; wait $TP )`;
}

class RemoteWatcher {
  constructor(host) {
    this.host = host;
    this.lastTs = null; // 远端时钟下最后一条事件的时间
    this.backoff = RETRY_MIN;
    this.stopped = false;
    this.start();
  }

  start() {
    if (this.stopped) return;
    const n = this.lastTs === null ? 0 : 300; // 首次只看新事件；重连时补齐断线期间的
    // 先输出远端当前时间作为基准，再持续 tail；tail 活着期间每分钟发心跳
    const remote = remoteCommand(n);
    setStatus(this.host, { state: 'connecting', error: '' });
    const p = spawn('/usr/bin/ssh', [
      '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20',
      '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
      '-o', 'ClearAllForwardings=yes', // 不建 ~/.ssh/config 里的端口转发，避免与 VS Code 抢端口
      this.host, remote,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = p;
    const startedAt = Date.now();
    let stderr = '';
    let remoteNow = 0;
    let lastData = Date.now();
    let stallKill = false;
    const stallTimer = setInterval(() => {
      if (this.proc !== p) return;
      if (Date.now() - lastData > STALL_MS) {
        stallKill = true;
        log(`[${this.host}] ${Math.round((Date.now() - lastData) / 1000)} 秒没收到远端数据，重新连接`);
        p.kill();
      }
    }, 15000);
    const onLine = (l) => {
      let ev;
      try { ev = JSON.parse(l); } catch (e) { return; }
      if (ev._now) {
        remoteNow = ev._now;
        if (this.lastTs === null) this.lastTs = ev._now;
        const cur = status[this.host] || {};
        if (cur.state !== 'connected') setStatus(this.host, { state: 'connected', since: Date.now(), error: '' });
        else if (cur.error) setStatus(this.host, { error: '' });
        return;
      }
      if (!ev.ts || ev.ts <= this.lastTs) return; // 已通知过的旧事件
      this.lastTs = ev.ts;
      if (remoteNow && ev.ts < remoteNow - 3600) return; // 断线超过 1 小时的就不补了
      notify(ev, this.host);
    };
    p.stdout.on('data', (d) => { lastData = Date.now(); lineSplitter(onLine)(d); });
    p.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-500); });
    p.on('exit', (code) => {
      clearInterval(stallTimer);
      if (this.proc !== p) return;
      const msg = stallKill ? `连接静默超时（${Math.round(STALL_MS / 1000)} 秒无数据）`
        : stderr.replace(/Welcome to JumpServer SSH Server\s*/g, '').trim();
      log(`[${this.host}] ssh 退出 code=${code} ${msg}`);
      if (this.stopped) return;
      if (FATAL_SSH.test(msg)) {
        log(`[${this.host}] 认证/配置错误，已停止重连，修复后在 VS Code 运行"重启通知守护进程"`);
        setStatus(this.host, { state: 'disconnected', error: `已停止重连：${msg}` });
        return;
      }
      if (Date.now() - startedAt >= STABLE_MS) this.backoff = RETRY_MIN; // 稳定连接过才重置
      const cap = DNS_FAIL.test(msg) ? DNS_RETRY_MAX : RETRY_MAX; // 解析失败很快会恢复，别等太久
      const wait = Math.round(Math.min(this.backoff, cap) * (0.8 + Math.random() * 0.4)); // 加抖动，多台服务器不同时重连
      log(`[${this.host}] ${wait} 秒后重连`);
      setStatus(this.host, { state: 'disconnected', error: (msg || `ssh 退出 (${code})`) + `（${wait} 秒后重连）` });
      setTimeout(() => this.start(), wait * 1000);
      this.backoff = Math.min(this.backoff * 2, cap);
    });
  }

  stop() {
    this.stopped = true;
    if (this.proc) this.proc.kill();
    delete status[this.host];
    writeStatus();
  }
}

// ---------- Manus（云端 agent，本地没有 hook）：用 API Key 每 30 秒轮询任务状态 ----------
const MANUS_HEADER = path.join(BASE, 'manus-header'); // 内容为 "x-manus-api-key: <key>"，权限 0600
const MANUS_NAME = 'Manus 云端';
const MANUS_URL = 'https://api.manus.ai/v2/task.list?sort=last_activity&order=desc&limit=30';
const MANUS_KIND = { stopped: 'done', waiting: 'waiting', error: 'error' };
let manusTimer = null;
let manusStartedAt = 0;
const manusTasks = new Map(); // task id -> 上次看到的 status

// launchd 启动的进程拿不到 macOS 系统代理设置，这里主动读取
function systemProxy() {
  try {
    const out = require('child_process').execFileSync('/usr/sbin/scutil', ['--proxy'], { timeout: 3000 }).toString();
    const get = (k) => (out.match(new RegExp(`\\b${k} : (\\S+)`)) || [])[1];
    if (get('HTTPSEnable') === '1' && get('HTTPSProxy')) return `http://${get('HTTPSProxy')}:${get('HTTPSPort') || 443}`;
  } catch (e) { /* ignore */ }
  return '';
}

function manusPoll() {
  const args = ['-sS', '--max-time', '20', '-H', `@${MANUS_HEADER}`, MANUS_URL];
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || systemProxy();
  if (proxy) args.unshift('-x', proxy);
  execFile('/usr/bin/curl', args, { timeout: 30000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
    let res = null;
    try { res = JSON.parse(stdout); } catch (e) { /* 非 JSON */ }
    if (err || !res || res.ok === false || !Array.isArray(res.data)) {
      const msg = (res && res.error && (res.error.message || res.error.code)) || (err && err.message) || '响应无法解析';
      setStatus(MANUS_NAME, { state: 'disconnected', error: String(msg).slice(0, 200) });
      return;
    }
    if (!status[MANUS_NAME] || status[MANUS_NAME].state !== 'connected') {
      setStatus(MANUS_NAME, { state: 'connected', since: Date.now(), error: '' });
    }
    for (const t of res.data) {
      if (!t || !t.id || t.task_type === 'agent_subtask') continue; // 子任务不通知
      const prev = manusTasks.get(t.id);
      manusTasks.set(t.id, t.status);
      const kind = MANUS_KIND[t.status];
      if (!kind || prev === t.status) continue;
      // 已知任务状态变化，或启动后新出现且已结束的任务
      const fresh = prev === undefined && (t.updated_at || 0) * 1000 > manusStartedAt;
      if (prev === undefined && !fresh) continue;
      notify({
        id: `manus-${t.id}-${t.status}-${t.updated_at}`, agent: 'manus', kind, source: 'Manus 网页',
        task: t.title || '', result: '', session: t.id, url: t.task_url,
      }, MANUS_NAME);
    }
  });
}

function syncManus() {
  const want = !!config.manus && fs.existsSync(MANUS_HEADER);
  if (want && !manusTimer) {
    manusStartedAt = Date.now();
    manusTasks.clear();
    setStatus(MANUS_NAME, { state: 'connecting', error: '' });
    manusPoll();
    manusTimer = setInterval(manusPoll, 30000);
    log('Manus 轮询已开启');
  } else if (!want && manusTimer) {
    clearInterval(manusTimer);
    manusTimer = null;
    delete status[MANUS_NAME];
    writeStatus();
    log('Manus 轮询已关闭');
  }
}

function syncServers() {
  const want = new Set((config.servers || []).filter(Boolean));
  for (const [h, w] of watchers) if (!want.has(h)) { w.stop(); watchers.delete(h); }
  for (const h of want) if (!watchers.has(h)) watchers.set(h, new RemoteWatcher(h));
  log('监听服务器:', [...want].join(', ') || '(无)');
}

// 保证单实例：新进程启动时结束旧进程
function singleInstance() {
  const pidFile = path.join(BASE, 'daemon.pid');
  try {
    const old = parseInt(fs.readFileSync(pidFile, 'utf8'), 10);
    if (old && old !== process.pid) { try { process.kill(old, 'SIGTERM'); } catch (e) { /* 已退出 */ } }
  } catch (e) { /* 无 pid 文件 */ }
  fs.writeFileSync(pidFile, String(process.pid));
  setInterval(() => { // 被更新的实例取代时自行退出
    try { if (parseInt(fs.readFileSync(pidFile, 'utf8'), 10) !== process.pid) process.exit(0); } catch (e) { /* ignore */ }
  }, 3000);
}

function main() {
  fs.mkdirSync(BASE, { recursive: true });
  singleInstance();
  checkNotifier();
  setInterval(checkNotifier, 10 * 60 * 1000);
  setInterval(writeStatus, 60 * 1000); // 每分钟刷新一次状态文件的 updated，作为存活心跳
  loadConfig();
  watchLocal();
  syncServers();
  syncManus();
  fs.watchFile(CONFIG, { interval: 2000 }, () => { loadConfig(); syncServers(); syncManus(); });
  fs.watchFile(MANUS_HEADER, { interval: 5000 }, () => syncManus());
  // 测试通知：touch ~/.agent-notify/test 时弹一条
  const TEST = path.join(BASE, 'test');
  fs.watchFile(TEST, { interval: 1000 }, (cur) => {
    if (!cur.mtimeMs) return;
    notify({ id: 'test-' + cur.mtimeMs, agent: 'claude', kind: 'done', source: '测试',
      cwd: '/demo/agent-notify', task: '这是一条测试通知', result: '收到即表示通知正常' }, '本机');
  });
  const shutdown = () => { for (const w of watchers.values()) w.stop(); process.exit(0); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  log('agent-notify 守护进程已启动 pid=' + process.pid);
}

main();
