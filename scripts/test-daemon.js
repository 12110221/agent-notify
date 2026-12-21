'use strict';
// 守护进程离线测试：替换 child_process，不弹真实通知、不连服务器。
//   node scripts/test-daemon.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'an-test-'));
process.env.HOME = HOME;
const BIN = path.join(HOME, '.agent-notify', 'AgentNotify.app', 'Contents', 'MacOS');
fs.mkdirSync(BIN, { recursive: true });
fs.writeFileSync(path.join(BIN, 'AgentNotify'), ''); // 占位：让守护进程走可点击通知路径

const posted = [];
let curlResponse = '{}';
const fakeCp = {
  spawn: () => { throw new Error('spawn 不应被调用'); },
  execFile: (bin, args, opts, cb) => {
    cb = typeof opts === 'function' ? opts : cb;
    if (bin.endsWith('/curl')) return cb(null, curlResponse, '');
    if (bin.endsWith('osascript')) { posted.push({ via: 'osascript', title: args[args.length - 4] }); return cb && cb(null, '', ''); }
    if (args[0] === 'status') return cb(null, 'authorized\n', '');
    if (args[0] === 'post') { posted.push(Object.assign({ via: 'app' }, JSON.parse(args[1]))); return cb(null, '', ''); }
    return cb && cb(null, '', '');
  },
  execFileSync: () => Buffer.from(''),
};

const src = fs.readFileSync(path.join(__dirname, '..', 'daemon', 'daemon.js'), 'utf8')
  .replace(/\nmain\(\);\s*$/, '\nmodule.exports = { notify, clickCommand, manusPoll, soundFor, config, manusTasks, FATAL_SSH, DNS_FAIL, RETRY_MAX, DNS_RETRY_MAX, remoteCommand, HEARTBEAT_SEC, STALL_MS, setStarted: (t) => { manusStartedAt = t; } };');
const m = new Module(path.join(__dirname, 'd.js'));
m.paths = module.paths;
const origRequire = m.require.bind(m);
m.require = (id) => (id === 'child_process' ? fakeCp : origRequire(id));
m._compile(src, 'daemon.js');
const d = m.exports;

let n = 0;
const ev = (o) => Object.assign({ id: 'e' + ++n, kind: 'done', cwd: '/proj/x', task: 't', result: 'r' }, o);

// 1. 自带音效按事件类型区分
assert.strictEqual(d.soundFor('done'), 'AgentNotify-Done');
assert.strictEqual(d.soundFor('waiting'), 'AgentNotify-Waiting');
assert.strictEqual(d.soundFor('error'), 'AgentNotify-Error');

// 1b. 重连分类：代理临时断导致 DNS 解析失败必须持续重连；认证/密钥错误才停止
const dnsMsg = 'ssh: Could not resolve hostname d1000.example.net: nodename nor servname provided, or not known';
assert.ok(d.DNS_FAIL.test(dnsMsg));
assert.ok(!d.FATAL_SSH.test(dnsMsg), 'DNS 解析失败不应停止重连');
assert.ok(d.FATAL_SSH.test('Permission denied (publickey).'));
assert.ok(d.FATAL_SSH.test('Host key verification failed.'));
assert.ok(!d.FATAL_SSH.test('Connection to host closed by remote host.'));
assert.ok(d.DNS_RETRY_MAX <= 120 && d.RETRY_MAX <= 300, '重连上限应较短');

// 1c. 远端连接：定期发心跳；本机看门狗在静默卡死时断开重连
assert.ok(d.remoteCommand(0).includes('tail -n 0 -F ~/.agent-notify/events.jsonl'));
assert.ok(d.remoteCommand(300).includes('tail -n 300 -F ~/.agent-notify/events.jsonl'));
assert.ok(d.remoteCommand(0).includes(`_now`) && d.remoteCommand(0).includes(`sleep ${d.HEARTBEAT_SEC}`));
assert.ok(d.HEARTBEAT_SEC * 2 < d.STALL_MS / 1000, '心跳间隔应明显小于卡死判定时间');

// 2. 同一会话、同一类型 15 秒内只通知一次（Trae 双路径上报）
d.notify(ev({ agent: 'trae', session: 's1', source: 'Trae 应用', app: 'Trae' }), '本机');
d.notify(ev({ agent: 'trae', session: 's1', source: 'Trae 应用', app: 'Trae' }), '本机');
d.notify(ev({ agent: 'trae', session: 's1', kind: 'waiting', source: 'Trae 应用', app: 'Trae' }), '本机');
assert.strictEqual(posted.length, 2, '去重失败');
assert.deepStrictEqual(posted[0].cmd, ['/usr/bin/open', '-a', 'Trae']);
assert.strictEqual(posted[0].sound, 'AgentNotify-Done');
assert.strictEqual(posted[1].sound, 'AgentNotify-Waiting');

// 3. 点击动作
const cc = d.clickCommand;
assert.deepStrictEqual(cc({ agent: 'trae', source: 'Trae 应用', app: 'Trae', term: 'vscode' }, 'srv'), ['/usr/bin/open', '-a', 'Trae']);
assert.deepStrictEqual(cc({ agent: 'workbuddy', source: 'WorkBuddy 应用', app: 'WorkBuddy' }, '本机'), ['/usr/bin/open', '-a', 'WorkBuddy']);
assert.deepStrictEqual(cc({ agent: 'manus', url: 'https://manus.im/app/abc' }, 'Manus 云端'), ['/usr/bin/open', 'https://manus.im/app/abc']);
assert.notDeepStrictEqual(cc({ agent: 'manus', url: 'file:///etc/passwd' }, 'Manus 云端'), ['/usr/bin/open', 'file:///etc/passwd']);
assert.notDeepStrictEqual(cc({ agent: 'x', app: 'Evil"; rm -rf ~' }, '本机'), ['/usr/bin/open', '-a', 'Evil"; rm -rf ~']);
assert.strictEqual(cc({ agent: 'openclaw', source: 'OpenClaw' }, '本机'), null);
assert.deepStrictEqual(cc({ agent: 'gemini', source: '终端 iTerm', term: 'iTerm.app' }, '本机'), ['/usr/bin/open', '-b', 'com.googlecode.iterm2']);

// 4. Manus：首轮只记录状态；之后 running → stopped / waiting / error 才通知；子任务忽略
const now = Math.floor(Date.now() / 1000);
d.setStarted(Date.now());
const task = (id, status, extra) => Object.assign({ id, status, title: '任务' + id, task_url: 'https://manus.im/app/' + id, updated_at: now - 100, task_type: 'standard' }, extra);
const before = posted.length;
curlResponse = JSON.stringify({ ok: true, data: [task('a', 'running'), task('b', 'stopped'), task('c', 'running'), task('sub', 'running', { task_type: 'agent_subtask' })] });
d.manusPoll();
assert.strictEqual(posted.length, before, '首轮不应通知历史任务');
curlResponse = JSON.stringify({ ok: true, data: [
  task('a', 'stopped', { updated_at: now + 5 }), task('b', 'stopped'), task('c', 'waiting', { updated_at: now + 5 }),
  task('sub', 'stopped', { task_type: 'agent_subtask', updated_at: now + 5 }), task('new', 'error', { updated_at: now + 10 }),
] });
d.manusPoll();
const got = posted.slice(before).map((p) => p.title);
const bases = ['✅ Manus 云端 · Manus 完成', '⏳ Manus 云端 · Manus 等待确认', '❌ Manus 云端 · Manus 出错'];
assert.strictEqual(got.length, bases.length);
got.forEach((title, i) => {
  assert.ok(title.startsWith(bases[i] + ' · '), title);
  assert.match(title.slice(bases[i].length + 3), /^(?:\d{2}-\d{2} )?\d{2}:\d{2}$/);
});
assert.deepStrictEqual(posted[before].cmd, ['/usr/bin/open', 'https://manus.im/app/a']);
d.manusPoll(); // 状态没变：不重复通知
assert.strictEqual(posted.length, before + 3);

// 5. Manus 报错时不通知、不崩溃
curlResponse = '{"ok":false,"error":{"code":"unauthenticated","message":"invalid api key"}}';
d.manusPoll();
assert.strictEqual(posted.length, before + 3);

fs.rmSync(HOME, { recursive: true, force: true });
console.log('daemon tests passed (%d notifications checked)', posted.length);
process.exit(0);
