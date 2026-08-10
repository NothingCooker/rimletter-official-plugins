// plugin-claude.js — Claude Code 对接插件（RimLetter）
// 双模式：
//   · 被 RimLetter require 加载 → 插件模式：本地监听器 + 配置 + 自动装钩子
//   · 被 Claude Code 钩子 `node "<此文件>"` 运行 → 钩子模式：转发 stdin 事件到监听器
'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SEVERITIES = [
  { value: 'ThreatBig', label: '重大威胁' },
  { value: 'ThreatSmall', label: '威胁' },
  { value: 'NegativeEvent', label: '负面' },
  { value: 'NeutralEvent', label: '中性' },
  { value: 'PositiveEvent', label: '正面' }
];
const HOOK_EVENTS = ['PermissionRequest', 'StopFailure', 'Stop'];
const DEFAULT_PORT = 17342;

// ---------- 纯函数 ----------

function userDataDir() {
  // 与 config.json 同目录（%APPDATA%\rimletter）；不用 electron 以便钩子模式直接运行
  return process.env.APPDATA
    ? path.join(process.env.APPDATA, 'rimletter')
    : path.join(os.homedir(), '.rimletter');
}
function stateFilePath() { return path.join(userDataDir(), 'plugin-claude.json'); }
function claudeSettingsPath() { return path.join(os.homedir(), '.claude', 'settings.json'); }

// 插件是否在 config.json 的 plugins.disabled 中（禁用后监听器立即拒收并关闭、钩子静默失效）
function isPluginDisabledIn(config, pluginName) {
  return !!((config && config.plugins && config.plugins.disabled) || []).includes(pluginName);
}
function readIsPluginDisabled(pluginName) {
  try {
    return isPluginDisabledIn(JSON.parse(fs.readFileSync(path.join(userDataDir(), 'config.json'), 'utf-8')), pluginName);
  } catch { return false; }
}

function summarize(text, max = 120) {
  if (!text) return '';
  return String(text).replace(/\s+/g, ' ').trim().slice(0, max);
}

// 把钩子事件映射成信；cfg 为插件配置（已合并默认值）；命中返回 {severity,title,description,sound}，否则 null
function mapEvent(cfg, event) {
  if (!cfg.enabled) return null;
  const type = event.hook_event_name;
  let severity, title, description;
  if (type === 'PermissionRequest') {
    if (!cfg.notifyPermission) return null;
    severity = cfg.permissionSeverity;
    title = 'Claude 需要你的授权';
    description = event.tool_name ? '等待你授权执行工具：' + event.tool_name : 'Claude 正在等待你的授权';
  } else if (type === 'StopFailure') {
    if (!cfg.notifyError) return null;
    severity = cfg.errorSeverity;
    title = 'Claude 报错了';
    description = summarize(event.error_message || event.error_details || event.error, 120) || 'Claude 运行出错';
  } else if (type === 'Stop') {
    if (!cfg.notifyDone) return null;
    severity = cfg.doneSeverity;
    title = 'Claude 已完成回答';
    description = summarize(event.last_assistant_message, 120) || 'Claude 完成了一次回答';
  } else {
    return null;
  }
  return { severity, title, description, sound: 'auto' };
}

// 发信分派：Stop 防抖在此做（插件进程常驻内存）；返回是否真的发了信
function dispatch(cfg, api, lastDoneRef, event) {
  if (event.hook_event_name === 'Stop') {
    const now = Date.now();
    if (now - lastDoneRef.last < cfg.doneDebounceMs) return false;
    lastDoneRef.last = now;
  }
  const letter = mapEvent(cfg, event);
  if (!letter) return false;
  api.letter(letter);
  return true;
}

// 钩子命令：node "<脚本绝对路径（正斜杠）>"
function hookCommand(scriptPath) {
  return 'node "' + path.resolve(scriptPath).replace(/\\/g, '/') + '"';
}

// 把 3 个钩子事件合并进 settings 对象；按命令字符串去重，不删用户已有内容；返回是否改动
function ensureHooks(settings, scriptPath, events) {
  const cmd = hookCommand(scriptPath);
  if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) settings.hooks = {};
  const hooks = settings.hooks;
  let changed = false;
  for (const ev of events) {
    const group = { hooks: [{ type: 'command', command: cmd }] };
    if (ev === 'StopFailure') group.matcher = '*'; // matcher 在 matcher-group 外层（Claude Code schema）
    const list = Array.isArray(hooks[ev]) ? hooks[ev] : (hooks[ev] = []);
    const exists = list.some(g =>
      (g && g.hooks && g.hooks.some(h => h && h.command === cmd)) ||
      (g && g.command === cmd)
    );
    if (!exists) { list.push(group); changed = true; }
  }
  return changed;
}

// 写入 ~/.claude/settings.json（自动装钩子）；返回 { ok, reason }
function installHooks(scriptPath) {
  const file = claudeSettingsPath();
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf-8'); } catch { /* 文件不存在按空处理 */ }
  let settings = {};
  if (raw.trim()) {
    try { settings = JSON.parse(raw); }
    catch (e) {
      try { fs.copyFileSync(file, file + '.bak-' + Date.now()); } catch { /* 备份失败忽略 */ }
      return { ok: false, reason: 'settings.json 不是合法 JSON，已备份、跳过自动安装' };
    }
  }
  if (!settings || typeof settings !== 'object') settings = {};
  const changed = ensureHooks(settings, scriptPath, HOOK_EVENTS);
  if (!changed) return { ok: true, reason: '钩子已存在，无需改动' };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
  return { ok: true, reason: '已写入 ~/.claude/settings.json' };
}

// ---------- 监听器 ----------

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => {
      data += c;
      if (data.length > 1e6) { req.destroy(); reject(new Error('body too large')); return; }
    });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}

// 启动 127.0.0.1 监听器；端口被占则 +1 重试（上限 20 次）；resolve { server, port, lastDoneRef }
function startListener(initialPort, secret, cfgRef, api, logger, pluginName) {
  const lastDoneRef = { last: 0 };
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      if (req.headers['x-rimletter-claude-secret'] !== secret) { res.writeHead(401); res.end(); return; }
      if (readIsPluginDisabled(pluginName)) { res.writeHead(410, 'Gone'); res.end(); server.close(); return; }
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method !== 'POST' || url.pathname !== '/event') { res.writeHead(404); res.end(); return; }
      let event;
      try { event = await readBody(req); } catch { res.writeHead(400); res.end(); return; }
      dispatch(cfgRef.current, api, lastDoneRef, event);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
    let port = initialPort;
    const attempt = () => {
      const onErr = err => {
        server.removeListener('error', onErr);
        if (err.code === 'EADDRINUSE' && port < initialPort + 20) { port++; attempt(); }
        else reject(err);
      };
      server.on('error', onErr);
      server.once('listening', () => { server.removeListener('error', onErr); resolve({ server, port, lastDoneRef }); });
      server.listen(port, '127.0.0.1');
    };
    attempt();
  });
}

// ---------- 钩子模式 ----------

async function hookMain() {
  let input = '';
  try {
    for await (const chunk of process.stdin) input += chunk;
  } catch { process.exit(0); }
  let event = null;
  try { event = JSON.parse(input); } catch { process.exit(0); }
  if (readIsPluginDisabled(path.basename(__filename, '.js'))) process.exit(0); // 插件已禁用 → 静默失效
  let state = null;
  try { state = JSON.parse(fs.readFileSync(stateFilePath(), 'utf-8')); } catch { process.exit(0); } // RimLetter 未运行 → 静默
  try {
    await fetch('http://127.0.0.1:' + state.port + '/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RimLetter-Claude-Secret': String(state.secret) },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(2000)
    });
  } catch (e) {
    process.stderr.write('[plugin-claude] 转发失败: ' + (e.message || e) + '\n');
  }
  process.exit(0); // 永远退出 0，绝不阻塞 Claude
}

// ---------- 模式分发 ----------

if (require.main === module) {
  // 钩子模式：node 直接运行此文件
  hookMain();
} else {
  // 插件模式：RimLetter require 加载
  module.exports = async ({ api, logger }) => {
    api.registerConfig({
      title: 'Claude Code 对接',
      fields: [
        { key: 'enabled', label: '启用插件', type: 'bool', default: true },
        { key: 'autoInstallHooks', label: '自动安装 Claude 钩子', type: 'bool', default: true },
        { key: 'notifyPermission', label: '授权时发信', type: 'bool', default: true },
        { key: 'notifyError', label: '报错时发信', type: 'bool', default: true },
        { key: 'notifyDone', label: '回答完成发信', type: 'bool', default: true },
        { key: 'permissionSeverity', label: '授权信紧急度', type: 'select', options: SEVERITIES, default: 'ThreatSmall' },
        { key: 'errorSeverity', label: '报错信紧急度', type: 'select', options: SEVERITIES, default: 'NegativeEvent' },
        { key: 'doneSeverity', label: '完成信紧急度', type: 'select', options: SEVERITIES, default: 'PositiveEvent' },
        { key: 'doneDebounceMs', label: '完成信最小间隔', type: 'slider', default: 8000, min: 0, max: 60000, step: 1000, unit: '毫秒' }
      ]
    });

    const cfgRef = { current: api.getConfig() };
    api.on('config', next => { cfgRef.current = next; });

    const reg = global.__rimletterClaude || (global.__rimletterClaude = { server: null });
    if (reg.server) { try { reg.server.close(); } catch { /* 忽略 */ } }

    const secret = crypto.randomBytes(16).toString('hex');
    const pluginName = path.basename(__filename, '.js');
    let port;
    try {
      const r = await startListener(DEFAULT_PORT, secret, cfgRef, api, logger, pluginName);
      reg.server = r.server; port = r.port;
    } catch (e) {
      logger.error('监听器启动失败: ' + (e.message || e));
      return;
    }

    const stateFile = stateFilePath();
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ port, secret }, null, 2));

    if (cfgRef.current.autoInstallHooks) {
      let r;
      try { r = installHooks(__filename); } catch (e) { r = { ok: false, reason: '自动装钩子失败: ' + (e.message || e) }; }
      if (r.ok) logger.info(r.reason); else logger.warn(r.reason);
    }
    logger.info('Claude 监听器已启动 port=' + port);
  };
}

// 供单测导出
module.exports._test = { mapEvent, dispatch, summarize, hookCommand, ensureHooks, installHooks, userDataDir, stateFilePath, isPluginDisabledIn };
