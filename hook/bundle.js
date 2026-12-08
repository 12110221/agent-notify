'use strict';
// 把 hook.py、各 agent 插件和 install.py 拼成一个可以经 `python3 -` 执行的自包含安装脚本。
// 扩展内部调用；也可以在命令行使用：
//   node hook/bundle.js install | ssh <host> python3 -
//   node hook/bundle.js uninstall | python3 -
const fs = require('fs');
const path = require('path');

const PLUGIN_FILES = ['opencode.js', 'openclaw/index.ts', 'openclaw/openclaw.plugin.json', 'openclaw/package.json'];

function b64(file) {
  return fs.readFileSync(file).toString('base64');
}

function installerScript(action, version, root = path.join(__dirname, '..')) {
  const hookDir = path.join(root, 'hook');
  const hook = fs.readFileSync(path.join(hookDir, 'hook.py'), 'utf8').replace('__VERSION__', version);
  const plugins = {};
  for (const f of PLUGIN_FILES) plugins[f] = b64(path.join(hookDir, 'plugins', f));
  return [
    `HOOK_B64 = ${JSON.stringify(Buffer.from(hook).toString('base64'))}`,
    `PLUGINS_B64 = ${JSON.stringify(plugins)}`,
    `ACTION = ${JSON.stringify(action)}`,
    fs.readFileSync(path.join(hookDir, 'install.py'), 'utf8'),
  ].join('\n');
}

module.exports = { installerScript };

if (require.main === module) {
  const action = process.argv[2] || 'install';
  const version = require(path.join(__dirname, '..', 'package.json')).version;
  process.stdout.write(installerScript(action, version));
}
