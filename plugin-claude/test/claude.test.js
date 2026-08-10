'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _test } = require('../plugin-claude.js');

const { mapEvent, dispatch, summarize, hookCommand, ensureHooks, isPluginDisabledIn } = _test;

const DEFAULT_CFG = {
  enabled: true,
  autoInstallHooks: true,
  notifyPermission: true,
  notifyError: true,
  notifyDone: true,
  permissionSeverity: 'ThreatSmall',
  errorSeverity: 'NegativeEvent',
  doneSeverity: 'PositiveEvent',
  doneDebounceMs: 8000
};

test('mapEvent: PermissionRequest → 授权信', () => {
  const ev = { hook_event_name: 'PermissionRequest', tool_name: 'Bash' };
  const l = mapEvent(DEFAULT_CFG, ev);
  assert.equal(l.severity, 'ThreatSmall');
  assert.equal(l.title, 'Claude 需要你的授权');
  assert.match(l.description, /Bash/);
  assert.equal(l.sound, 'auto');
});

test('mapEvent: StopFailure → 报错信', () => {
  const ev = { hook_event_name: 'StopFailure', error: 'server_error', error_message: '5xx\n  from api' };
  const l = mapEvent(DEFAULT_CFG, ev);
  assert.equal(l.severity, 'NegativeEvent');
  assert.equal(l.title, 'Claude 报错了');
  assert.ok(l.description.startsWith('5xx from api'));
});

test('mapEvent: Stop → 完成信', () => {
  const ev = { hook_event_name: 'Stop', last_assistant_message: '  done\n  already ' };
  const l = mapEvent(DEFAULT_CFG, ev);
  assert.equal(l.severity, 'PositiveEvent');
  assert.equal(l.title, 'Claude 已完成回答');
  assert.equal(l.description, 'done already');
});

test('mapEvent: enabled=false → null', () => {
  assert.equal(mapEvent({ ...DEFAULT_CFG, enabled: false }, { hook_event_name: 'Stop' }), null);
});

test('mapEvent: notifyPermission=false → null', () => {
  assert.equal(mapEvent({ ...DEFAULT_CFG, notifyPermission: false }, { hook_event_name: 'PermissionRequest' }), null);
});

test('mapEvent: 未知事件 → null', () => {
  assert.equal(mapEvent(DEFAULT_CFG, { hook_event_name: 'UserPromptSubmit' }), null);
});

test('summarize: 折叠空白并截断', () => {
  assert.equal(summarize('  a\n  b  c ', 5), 'a b c');
  assert.equal(summarize('hello world', 3), 'hel');
});

test('dispatch: 正常发信并返回 true', () => {
  const sent = [];
  const last = { last: 0 };
  const ok = dispatch(DEFAULT_CFG, { letter: l => sent.push(l) }, last, { hook_event_name: 'Stop', last_assistant_message: 'hi' });
  assert.equal(ok, true);
  assert.equal(sent.length, 1);
});

test('dispatch: Stop 在防抖窗口内被跳过', () => {
  const sent = [];
  const last = { last: Date.now() };
  const ok = dispatch(DEFAULT_CFG, { letter: l => sent.push(l) }, last, { hook_event_name: 'Stop' });
  assert.equal(ok, false);
  assert.equal(sent.length, 0);
});

test('hookCommand: Windows 路径转正斜杠', () => {
  const cmd = hookCommand('C:\\Users\\x\\AppData\\Roaming\\rimletter\\plugins\\plugin-claude.js');
  assert.equal(cmd, 'node "C:/Users/x/AppData/Roaming/rimletter/plugins/plugin-claude.js"');
});

test('isPluginDisabledIn: 识别 disabled 列表', () => {
  assert.equal(isPluginDisabledIn({ plugins: { disabled: ['example', 'plugin-claude'] } }, 'plugin-claude'), true);
  assert.equal(isPluginDisabledIn({ plugins: { disabled: ['example'] } }, 'plugin-claude'), false);
  assert.equal(isPluginDisabledIn({}, 'plugin-claude'), false);
  assert.equal(isPluginDisabledIn(null, 'plugin-claude'), false);
});

test('ensureHooks: 新增三条钩子、保留原字段、幂等', () => {
  const s = { theme: 'dark' };
  const sp = 'C:/a b/plugin.js';
  const c1 = ensureHooks(s, sp, ['PermissionRequest', 'StopFailure', 'Stop']);
  assert.equal(c1, true);
  assert.equal(s.theme, 'dark');
  assert.equal(s.hooks.PermissionRequest.length, 1);
  assert.equal(s.hooks.PermissionRequest[0].hooks[0].type, 'command');
  assert.equal(s.hooks.StopFailure[0].matcher, '*');
  assert.equal(s.hooks.Stop.length, 1);
  const c2 = ensureHooks(s, sp, ['PermissionRequest', 'StopFailure', 'Stop']);
  assert.equal(c2, false);
});
