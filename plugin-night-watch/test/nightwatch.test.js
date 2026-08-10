'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _test } = require('../plugin-night-watch.js');
const { fmtDate, fmtHM, isRemindTime, shouldSend, loadState, saveState } = _test;

const CFG = { enabled: true, remindHour: 23, remindMinute: 30, severity: 'ThreatBig', message: '夜深了，殖民者需要休息' };

test('fmtDate: YYYY-MM-DD', () => {
  assert.equal(fmtDate(new Date(2026, 7, 10, 23, 30)), '2026-08-10');
});

test('fmtHM: HH:MM 补零', () => {
  assert.equal(fmtHM(new Date(2026, 7, 10, 23, 30)), '23:30');
  assert.equal(fmtHM(new Date(2026, 7, 10, 9, 5)), '09:05');
});

test('isRemindTime: 命中/未命中', () => {
  assert.equal(isRemindTime(new Date(2026, 7, 10, 23, 30), CFG), true);
  assert.equal(isRemindTime(new Date(2026, 7, 10, 23, 29), CFG), false);
  assert.equal(isRemindTime(new Date(2026, 7, 10, 22, 30), CFG), false);
});

test('shouldSend: 时点命中且今日未发 → true', () => {
  const now = new Date(2026, 7, 10, 23, 30);
  assert.equal(shouldSend({}, now, CFG), true);
});

test('shouldSend: 今日已发 → false', () => {
  const now = new Date(2026, 7, 10, 23, 30);
  assert.equal(shouldSend({ lastSentDate: '2026-08-10' }, now, CFG), false);
});

test('shouldSend: 未到时点 → false', () => {
  const now = new Date(2026, 7, 10, 22, 0);
  assert.equal(shouldSend({}, now, CFG), false);
});

test('shouldSend: 插件禁用 → false', () => {
  const now = new Date(2026, 7, 10, 23, 30);
  assert.equal(shouldSend({}, now, { ...CFG, enabled: false }), false);
});

// 状态文件读写用临时 APPDATA 隔离，不污染真实 %APPDATA%
function withTempAppData(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rimletter-nw-'));
  const old = process.env.APPDATA;
  process.env.APPDATA = tmp;
  try { fn(); }
  finally {
    process.env.APPDATA = old;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('saveState/loadState: 状态文件写入与读回往返', () => {
  withTempAppData(() => {
    saveState({ lastSentDate: '2026-08-10' });
    assert.deepEqual(loadState(), { lastSentDate: '2026-08-10' });
  });
});

test('loadState: 无状态文件返回空对象', () => {
  withTempAppData(() => {
    assert.deepEqual(loadState(), {});
  });
});
