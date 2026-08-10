'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _test } = require('../plugin-night-watch.js');
const { fmtDate, fmtHM, isRemindTime, shouldSend } = _test;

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
