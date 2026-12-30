'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const plugin = require('../plugin-workbuddy-notify.js');
const {
  parseTaskNotifyLine, mapLetter, buildTestLetter, lookupSessionTitle, tailFile, defaultPaths, shortId,
  computeTurnUsageFromLines, computeSessionUsage, findSessionJsonl, formatTokenCount, formatUsageText, expandPath
} = plugin._test;

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'wbn-'));
}

function logLine(text) {
  return JSON.stringify({ timestamp: '2026-12-28T12:00:00.000Z', message: [text] });
}

test('parseTaskNotifyLine: completed / pending / failed / artifact', () => {
  const sid = '11111111-2222-3333-4444-555555555555';
  assert.deepEqual(
    parseTaskNotifyLine(logLine(`[TaskNotify] completed: session=${sid} wasFocused=true sent=true`)),
    { type: 'completed', sessionId: sid, timestamp: '2026-12-28T12:00:00.000Z' }
  );
  const pending = parseTaskNotifyLine(logLine(`[TaskNotify] pending: session=${sid} kind=permission sent=false`));
  assert.equal(pending.type, 'pending');
  assert.equal(pending.pendingKind, 'permission');
  assert.equal(parseTaskNotifyLine(logLine(`[TaskNotify] failed: session=${sid} sent=true`)).type, 'failed');
  const art = parseTaskNotifyLine(logLine(`[TaskNotify] scheduled artifact: session=${sid} artifact=abc-123 sent=true`));
  assert.equal(art.type, 'artifact');
  assert.equal(art.artifactId, 'abc-123');
});

test('parseTaskNotifyLine: 忽略无关行与非法输入', () => {
  assert.equal(parseTaskNotifyLine(''), null);
  assert.equal(parseTaskNotifyLine('not json'), null);
  assert.equal(parseTaskNotifyLine('{"message":["[TaskNotify] onEvent foo"]}'), null);
  assert.equal(parseTaskNotifyLine('{"message":["other"]}'), null);
  assert.equal(parseTaskNotifyLine('{"message":[]}'), null);
  assert.equal(parseTaskNotifyLine('[]'), null);
  assert.equal(parseTaskNotifyLine(logLine('[TaskNotify] completed: session=short')), null);
  assert.equal(parseTaskNotifyLine(logLine('[TaskNotify] pending: session=11111111-2222-3333-4444-555555555555')), null);
});

const CFG = {
  enabled: true,
  notifyCompleted: true,
  notifyPending: true,
  notifyFailed: true,
  notifyArtifact: true,
  completedSeverity: 'PositiveEvent',
  pendingSeverity: 'ThreatSmall',
  failedSeverity: 'NegativeEvent',
  artifactSeverity: 'NeutralEvent'
};

test('mapLetter: 完成信（带标题 / 缺标题 / 带用量）', () => {
  const ev = { type: 'completed', sessionId: 'abcdef01-0000-0000-0000-000000000000' };
  let l = mapLetter(CFG, ev, '修复挂刀脚本');
  assert.equal(l.title, '任务完成');
  assert.equal(l.severity, 'PositiveEvent');
  assert.equal(l.description, '「修复挂刀脚本」任务已完成');
  assert.equal(l.sound, 'auto');

  l = mapLetter(CFG, ev, '');
  assert.match(l.description, /^「会话 abcdef01」任务已完成/);

  l = mapLetter(CFG, ev, '修复挂刀脚本', '上传 1.84M｜输出 16.5K｜缓存率 92.4%');
  assert.equal(l.description, '「修复挂刀脚本」任务已完成｜上传 1.84M｜输出 16.5K｜缓存率 92.4%');
});

test('mapLetter: 等待处理三种 kind 与未知 kind', () => {
  const base = { type: 'pending', sessionId: 'abcdef01-0000-0000-0000-000000000000' };
  assert.equal(mapLetter(CFG, { ...base, pendingKind: 'question' }, '会话A').description, '「会话A」等待你的回答');
  assert.equal(mapLetter(CFG, { ...base, pendingKind: 'permission' }, null).description, '「会话 abcdef01」等待你的授权');
  assert.equal(mapLetter(CFG, { ...base, pendingKind: 'user_input' }, '会话A').description, '「会话A」等待你的输入');
  assert.equal(mapLetter(CFG, { ...base, pendingKind: 'weird' }, '会话A').description, '「会话A」等待你处理');
  assert.equal(mapLetter(CFG, { ...base, pendingKind: 'question' }, '会话A').severity, 'ThreatSmall');
  assert.equal(mapLetter(CFG, { ...base, pendingKind: 'question' }, '会话A').title, '需要你处理');
});

test('mapLetter: 失败信与定时产物信', () => {
  const sid = 'abcdef01-0000-0000-0000-000000000000';
  let l = mapLetter(CFG, { type: 'failed', sessionId: sid }, '会话A');
  assert.equal(l.title, '任务失败');
  assert.equal(l.description, '「会话A」任务失败');
  assert.equal(l.severity, 'NegativeEvent');

  l = mapLetter(CFG, { type: 'artifact', sessionId: sid, artifactId: '12345678-aaaa' }, '会话A');
  assert.equal(l.title, '定时任务产物');
  assert.equal(l.description, '「会话A」定时任务已生成产物（产物 12345678）');
  assert.equal(l.severity, 'NeutralEvent');

  l = mapLetter(CFG, { type: 'artifact', sessionId: sid }, '会话A');
  assert.equal(l.description, '「会话A」定时任务已生成产物');
});

test('mapLetter: 开关关闭与未知事件不发信', () => {
  const ev = { type: 'completed', sessionId: 'abcdef01-0000-0000-0000-000000000000' };
  assert.equal(mapLetter({ ...CFG, enabled: false }, ev, 'x'), null);
  assert.equal(mapLetter({ ...CFG, notifyCompleted: false }, ev, 'x'), null);
  assert.equal(mapLetter({ ...CFG, notifyPending: false }, { type: 'pending', sessionId: 'abcdef01-00' }, 'x'), null);
  assert.equal(mapLetter({ ...CFG, notifyFailed: false }, { type: 'failed', sessionId: 'abcdef01-00' }, 'x'), null);
  assert.equal(mapLetter({ ...CFG, notifyArtifact: false }, { type: 'artifact', sessionId: 'abcdef01-00' }, 'x'), null);
  assert.equal(mapLetter(CFG, { type: 'unknown', sessionId: 'abcdef01-00' }, 'x'), null);
  assert.equal(mapLetter(CFG, null, 'x'), null);
  assert.equal(mapLetter(null, ev, 'x'), null);
  // 紧急度可配置
  assert.equal(mapLetter({ ...CFG, completedSeverity: 'ThreatBig' }, ev, 'x').severity, 'ThreatBig');
});

test('buildTestLetter: 四类随机都可达，标题为“测试-具体通知标题”', () => {
  const seq = vals => { let i = 0; return () => vals[Math.min(i++, vals.length - 1)]; };
  let l = buildTestLetter(CFG, seq([0.1]));
  assert.equal(l.title, '测试-任务完成');
  assert.match(l.description, /「示例会话」任务已完成｜上传 /);

  l = buildTestLetter(CFG, seq([0.3, 0.4])); // type=pending, kind=permission
  assert.equal(l.title, '测试-需要你处理');
  assert.equal(l.description, '「示例会话」等待你的授权');

  l = buildTestLetter(CFG, seq([0.6]));
  assert.equal(l.title, '测试-任务失败');
  assert.equal(l.description, '「示例会话」任务失败');

  l = buildTestLetter(CFG, seq([0.9]));
  assert.equal(l.title, '测试-定时任务产物');
  assert.match(l.description, /定时任务已生成产物（产物 demo0001）/);
});

test('buildTestLetter: 关闭 Token 用量开关时样例不带用量', () => {
  const l = buildTestLetter({ ...CFG, showUsage: false }, () => 0);
  assert.equal(l.description, '「示例会话」任务已完成');
});

test('computeTurnUsageFromLines: 只统计最后一条用户消息之后的调用，去重、兼容缓存字段', () => {
  const lines = [
    JSON.stringify({ type: 'message', role: 'user', timestamp: 1000 }),
    JSON.stringify({ type: 'function_call', id: 'old', timestamp: 1100, providerData: { rawUsage: { prompt_tokens: 999, completion_tokens: 9 } } }),
    JSON.stringify({ type: 'message', role: 'user', timestamp: 2000 }),
    JSON.stringify({ type: 'function_call', id: 'a', timestamp: 2100, providerData: { rawUsage: { prompt_tokens: 1000, completion_tokens: 50, prompt_cache_hit_tokens: 800 } } }),
    JSON.stringify({ type: 'function_call', id: 'b', timestamp: 2200, providerData: { rawUsage: { prompt_tokens: 2000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 1500 } } } }),
    JSON.stringify({ type: 'function_call', id: 'a', timestamp: 2300, providerData: { rawUsage: { prompt_tokens: 1000, completion_tokens: 50 } } }),
    'not json',
    JSON.stringify({ type: 'context-usage', timestamp: 2400 })
  ];
  const u = computeTurnUsageFromLines(lines);
  assert.equal(u.prompt, 3000);
  assert.equal(u.completion, 150);
  assert.equal(u.cached, 2300);
  assert.equal(u.calls, 2);
  assert.ok(Math.abs(u.hitRate - 2300 / 3000) < 1e-9);
});

test('computeTurnUsageFromLines: 无边界 / 无边界的调用 → null', () => {
  const fc = JSON.stringify({ type: 'function_call', id: 'a', timestamp: 10, providerData: { rawUsage: { prompt_tokens: 1, completion_tokens: 1 } } });
  assert.equal(computeTurnUsageFromLines([fc]), null);
  assert.equal(computeTurnUsageFromLines([JSON.stringify({ type: 'message', role: 'user', timestamp: 1 })]), null);
  assert.equal(computeTurnUsageFromLines([]), null);
  assert.equal(computeTurnUsageFromLines(null), null);
});

test('computeTurnUsageFromLines: 边界按行序，不依赖 timestamp 是否单调/存在', () => {
  const lines = [
    JSON.stringify({ type: 'function_call', id: 'old', timestamp: 99999, providerData: { rawUsage: { prompt_tokens: 999, completion_tokens: 9 } } }),
    JSON.stringify({ type: 'message', role: 'user' }), // 没有 timestamp
    JSON.stringify({ type: 'function_call', id: 'a', timestamp: 1, providerData: { rawUsage: { prompt_tokens: 100, completion_tokens: 7, prompt_cache_hit_tokens: 60 } } }),
    JSON.stringify({ type: 'function_call', id: 'b', timestamp: 0, providerData: { rawUsage: { prompt_tokens: 50, completion_tokens: 3 } } })
  ];
  const u = computeTurnUsageFromLines(lines);
  assert.equal(u.prompt, 150);
  assert.equal(u.completion, 10);
  assert.equal(u.cached, 60);
  assert.equal(u.calls, 2);
});

test('expandPath: ~ 与 %VAR% 展开，未知变量/空串原样处理', () => {
  assert.equal(expandPath(''), '');
  assert.equal(expandPath(undefined), '');
  assert.equal(expandPath('   '), '');
  assert.equal(expandPath('~'), os.homedir());
  assert.equal(expandPath('~/logs/main.log'), path.join(os.homedir(), 'logs', 'main.log'));
  assert.equal(expandPath('~\\logs\\main.log'), path.join(os.homedir(), 'logs', 'main.log'));
  const old = process.env.WBN_TEST_DIR;
  process.env.WBN_TEST_DIR = path.join(os.tmpdir(), 'wbn-env-dir');
  try {
    assert.equal(expandPath('%WBN_TEST_DIR%/logs/main.log'), process.env.WBN_TEST_DIR + '/logs/main.log');
    assert.equal(expandPath('%WBN_TEST_DIR%'), process.env.WBN_TEST_DIR);
  } finally {
    if (old === undefined) delete process.env.WBN_TEST_DIR;
    else process.env.WBN_TEST_DIR = old;
  }
  assert.equal(expandPath('%WBN_NO_SUCH_VAR%\\x'), '%WBN_NO_SUCH_VAR%\\x');
});

test('formatTokenCount / formatUsageText', () => {
  assert.equal(formatTokenCount(0), '0');
  assert.equal(formatTokenCount(999), '999');
  assert.equal(formatTokenCount(1000), '1K');
  assert.equal(formatTokenCount(16500), '16.5K');
  assert.equal(formatTokenCount(1840000), '1.84M');
  assert.equal(formatTokenCount(1234567890), '1.23B');
  assert.equal(
    formatUsageText({ prompt: 1840000, completion: 16500, hitRate: 0.924 }),
    '上传 1.84M｜输出 16.5K｜缓存率 92.4%'
  );
  assert.equal(formatUsageText(null), '');
});

test('tailFile: 只读新增完整行，半行等下次；CRLF 去掉 \\r', () => {
  const dir = tmpDir();
  try {
    const f = path.join(dir, 'main.log');
    fs.writeFileSync(f, 'a\r\nb');
    let r = tailFile(f, 0);
    assert.deepEqual(r.lines, ['a']);
    assert.equal(r.nextOffset, 3);
    assert.equal(r.reset, false);

    fs.appendFileSync(f, '\n');
    r = tailFile(f, r.nextOffset);
    assert.deepEqual(r.lines, ['b']);
    assert.equal(r.nextOffset, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tailFile: 文件不存在标记 missing，偏移保持不变', () => {
  const dir = tmpDir();
  try {
    const r = tailFile(path.join(dir, 'nope.log'), 42);
    assert.equal(r.missing, true);
    assert.equal(r.nextOffset, 42);
    assert.deepEqual(r.lines, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tailFile: 文件被截断 → 从头重读并标记 reset', () => {
  const dir = tmpDir();
  try {
    const f = path.join(dir, 'main.log');
    fs.writeFileSync(f, 'x\n');
    let r = tailFile(f, 100);
    assert.equal(r.reset, true);
    assert.deepEqual(r.lines, ['x']);
    assert.equal(r.nextOffset, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tailFile: 超长无换行块不会卡死；块内只消费到最后一个换行', () => {
  const dir = tmpDir();
  try {
    const f = path.join(dir, 'main.log');
    fs.writeFileSync(f, 'abcdefgh');
    let r = tailFile(f, 0, 4);
    assert.deepEqual(r.lines, []);
    assert.equal(r.nextOffset, 4);

    fs.writeFileSync(f, 'aaa\nbbb\n');
    r = tailFile(f, 0, 5);
    assert.deepEqual(r.lines, ['aaa']);
    assert.equal(r.nextOffset, 4);
    r = tailFile(f, r.nextOffset, 5);
    assert.deepEqual(r.lines, ['bbb']);
    assert.equal(r.nextOffset, 8);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('findSessionJsonl: 按 sessionId 在多个项目目录里找最新的一份', () => {
  const dir = tmpDir();
  try {
    const p1 = path.join(dir, 'proj-1');
    const p2 = path.join(dir, 'proj-2');
    fs.mkdirSync(p1);
    fs.mkdirSync(p2);
    const f1 = path.join(p1, 'sess-1.jsonl');
    const f2 = path.join(p2, 'sess-1.jsonl');
    fs.writeFileSync(f1, '{}\n');
    fs.writeFileSync(f2, '{}\n');
    const old = new Date(Date.now() - 60 * 1000);
    fs.utimesSync(f1, old, old);
    assert.equal(findSessionJsonl(dir, 'sess-1'), f2);
    assert.equal(findSessionJsonl(dir, 'sess-404'), '');
    assert.equal(findSessionJsonl(path.join(dir, 'nope'), 'sess-1'), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('computeSessionUsage: 从 projects/*/sessionId.jsonl 读本轮用量', () => {
  const dir = tmpDir();
  try {
    const proj = path.join(dir, 'proj');
    fs.mkdirSync(proj);
    const lines = [
      JSON.stringify({ type: 'message', role: 'user', timestamp: 1 }),
      JSON.stringify({ type: 'function_call', id: 'x', timestamp: 2, providerData: { rawUsage: { prompt_tokens: 100, completion_tokens: 10, prompt_cache_hit_tokens: 50 } } })
    ];
    fs.writeFileSync(path.join(proj, 'sess-9.jsonl'), lines.join('\n') + '\n');
    const u = computeSessionUsage(dir, 'sess-9');
    assert.equal(u.prompt, 100);
    assert.equal(u.completion, 10);
    assert.equal(u.cached, 50);
    assert.equal(u.calls, 1);
    assert.equal(computeSessionUsage(dir, 'sess-missing'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lookupSessionTitle: 查不到时返回空串（不影响发信）', () => {
  const dir = tmpDir();
  try {
    assert.equal(lookupSessionTitle(path.join(dir, 'none.db'), 'sess-1'), '');
    assert.equal(lookupSessionTitle('', 'sess-1'), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

let sqlite = null;
try { sqlite = require('node:sqlite'); } catch { /* 旧 Node 无内置 sqlite */ }
if (sqlite && sqlite.DatabaseSync) {
  test('lookupSessionTitle: custom_title 优先于 title', () => {
    const dir = tmpDir();
    try {
      const dbPath = path.join(dir, 'workbuddy.db');
      const db = new sqlite.DatabaseSync(dbPath);
      db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, custom_title TEXT)');
      const ins = db.prepare('INSERT INTO sessions (id, title, custom_title) VALUES (?, ?, ?)');
      ins.run('s1', '原标题', null);
      ins.run('s2', '原标题', '自定义标题');
      db.close();
      assert.equal(lookupSessionTitle(dbPath, 's1'), '原标题');
      assert.equal(lookupSessionTitle(dbPath, 's2'), '自定义标题');
      assert.equal(lookupSessionTitle(dbPath, 's3'), '');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

function makeApi(cfg) {
  const calls = { letters: [], config: null, actions: {}, events: {}, interval: null, intervalMs: 0 };
  const logger = { info() {}, warn() {}, error() {} };
  const api = {
    logger,
    registerConfig(c) { calls.config = c; },
    registerAction(name, fn) { calls.actions[name] = fn; },
    getConfig() { return { ...cfg }; },
    on(ev, cb) { calls.events[ev] = cb; },
    setInterval(fn, ms) { calls.interval = fn; calls.intervalMs = ms; return 123; },
    letter(l) { calls.letters.push(l); }
  };
  return { api, calls, logger };
}

test('插件入口：轮询日志新增行并发信，测试按钮可用，配置可停用', async () => {
  const dir = tmpDir();
  const oldGlobal = global.__rimletterWorkbuddyNotify;
  delete global.__rimletterWorkbuddyNotify;
  try {
    const logFile = path.join(dir, 'main.log');
    fs.writeFileSync(logFile, logLine('[TaskNotify] completed: session=aaaaaaaa-0000-0000-0000-000000000000 sent=true') + '\n');
    const cfg = {
      enabled: true,
      showUsage: false,
      logPath: logFile,
      dbPath: path.join(dir, 'no-such.db'),
      pollIntervalMs: 500,
      notifyCompleted: true, notifyPending: true, notifyFailed: true, notifyArtifact: true,
      completedSeverity: 'PositiveEvent', pendingSeverity: 'ThreatSmall',
      failedSeverity: 'NegativeEvent', artifactSeverity: 'NeutralEvent'
    };
    const { api, calls, logger } = makeApi(cfg);
    await plugin({ api, logger });

    // 启动时从文件末尾开始，不回放已有历史
    assert.equal(calls.letters.length, 0);
    assert.equal(calls.intervalMs, 500);
    const poll = calls.interval;
    poll();
    assert.equal(calls.letters.length, 0);

    fs.appendFileSync(logFile, logLine('[TaskNotify] pending: session=aaaaaaaa-0000-0000-0000-000000000000 kind=question sent=false') + '\n');
    fs.appendFileSync(logFile, logLine('unrelated line') + '\n');
    fs.appendFileSync(logFile, logLine('[TaskNotify] failed: session=bbbbbbbb-0000-0000-0000-000000000000 sent=true') + '\n');
    poll();
    assert.equal(calls.letters.length, 2);
    assert.equal(calls.letters[0].title, '需要你处理');
    assert.equal(calls.letters[0].description, '「会话 aaaaaaaa」等待你的回答');
    assert.equal(calls.letters[1].title, '任务失败');
    assert.equal(calls.letters[1].description, '「会话 bbbbbbbb」任务失败');

    // 测试按钮（若提供了 registerAction）
    if (calls.actions.test) {
      const msg = await calls.actions.test();
      assert.match(msg, /^已发送测试信：测试-/);
      assert.equal(calls.letters.length, 3);
      assert.match(calls.letters[2].title, /^测试-/);
    }

    // 关掉插件后不再发信
    calls.events.config({ ...cfg, enabled: false });
    fs.appendFileSync(logFile, logLine('[TaskNotify] completed: session=aaaaaaaa-0000-0000-0000-000000000000 sent=true') + '\n');
    poll();
    assert.equal(calls.letters.length, 3);
  } finally {
    delete global.__rimletterWorkbuddyNotify;
    if (oldGlobal) global.__rimletterWorkbuddyNotify = oldGlobal;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('插件入口：旧版 RimLetter 没有 registerAction 时照常加载、不注册测试按钮', async () => {
  const dir = tmpDir();
  const oldGlobal = global.__rimletterWorkbuddyNotify;
  delete global.__rimletterWorkbuddyNotify;
  try {
    const { api, calls, logger } = makeApi({
      enabled: true, showUsage: true,
      logPath: path.join(dir, 'main.log'), dbPath: path.join(dir, 'workbuddy.db'),
      notifyCompleted: true, notifyPending: true, notifyFailed: true, notifyArtifact: true,
      completedSeverity: 'PositiveEvent', pendingSeverity: 'ThreatSmall',
      failedSeverity: 'NegativeEvent', artifactSeverity: 'NeutralEvent'
    });
    delete api.registerAction;
    await plugin({ api, logger });
    assert.equal(calls.config.fields.some(f => f.key === 'test'), false);
    assert.equal(calls.config.fields.some(f => f.key === 'enabled'), true);
    assert.equal(calls.letters.length, 0);
  } finally {
    delete global.__rimletterWorkbuddyNotify;
    if (oldGlobal) global.__rimletterWorkbuddyNotify = oldGlobal;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('插件入口：日志路径支持 %VAR% 展开', async () => {
  const dir = tmpDir();
  const oldGlobal = global.__rimletterWorkbuddyNotify;
  const oldEnv = process.env.WBN_TEST_ROOT;
  delete global.__rimletterWorkbuddyNotify;
  process.env.WBN_TEST_ROOT = dir;
  try {
    const logFile = path.join(dir, 'main.log');
    fs.writeFileSync(logFile, '');
    const { api, calls, logger } = makeApi({
      enabled: true, showUsage: false,
      logPath: '%WBN_TEST_ROOT%/main.log', dbPath: path.join(dir, 'workbuddy.db'),
      notifyCompleted: true, notifyPending: true, notifyFailed: true, notifyArtifact: true,
      completedSeverity: 'PositiveEvent', pendingSeverity: 'ThreatSmall',
      failedSeverity: 'NegativeEvent', artifactSeverity: 'NeutralEvent'
    });
    await plugin({ api, logger });
    fs.appendFileSync(logFile, logLine('[TaskNotify] failed: session=cccccccc-0000-0000-0000-000000000000 sent=true') + '\n');
    calls.interval();
    assert.equal(calls.letters.length, 1);
    assert.equal(calls.letters[0].title, '任务失败');
  } finally {
    if (oldEnv === undefined) delete process.env.WBN_TEST_ROOT;
    else process.env.WBN_TEST_ROOT = oldEnv;
    delete global.__rimletterWorkbuddyNotify;
    if (oldGlobal) global.__rimletterWorkbuddyNotify = oldGlobal;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
