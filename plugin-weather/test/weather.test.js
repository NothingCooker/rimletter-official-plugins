'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _test } = require('../plugin-weather.js');
const { mapWeather, isSevereWeather, parseWttr, evaluate } = _test;

const CFG = {
  enabled: true, city: 'Beijing', checkIntervalMinutes: 30,
  notifyConditionChange: true, conditionChangeSeverity: 'NeutralEvent',
  notifyTempSwing: true, tempSwingThreshold: 5, tempSwingSeverity: 'NegativeEvent',
  notifyDailyBriefing: true, briefingHour: 7, briefingSeverity: 'NeutralEvent',
  notifySevere: true, heatThreshold: 35, freezeThreshold: -5, severeSeverity: 'ThreatBig'
};

test('mapWeather: 常见词映射为中文', () => {
  assert.equal(mapWeather('Sunny'), '晴朗');
  assert.equal(mapWeather('Partly cloudy'), '多云');
  assert.equal(mapWeather('Heavy rain'), '暴雨');
  assert.equal(mapWeather('Blizzard'), '暴风雪');
  assert.equal(mapWeather('UnknownXyz'), 'UnknownXyz'); // 未收录保留原文
  assert.equal(mapWeather(''), '');
});

test('isSevereWeather: 恶劣集命中/未命中', () => {
  assert.equal(isSevereWeather('暴雨'), true);
  assert.equal(isSevereWeather('雷暴'), true);
  assert.equal(isSevereWeather('晴朗'), false);
});

test('parseWttr: 正常解析', () => {
  const json = {
    current_condition: [{ temp_C: '33', weatherDesc: [{ value: 'Sunny' }] }],
    weather: [{ date: '2026-08-10', maxtempC: '33', mintempC: '22' }]
  };
  assert.deepEqual(parseWttr(json), { weather: '晴朗', temp: 33, max: 33, min: 22, location: '' });
});

test('parseWttr: 提取解析到的位置', () => {
  const json = {
    current_condition: [{ temp_C: '33', weatherDesc: [{ value: 'Sunny' }] }],
    weather: [{ date: '2026-08-10', maxtempC: '33', mintempC: '22' }],
    nearest_area: [
      { areaName: [{ value: 'Pootung' }], region: [{ value: 'Shanghai' }], country: [{ value: 'China' }] }
    ]
  };
  assert.equal(parseWttr(json).location, 'Pootung, Shanghai, China');
});

test('parseWttr: 结构不符返回 null', () => {
  assert.equal(parseWttr({}), null);
  assert.equal(parseWttr(null), null);
});

test('evaluate: 状况变化来信并更新基线', () => {
  const state = { weather: '晴朗', temp: 30, lastBriefingDate: '', lastSevereNotified: false };
  const current = { weather: '降雨', temp: 30, max: 33, min: 22 };
  const now = new Date(2026, 7, 10, 6, 0);
  const { letters, next } = evaluate(state, current, now, CFG);
  assert.equal(letters.length, 1);
  assert.equal(letters[0].title, '天气变化');
  assert.equal(letters[0].sound, 'auto');
  assert.match(letters[0].description, /晴朗 → 降雨/);
  assert.equal(next.weather, '降雨');
});

test('evaluate: 温度骤变达阈值来信', () => {
  const state = { weather: '晴朗', temp: 25, lastBriefingDate: '', lastSevereNotified: false };
  const current = { weather: '晴朗', temp: 30, max: 30, min: 22 };
  const now = new Date(2026, 7, 10, 6, 0);
  const { letters } = evaluate(state, current, now, CFG);
  assert.equal(letters.length, 1);
  assert.equal(letters[0].title, '气温骤升');
});

test('evaluate: 温差低于阈值不触发', () => {
  const state = { weather: '晴朗', temp: 30, lastBriefingDate: '', lastSevereNotified: false };
  const current = { weather: '晴朗', temp: 32, max: 32, min: 22 };
  const now = new Date(2026, 7, 10, 6, 0);
  const { letters } = evaluate(state, current, now, CFG);
  assert.equal(letters.length, 0);
});

test('evaluate: 简报时点来信且当日防重', () => {
  const state = { weather: '晴朗', temp: 30, lastBriefingDate: '', lastSevereNotified: false };
  const current = { weather: '晴朗', temp: 30, max: 33, min: 22 };
  const now = new Date(2026, 7, 10, 7, 5);
  const r1 = evaluate(state, current, now, CFG);
  assert.equal(r1.letters.length, 1);
  assert.equal(r1.letters[0].title, '今日天气');
  assert.equal(r1.letters[0].description, '晴朗，33°C / 22°C');
  const r2 = evaluate(r1.next, current, now, CFG); // 同日再评估 → 不发
  assert.equal(r2.letters.length, 0);
});

test('evaluate: 恶劣预警触发一次，恢复后重置', () => {
  const state = { weather: '晴朗', temp: 30, lastBriefingDate: '', lastSevereNotified: false };
  const current = { weather: '暴雨', temp: 26, max: 26, min: 22 };
  const now = new Date(2026, 7, 10, 6, 0);
  const r1 = evaluate(state, current, now, CFG);
  assert.ok(r1.letters.some(l => l.title === '恶劣天气来袭'));
  const r2 = evaluate(r1.next, current, now, CFG); // 仍恶劣 → 不再发
  assert.ok(!r2.letters.some(l => l.title === '恶劣天气来袭'));
  const recovered = { weather: '晴朗', temp: 26, max: 26, min: 22 };
  const r3 = evaluate(r2.next, recovered, now, CFG);
  assert.equal(r3.next.lastSevereNotified, false);
});

test('evaluate: 插件禁用则无信', () => {
  const state = { weather: '晴朗', temp: 30, lastBriefingDate: '', lastSevereNotified: false };
  const current = { weather: '降雨', temp: 36, max: 33, min: 22 };
  const now = new Date(2026, 7, 10, 7, 5);
  const { letters } = evaluate({ ...state }, current, now, { ...CFG, enabled: false });
  assert.equal(letters.length, 0);
});

test('evaluate: 高温触发恶劣预警', () => {
  const state = { weather: '晴朗', temp: 20, lastBriefingDate: '', lastSevereNotified: false };
  const current = { weather: '晴朗', temp: 36, max: 36, min: 22 };
  const now = new Date(2026, 7, 10, 6, 0);
  const { letters, next } = evaluate(state, current, now, CFG);
  assert.ok(letters.some(l => l.title === '恶劣天气来袭')); // 36 ≥ heatThreshold=35
  assert.ok(letters.some(l => l.title === '气温骤升'));     // Δ16 ≥ tempSwingThreshold=5
  assert.equal(next.lastSevereNotified, true);
});

test('evaluate: 简报时点前不触发简报', () => {
  const state = { weather: '晴朗', temp: 30, lastBriefingDate: '', lastSevereNotified: false };
  const current = { weather: '晴朗', temp: 30, max: 33, min: 22 };
  const now = new Date(2026, 7, 10, 6, 0); // 早于 briefingHour=7
  const { letters } = evaluate(state, current, now, CFG);
  assert.ok(!letters.some(l => l.title === '今日天气'));
});
