// plugin-workbuddy-notify.js — WorkBuddy 通知侦测插件（RimLetter）
// 轮询 WorkBuddy 桌面版日志 %USERPROFILE%\.workbuddy\logs\main.log 里的 [TaskNotify] 行，
// 把 任务完成 / 等待处理 / 任务失败 / 定时任务产物 四类事件映射成 RimWorld 风格的信。
// 只读日志 + 只读查询 workbuddy.db 的会话标题，不修改 WorkBuddy 任何文件；关掉 WorkBuddy
// 系统弹窗后日志仍会写，侦测不受影响。
'use strict';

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

// 默认路径：%USERPROFILE%\.workbuddy\...
function defaultPaths() {
  const home = os.homedir();
  return {
    log: path.join(home, '.workbuddy', 'logs', 'main.log'),
    db: path.join(home, '.workbuddy', 'workbuddy.db')
  };
}

function shortId(id) {
  const s = String(id || '').trim();
  return s ? s.slice(0, 8) : 'unknown';
}

// ---------- 解析（纯函数） ----------

// 解析 main.log 的一行 JSONL；不是 TaskNotify 事件行返回 null
// 已知行（WorkBuddy 5.13.x）：
//   [TaskNotify] completed: session=<id> wasFocused=<bool> sent=<bool> hasProbe=...
//   [TaskNotify] pending: session=<id> kind=<question|permission|user_input> sent=<bool>
//   [TaskNotify] failed: session=<id> sent=<bool>
//   [TaskNotify] scheduled artifact: session=<id> artifact=<id> sent=<bool>
// sent / wasFocused 不参与过滤：用户选择「每次都发」。
function parseTaskNotifyLine(line) {
  const text = String(line || '').trim();
  if (!text || text.charCodeAt(0) !== 123) return null; // 只处理 JSON 对象行
  let rec;
  try { rec = JSON.parse(text); } catch { return null; }
  const msg = rec && Array.isArray(rec.message) ? rec.message : null;
  const first = msg && typeof msg[0] === 'string' ? msg[0] : '';
  if (!first.startsWith('[TaskNotify] ')) return null;
  const ts = typeof rec.timestamp === 'string' ? rec.timestamp : '';
  let m;
  if ((m = /^\[TaskNotify\] completed: session=([0-9a-fA-F-]{8,})\b/.exec(first))) {
    return { type: 'completed', sessionId: m[1], timestamp: ts };
  }
  if ((m = /^\[TaskNotify\] pending: session=([0-9a-fA-F-]{8,})\b.*?\bkind=([A-Za-z_]+)/.exec(first))) {
    return { type: 'pending', sessionId: m[1], pendingKind: m[2], timestamp: ts };
  }
  if ((m = /^\[TaskNotify\] failed: session=([0-9a-fA-F-]{8,})\b/.exec(first))) {
    return { type: 'failed', sessionId: m[1], timestamp: ts };
  }
  if ((m = /^\[TaskNotify\] scheduled artifact: session=([0-9a-fA-F-]{8,})\b.*?\bartifact=([^\s]+)/.exec(first))) {
    return { type: 'artifact', sessionId: m[1], artifactId: m[2], timestamp: ts };
  }
  return null;
}

const PENDING_TEXT = {
  question: '等待你的回答',
  permission: '等待你的授权',
  user_input: '等待你的输入'
};

// 事件 + 会话标题 → RimLetter 信；被开关关掉返回 null
// usageText：任务完成信里追加的一行 Token 用量（可选）
function mapLetter(cfg, ev, title, usageText) {
  if (!cfg || !cfg.enabled || !ev) return null;
  const label = (title && String(title).trim()) || ('会话 ' + shortId(ev.sessionId));
  if (ev.type === 'completed') {
    if (!cfg.notifyCompleted) return null;
    return {
      severity: cfg.completedSeverity || 'PositiveEvent',
      title: '任务完成',
      description: `「${label}」任务已完成` + (usageText ? `｜${usageText}` : ''),
      sound: 'auto'
    };
  }
  if (ev.type === 'pending') {
    if (!cfg.notifyPending) return null;
    const what = PENDING_TEXT[ev.pendingKind] || '等待你处理';
    return {
      severity: cfg.pendingSeverity || 'ThreatSmall',
      title: '需要你处理',
      description: `「${label}」${what}`,
      sound: 'auto'
    };
  }
  if (ev.type === 'failed') {
    if (!cfg.notifyFailed) return null;
    return {
      severity: cfg.failedSeverity || 'NegativeEvent',
      title: '任务失败',
      description: `「${label}」任务失败`,
      sound: 'auto'
    };
  }
  if (ev.type === 'artifact') {
    if (!cfg.notifyArtifact) return null;
    const art = ev.artifactId ? `（产物 ${shortId(ev.artifactId)}）` : '';
    return {
      severity: cfg.artifactSeverity || 'NeutralEvent',
      title: '定时任务产物',
      description: `「${label}」定时任务已生成产物${art}`,
      sound: 'auto'
    };
  }
  return null;
}

// 测试信：随机挑一类通知，标题为「测试-<具体通知标题>」，不受各事件开关影响
function buildTestLetter(cfg, rand = Math.random) {
  const types = ['completed', 'pending', 'failed', 'artifact'];
  const pick = Math.min(types.length - 1, Math.max(0, Math.floor(rand() * types.length)));
  const type = types[pick];
  if (type === 'completed') {
    const demo = (cfg && cfg.showUsage !== false) ? '｜上传 1.2M｜输出 8.5K｜缓存率 96.2%' : '';
    return {
      severity: (cfg && cfg.completedSeverity) || 'PositiveEvent',
      title: '测试-任务完成',
      description: '「示例会话」任务已完成' + demo,
      sound: 'auto'
    };
  }
  if (type === 'pending') {
    const kinds = ['question', 'permission', 'user_input'];
    const kind = kinds[Math.min(kinds.length - 1, Math.max(0, Math.floor(rand() * kinds.length)))];
    return {
      severity: (cfg && cfg.pendingSeverity) || 'ThreatSmall',
      title: '测试-需要你处理',
      description: `「示例会话」${PENDING_TEXT[kind] || '等待你处理'}`,
      sound: 'auto'
    };
  }
  if (type === 'failed') {
    return {
      severity: (cfg && cfg.failedSeverity) || 'NegativeEvent',
      title: '测试-任务失败',
      description: '「示例会话」任务失败',
      sound: 'auto'
    };
  }
  return {
    severity: (cfg && cfg.artifactSeverity) || 'NeutralEvent',
    title: '测试-定时任务产物',
    description: '「示例会话」定时任务已生成产物（产物 demo0001）',
    sound: 'auto'
  };
}

// ---------- 会话标题（只读 workbuddy.db） ----------

let sqliteMod;
let sqliteTried = false;
function getSqlite() {
  if (!sqliteTried) {
    sqliteTried = true;
    try { sqliteMod = require('node:sqlite'); } catch { sqliteMod = null; }
  }
  return sqliteMod;
}

// 查不到/数据库忙/无 node:sqlite 时返回 ''（调用方回退到短会话 ID），不影响发信
function lookupSessionTitle(dbPath, sessionId) {
  const sqlite = getSqlite();
  if (!sqlite || !sqlite.DatabaseSync || !sessionId) return '';
  let db;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare('SELECT title, custom_title FROM sessions WHERE id = ?').get(String(sessionId));
    if (!row) return '';
    return String(row.custom_title || row.title || '').trim();
  } catch {
    return '';
  } finally {
    try { if (db) db.close(); } catch { /* 忽略 */ }
  }
}

// ---------- 会话 Token 用量（只读 projects/*.jsonl） ----------
// 每次模型调用写在 type=function_call 行的 providerData.rawUsage：
//   prompt_tokens（输入/上传总量，含缓存命中）、completion_tokens（输出）、
//   prompt_cache_hit_tokens（缓存命中，无则看 prompt_tokens_details.cached_tokens）。
// 一轮任务 = 最后一条 role=user 的 message 之后的全部 function_call。

function usageHitTokens(u) {
  if (!u || typeof u !== 'object') return 0;
  const n = Number(u.prompt_cache_hit_tokens);
  if (Number.isFinite(n) && n > 0) return n;
  const n2 = Number(u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens);
  if (Number.isFinite(n2) && n2 > 0) return n2;
  const n3 = Number(u.cache_read_input_tokens);
  return Number.isFinite(n3) && n3 > 0 ? n3 : 0;
}

// 从多行 jsonl 文本算“最后一轮”的用量（纯函数，便于测试）
// 边界按行序定位：最后一条 type=message, role=user 之后的行；不依赖 timestamp 单调/类型
function computeTurnUsageFromLines(lines) {
  if (!Array.isArray(lines) || !lines.length) return null;
  const parsed = [];
  let boundary = -1;
  for (const l of lines) {
    if (!l || l.charCodeAt(0) !== 123) continue; // 只解析 JSON 对象行
    let o;
    try { o = JSON.parse(l); } catch { continue; }
    if (o && o.type === 'message' && o.role === 'user') boundary = parsed.length;
    parsed.push(o);
  }
  if (boundary < 0) return null;
  const seen = new Set();
  let prompt = 0, completion = 0, hit = 0, calls = 0;
  for (let i = boundary + 1; i < parsed.length; i++) {
    const o = parsed[i];
    if (!o || o.type !== 'function_call') continue;
    const u = o.providerData && o.providerData.rawUsage;
    if (!u) continue;
    if (o.id) {
      if (seen.has(o.id)) continue;
      seen.add(o.id);
    }
    prompt += Number(u.prompt_tokens) || 0;
    completion += Number(u.completion_tokens) || 0;
    hit += usageHitTokens(u);
    calls++;
  }
  if (!calls) return null;
  return { prompt, completion, cached: hit, calls, hitRate: prompt > 0 ? hit / prompt : 0 };
}

// 自定义路径展开：支持 ~ 与 %VAR% 环境变量（Windows 风格），展开不了的原样保留
function expandPath(input) {
  let s = String(input || '').trim();
  if (!s) return '';
  if (s === '~') s = os.homedir();
  else if (s.startsWith('~/') || s.startsWith('~\\')) s = path.join(os.homedir(), s.slice(2));
  s = s.replace(/%([^%\\/]+)%/g, (m, name) => {
    const v = process.env[name];
    return typeof v === 'string' && v !== '' ? v : m;
  });
  return s;
}

function formatTokenCount(n) {
  n = Number(n) || 0;
  if (n < 1000) return String(n);
  if (n < 1000000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
  if (n < 1000000000) return (n / 1000000).toFixed(2).replace(/\.?0+$/, '') + 'M';
  return (n / 1000000000).toFixed(2).replace(/\.?0+$/, '') + 'B';
}

function formatUsageText(u) {
  if (!u) return '';
  const pct = (Math.max(0, Math.min(1, Number(u.hitRate) || 0)) * 100).toFixed(1);
  return `上传 ${formatTokenCount(u.prompt)}｜输出 ${formatTokenCount(u.completion)}｜缓存率 ${pct}%`;
}

// 按 sessionId 在 projects/<项目目录>/<sessionId>.jsonl 里找会话文件（不依赖 cwd 编码规则）
function findSessionJsonl(projectsDir, sessionId) {
  if (!projectsDir || !sessionId) return '';
  let dirs;
  try { dirs = fs.readdirSync(projectsDir, { withFileTypes: true }); } catch { return ''; }
  let best = '', bestMtime = -1;
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const p = path.join(projectsDir, d.name, String(sessionId) + '.jsonl');
    try {
      const st = fs.statSync(p);
      if (st.isFile() && st.mtimeMs > bestMtime) { best = p; bestMtime = st.mtimeMs; }
    } catch { /* 该目录没有此会话 */ }
  }
  return best;
}

// 从文件尾部读完整行（丢掉被截断的首行）
function readTailLines(jsonlPath, maxBytes) {
  const st = fs.statSync(jsonlPath);
  const start = Math.max(0, st.size - maxBytes);
  const len = st.size - start;
  if (len <= 0) return [];
  const buf = Buffer.allocUnsafe(len);
  const fd = fs.openSync(jsonlPath, 'r');
  let read = 0;
  try { read = fs.readSync(fd, buf, 0, len, start); } finally { try { fs.closeSync(fd); } catch { /* 忽略 */ } }
  let text = buf.subarray(0, read).toString('utf8');
  if (start > 0) {
    const nl = text.indexOf('\n');
    text = nl >= 0 ? text.slice(nl + 1) : '';
  }
  return text.split('\n').map(l => (l.endsWith('\r') ? l.slice(0, -1) : l)).filter(l => l.length > 0);
}

// 读会话 jsonl 算本轮用量；尾部找不到 user 边界（超长一轮）时扩大窗口再试
function computeSessionUsage(projectsDir, sessionId) {
  const jp = findSessionJsonl(projectsDir, sessionId);
  if (!jp) return null;
  let size = 0;
  try { size = fs.statSync(jp).size; } catch { return null; }
  let window = 8 * 1024 * 1024;
  for (let i = 0; i < 4; i++) {
    const lines = readTailLines(jp, window);
    const usage = computeTurnUsageFromLines(lines);
    if (usage) return usage;
    if (window >= size) break;
    window *= 4;
  }
  return null;
}

// ---------- 日志尾部读取 ----------

// 从 offset 起读新增的完整行（以 \n 结尾；文件变大才读，最多 maxChunk 字节）。
// 文件变短（轮转/截断）→ 从 0 重读并标记 reset；文件不存在 → missing=true 且 offset 不变。
function tailFile(filePath, offset, maxChunk = 1024 * 1024) {
  let st;
  try { st = fs.statSync(filePath); }
  catch { return { lines: [], nextOffset: Number.isFinite(offset) ? offset : 0, missing: true, reset: false }; }
  let start = Number.isFinite(offset) && offset >= 0 ? offset : st.size;
  let reset = false;
  if (st.size < start) { start = 0; reset = true; }
  if (st.size <= start) return { lines: [], nextOffset: start, missing: false, reset };
  const len = Math.min(st.size - start, maxChunk);
  const buf = Buffer.allocUnsafe(len);
  let fd;
  let read = 0;
  try {
    fd = fs.openSync(filePath, 'r');
    read = fs.readSync(fd, buf, 0, len, start);
  } catch {
    return { lines: [], nextOffset: start, missing: true, reset };
  } finally {
    try { if (fd !== undefined) fs.closeSync(fd); } catch { /* 忽略 */ }
  }
  const chunk = buf.subarray(0, read);
  const lastNl = chunk.lastIndexOf(0x0a);
  if (lastNl < 0) {
    // 还没有完整行；若已读满一块仍无换行，跳过避免卡死
    if (read >= maxChunk) return { lines: [], nextOffset: start + read, missing: false, reset };
    return { lines: [], nextOffset: start, missing: false, reset };
  }
  const consumed = lastNl + 1;
  const text = chunk.subarray(0, consumed).toString('utf8');
  const lines = text.split('\n')
    .map(l => (l.endsWith('\r') ? l.slice(0, -1) : l))
    .filter(l => l.trim().length > 0);
  return { lines, nextOffset: start + consumed, missing: false, reset };
}

// ---------- 插件入口 ----------

module.exports = async ({ api, logger }) => {
  const log = api.logger || logger;
  const fields = [
    { key: 'enabled', label: '启用插件', type: 'bool', default: true },
    { key: 'logPath', label: '日志路径（留空用默认）', type: 'text', default: '', placeholder: '%USERPROFILE%\\.workbuddy\\logs\\main.log' },
    { key: 'dbPath', label: '会话数据库路径（留空用默认）', type: 'text', default: '', placeholder: '%USERPROFILE%\\.workbuddy\\workbuddy.db' },
    { key: 'notifyCompleted', label: '任务完成来信', type: 'bool', default: true },
    { key: 'completedSeverity', label: '完成信紧急度', type: 'select', options: SEVERITIES, default: 'PositiveEvent' },
    { key: 'showUsage', label: '完成信显示本轮 Token 用量', type: 'bool', default: true },
    { key: 'notifyPending', label: '等待处理来信（提问/授权/输入）', type: 'bool', default: true },
    { key: 'pendingSeverity', label: '待处理信紧急度', type: 'select', options: SEVERITIES, default: 'ThreatSmall' },
    { key: 'notifyFailed', label: '任务失败来信', type: 'bool', default: true },
    { key: 'failedSeverity', label: '失败信紧急度', type: 'select', options: SEVERITIES, default: 'NegativeEvent' },
    { key: 'notifyArtifact', label: '定时任务产物来信', type: 'bool', default: true },
    { key: 'artifactSeverity', label: '产物信紧急度', type: 'select', options: SEVERITIES, default: 'NeutralEvent' },
    { key: 'pollIntervalMs', label: '日志轮询间隔', type: 'slider', default: 1000, min: 500, max: 5000, step: 500, unit: '毫秒' }
  ];
  if (api.registerAction) fields.push({ key: 'test', label: '测试', type: 'button', buttonText: '发送测试信' });
  api.registerConfig({ title: 'WorkBuddy 通知侦测', fields });

  if (api.registerAction) {
    api.registerAction('test', async () => {
      const cfg = api.getConfig();
      const letter = buildTestLetter(cfg);
      api.letter(letter);
      return '已发送测试信：' + letter.title;
    });
  }

  const cfgRef = { current: api.getConfig() };
  const paths = defaultPaths();
  const reg = global.__rimletterWorkbuddyNotify || (global.__rimletterWorkbuddyNotify = { timer: null, tail: null });

  function logPathOf(cfg) {
    const custom = expandPath(cfg && cfg.logPath);
    return custom || paths.log;
  }
  function dbPathOf(cfg) {
    const custom = expandPath(cfg && cfg.dbPath);
    return custom || paths.db;
  }

  function projectsDirOf(cfg) {
    return path.join(path.dirname(dbPathOf(cfg)), 'projects');
  }

  function processLine(cfg, line) {
    const ev = parseTaskNotifyLine(line);
    if (!ev) return;
    const title = lookupSessionTitle(dbPathOf(cfg), ev.sessionId);
    let usageText = '';
    if (ev.type === 'completed' && cfg.showUsage !== false) {
      try {
        const usage = computeSessionUsage(projectsDirOf(cfg), ev.sessionId);
        if (usage) usageText = formatUsageText(usage);
      } catch (e) {
        log.warn('读取会话 Token 用量失败: ' + (e.message || e));
      }
    }
    const letter = mapLetter(cfg, ev, title, usageText);
    if (!letter) return;
    api.letter(letter);
    log.info(`WorkBuddy 发信 type=${ev.type} session=${ev.sessionId}` +
      (ev.pendingKind ? ` kind=${ev.pendingKind}` : '') +
      (ev.artifactId ? ` artifact=${ev.artifactId}` : '') +
      (usageText ? ` usage=${usageText}` : ''));
  }

  function poll() {
    const cfg = cfgRef.current;
    if (!cfg || !cfg.enabled) return;
    const lp = logPathOf(cfg);
    if (!reg.tail || reg.tail.path !== lp) {
      // 首次 / 换路径：从当前文件末尾开始，只处理之后新写入的行
      let size = 0;
      try { size = fs.statSync(lp).size; } catch { size = 0; }
      reg.tail = { path: lp, offset: size };
    }
    const res = tailFile(lp, reg.tail.offset);
    if (res.missing) return;
    reg.tail.offset = res.nextOffset;
    if (!res.lines.length) return;
    for (const line of res.lines) {
      try { processLine(cfg, line); }
      catch (e) { log.warn('WorkBuddy 处理日志行失败: ' + (e.message || e)); }
    }
  }

  function stop() {
    if (reg.timer) { try { clearInterval(reg.timer); } catch { /* 忽略 */ } reg.timer = null; }
    reg.tail = null;
  }

  function restart() {
    stop();
    const cfg = cfgRef.current;
    if (!cfg || !cfg.enabled) { log.info('WorkBuddy 通知侦测已禁用'); return; }
    const ms = Math.max(250, Number(cfg.pollIntervalMs) || 1000);
    poll(); // 建尾偏移（顺手校准文件存在性 / 轮转）
    reg.timer = api.setInterval(poll, ms);
    log.info('WorkBuddy 通知侦测已启动 log=' + logPathOf(cfg) + ' interval=' + ms + 'ms');
  }

  api.on('config', next => { cfgRef.current = next; restart(); });
  restart();
};

// 供单测导出
module.exports._test = {
  parseTaskNotifyLine, mapLetter, buildTestLetter, lookupSessionTitle, tailFile, defaultPaths, shortId,
  computeTurnUsageFromLines, computeSessionUsage, findSessionJsonl, formatTokenCount, formatUsageText, expandPath
};
