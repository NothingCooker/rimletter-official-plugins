'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _test } = require('../plugin-weather-plus.js');
const {
  parseNow, parseDaily, parseWarnings, parseAir, buildCurrent,
  classifyLocation, normalizeHost, resolveLocation, fetchQw, fetchQwSafe, fetchAll,
  warningSeverityOf, evaluate, fmtDate, trimText, qwOk, toNum
} = _test;

const CFG = {
  enabled: true, apiKey: 'k', apiHost: 'abc.def.qweatherapi.com', city: '北京', adm: '',
  checkIntervalMinutes: 30,
  notifyConditionChange: true, conditionChangeSeverity: 'NeutralEvent',
  notifyTempSwing: true, tempSwingThreshold: 5, tempSwingSeverity: 'NegativeEvent',
  notifyDailyBriefing: true, briefingHour: 7, briefingSeverity: 'NeutralEvent',
  notifyWarning: true, warningSeverity: 'ThreatBig',
  notifyHeatFreeze: true, heatThreshold: 35, freezeThreshold: -5, heatFreezeSeverity: 'ThreatBig',
  notifyAqi: true, aqiThreshold: 150, aqiSeverity: 'NegativeEvent'
};

const NOW_OK = { code: '200', now: { text: '晴', temp: '33', feelsLike: '35', humidity: '40', windSpeed: '10', precip: '0' } };
const DAILY_OK = { code: '200', daily: [{ fxDate: '2026-08-17', tempMax: '35', tempMin: '24' }] };
const AIR_OK = { code: '200', now: { aqi: '72', category: '良', primary: 'PM2.5' } };
const WARN_OK = { code: '200', warning: [{ id: '101010100_1', title: '北京市气象台发布暴雨橙色预警', level: '橙色', typeName: '暴雨', text: '预计未来3小时北京市部分地区降雨量将达50毫米以上。' }] };

function baseState(extra = {}) {
  return {
    weather: '晴', temp: 30, lastBriefingDate: '', lastHeatFreeze: false, lastAqi: false,
    warningSeen: [], warningActive: [], last: null, ...extra
  };
}
function current(over = {}) {
  return {
    text: '晴', temp: 30, feelsLike: 31, humidity: 40, windSpeed: 10, precip: 0,
    max: 35, min: 24, aqi: 72, category: '良', primary: 'PM2.5', warnings: [], ...over
  };
}

// —— 解析 ——

test('qwOk / toNum 基础', () => {
  assert.equal(qwOk({ code: '200' }), true);
  assert.equal(qwOk({ code: '401' }), false);
  assert.equal(qwOk(null), false);
  assert.equal(toNum('33.5'), 33.5);
  assert.equal(toNum('abc'), null);
});

test('parseNow: 正常解析', () => {
  assert.deepEqual(parseNow(NOW_OK), { text: '晴', temp: 33, feelsLike: 35, humidity: 40, windSpeed: 10, precip: 0 });
});

test('parseNow: 业务码非 200 / 缺 now / 空入参返回 null', () => {
  assert.equal(parseNow({ code: '401', now: { text: '晴' } }), null);
  assert.equal(parseNow({ code: '200' }), null);
  assert.equal(parseNow(null), null);
});

test('parseDaily: 正常解析与异常', () => {
  assert.deepEqual(parseDaily(DAILY_OK), { max: 35, min: 24 });
  assert.equal(parseDaily({ code: '200', daily: [] }), null);
  assert.equal(parseDaily({ code: '404' }), null);
});

test('parseWarnings: 正常解析字段', () => {
  const ws = parseWarnings(WARN_OK);
  assert.equal(ws.length, 1);
  assert.deepEqual(ws[0], { id: '101010100_1', title: '北京市气象台发布暴雨橙色预警', level: '橙色', typeName: '暴雨', text: '预计未来3小时北京市部分地区降雨量将达50毫米以上。' });
});

test('parseWarnings: 无预警 / 业务码非 200 / 空条目过滤', () => {
  assert.deepEqual(parseWarnings({ code: '200' }), []);
  assert.deepEqual(parseWarnings({ code: '404', warning: [] }), []);
  assert.deepEqual(parseWarnings({ code: '200', warning: [{ id: 'x', title: '' }, {}, null, { title: '只标题' }] }), [
    { id: 'x', title: '', level: '', typeName: '', text: '' },
    { id: '', title: '只标题', level: '', typeName: '', text: '' }
  ]);
});

test('parseAir: 正常解析与异常', () => {
  assert.deepEqual(parseAir(AIR_OK), { aqi: 72, category: '良', primary: 'PM2.5' });
  assert.equal(parseAir({ code: '200' }), null);
  assert.equal(parseAir({ code: '404' }), null);
});

test('buildCurrent: 合并四路；实时天气失败返回 null', () => {
  const c = buildCurrent(NOW_OK, DAILY_OK, WARN_OK, AIR_OK);
  assert.equal(c.text, '晴');
  assert.equal(c.temp, 33);
  assert.equal(c.max, 35);
  assert.equal(c.aqi, 72);
  assert.equal(c.warnings.length, 1);
  // 预警/空气失败降级不致命
  const c2 = buildCurrent(NOW_OK, null, null, null);
  assert.equal(c2.aqi, null);
  assert.deepEqual(c2.warnings, []);
  // 实时天气失败 → 整体 null
  assert.equal(buildCurrent({ code: '401' }, DAILY_OK, WARN_OK, AIR_OK), null);
});

// —— 城市写法 ——

test('classifyLocation: id / 经纬度 / 名称 / 空', () => {
  assert.equal(classifyLocation('101010100'), 'id');
  assert.equal(classifyLocation('WMIBW3XH5UF6'), 'id');
  assert.equal(classifyLocation('39.9,116.4'), 'coord');
  assert.equal(classifyLocation('北京'), 'name');
  assert.equal(classifyLocation('beijing'), 'name'); // 小写拼音不算 LocationID
  assert.equal(classifyLocation(''), 'empty');
  assert.equal(classifyLocation('  '), 'empty');
});

test('normalizeHost: 剥协议/路径/空白', () => {
  assert.equal(normalizeHost('abc.def.qweatherapi.com'), 'abc.def.qweatherapi.com');
  assert.equal(normalizeHost('https://abc.def.qweatherapi.com/'), 'abc.def.qweatherapi.com');
  assert.equal(normalizeHost('  HTTP://ABC.QWEATHERAPI.COM/path  '), 'abc.qweatherapi.com');
  assert.equal(normalizeHost(''), '');
});

test('resolveLocation: LocationID 直通不请求网络', async () => {
  let called = false;
  const r = await resolveLocation({ city: '101010100', apiKey: 'k', apiHost: 'h', fetchFn: async () => { called = true; } });
  assert.deepEqual(r, { location: '101010100', name: '' });
  assert.equal(called, false);
});

test('resolveLocation: 城市名走 GeoAPI 取首个结果并带 adm', async () => {
  const calls = [];
  const r = await resolveLocation({
    city: '朝阳', adm: '北京市', apiKey: 'k', apiHost: 'h',
    fetchFn: async (host, p, params) => {
      calls.push({ host, p, params });
      return { code: '200', location: [{ id: '101010300', name: '朝阳', adm1: '北京市', adm2: '朝阳区' }] };
    }
  });
  assert.deepEqual(r, { location: '101010300', name: '北京市 朝阳区 朝阳' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].p, '/geo/v2/city/lookup');
  assert.equal(calls[0].params.location, '朝阳');
  assert.equal(calls[0].params.adm, '北京市');
});

test('resolveLocation: GeoAPI 业务失败 / 空结果抛错', async () => {
  await assert.rejects(resolveLocation({ city: '北京', apiKey: 'k', apiHost: 'h', fetchFn: async () => ({ code: '401' }) }), /城市解析失败/);
  await assert.rejects(resolveLocation({ city: '北京', apiKey: 'k', apiHost: 'h', fetchFn: async () => ({ code: '200', location: [] }) }), /城市解析失败/);
  await assert.rejects(resolveLocation({ city: '', apiKey: 'k', apiHost: 'h', fetchFn: async () => ({}) }), /未填写城市/);
});

test('resolveLocation: 区县作上级地区（adm 参数被 QWeather 拒 400）→ 复合名兜底解析', async () => {
  const calls = [];
  const r = await resolveLocation({
    city: 'shanghai', adm: 'baoshan', apiKey: 'k', apiHost: 'h',
    fetchFn: async (host, p, params) => {
      calls.push({ p, params });
      if (params.adm) { // 区县名不被 adm 参数接受 → QWeather 返回 HTTP 400
        const e = new Error('HTTP 400'); e.status = 400; throw e;
      }
      return { code: '200', location: [{ id: '101020300', name: '宝山', adm1: '上海市', adm2: '上海' }] };
    }
  });
  assert.deepEqual(r, { location: '101020300', name: '上海市 上海 宝山' });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].p, '/geo/v2/city/lookup');
  assert.equal(calls[0].params.adm, 'baoshan');
  assert.equal(calls[1].params.location, 'shanghai baoshan');
  assert.equal(calls[1].params.adm, undefined);
});

test('resolveLocation: adm 参数空结果也触发复合名兜底', async () => {
  const calls = [];
  const r = await resolveLocation({
    city: '上海', adm: '宝山', apiKey: 'k', apiHost: 'h',
    fetchFn: async (host, p, params) => {
      calls.push(params);
      if (params.adm) return { code: '200', location: [] };
      return { code: '200', location: [{ id: '101020300', name: '宝山', adm1: '上海市', adm2: '上海' }] };
    }
  });
  assert.deepEqual(r, { location: '101020300', name: '上海市 上海 宝山' });
  assert.equal(calls.length, 2);
});

// —— fetch 层 ——

test('fetchQw: 构造 URL 与鉴权头、业务码非 200 也返回 JSON', async () => {
  const seen = [];
  const orig = global.fetch;
  global.fetch = async (url, opts) => {
    seen.push({ url, headers: opts.headers });
    return { ok: true, json: async () => ({ code: '401' }) };
  };
  try {
    const json = await fetchQw('https://abc.def.qweatherapi.com/', '/v7/weather/now', { location: '101010100', lang: 'zh' }, 'mykey');
    assert.equal(json.code, '401');
    assert.equal(seen[0].url, 'https://abc.def.qweatherapi.com/v7/weather/now?location=101010100&lang=zh');
    assert.equal(seen[0].headers['X-QW-Api-Key'], 'mykey');
  } finally { global.fetch = orig; }
});

test('fetchQw: HTTP 非 200 抛错带 status', async () => {
  const orig = global.fetch;
  global.fetch = async () => ({ ok: false, status: 403 });
  try {
    await assert.rejects(fetchQw('h.example', '/v7/weather/now', {}, 'k'), /HTTP 403/);
  } finally { global.fetch = orig; }
});

test('fetchQwSafe: 失败返回 null 不抛错', async () => {
  const orig = global.fetch;
  global.fetch = async () => { throw new Error('network down'); };
  try {
    const warns = [];
    const r = await fetchQwSafe('h.example', '/v7/weather/3d', {}, 'k', m => warns.push(m));
    assert.equal(r, null);
    assert.equal(warns.length, 1);
  } finally { global.fetch = orig; }
});

test('fetchAll: 四路并行、实时天气失败返回 null', async () => {
  const calls = [];
  const orig = global.fetch;
  global.fetch = async (url) => {
    calls.push(url);
    if (url.includes('/weather/now')) return { ok: true, json: async () => NOW_OK };
    if (url.includes('/weather/3d')) return { ok: true, json: async () => DAILY_OK };
    if (url.includes('/warning/now')) return { ok: true, json: async () => WARN_OK };
    if (url.includes('/air/now')) return { ok: true, json: async () => AIR_OK };
    return { ok: false, status: 404 };
  };
  try {
    const c = await fetchAll('h.example', '101010100', 'k');
    assert.equal(c.temp, 33);
    assert.equal(c.warnings.length, 1);
    assert.equal(calls.length, 4);
  } finally { global.fetch = orig; }
});

// —— 预警紧急度映射 ——

test('warningSeverityOf: 红橙黄蓝映射 + 未知回退', () => {
  assert.equal(warningSeverityOf({ level: '红色' }, CFG), 'ThreatBig');
  assert.equal(warningSeverityOf({ level: '橙色' }, CFG), 'ThreatSmall');
  assert.equal(warningSeverityOf({ level: '黄色' }, CFG), 'NegativeEvent');
  assert.equal(warningSeverityOf({ level: '蓝色' }, CFG), 'NeutralEvent');
  assert.equal(warningSeverityOf({ level: '未知' }, CFG), 'ThreatBig');
  assert.equal(warningSeverityOf({}, CFG), 'ThreatBig');
});

// —— evaluate ——

test('evaluate: 插件禁用不发信且状态不变', () => {
  const st = baseState();
  const { letters, next } = evaluate(st, current({ text: '雨' }), new Date(2026, 7, 17, 8, 0), { ...CFG, enabled: false });
  assert.equal(letters.length, 0);
  assert.equal(next.weather, '晴');
});

test('evaluate: 天气状况变化来信并更新基线', () => {
  const st = baseState();
  const { letters, next } = evaluate(st, current({ text: '暴雨' }), new Date(2026, 7, 17, 8, 0), CFG);
  const l = letters.find(x => x.title === '天气变化');
  assert.ok(l);
  assert.equal(l.severity, 'NeutralEvent');
  assert.match(l.description, /晴 → 暴雨/);
  assert.match(l.description, /30°C/);
  assert.equal(next.weather, '暴雨');
});

test('evaluate: 天气相同不发状况信', () => {
  const { letters } = evaluate(baseState(), current(), new Date(2026, 7, 17, 8, 0), CFG);
  assert.ok(!letters.some(x => x.title === '天气变化'));
});

test('evaluate: 气温骤变达阈值来信（边界 =）', () => {
  const st = baseState({ temp: 25 });
  const r1 = evaluate(st, current({ temp: 30 }), new Date(2026, 7, 17, 8, 0), CFG);
  const l = r1.letters.find(x => x.title === '气温骤升');
  assert.ok(l);
  assert.match(l.description, /上升 5\.0°C/);
  const r2 = evaluate(baseState({ temp: 25 }), current({ temp: 29.9 }), new Date(2026, 7, 17, 8, 0), CFG);
  assert.ok(!r2.letters.some(x => x.title === '气温骤升'));
  const r3 = evaluate(baseState({ temp: 30 }), current({ temp: 25 }), new Date(2026, 7, 17, 8, 0), CFG);
  assert.ok(r3.letters.some(x => x.title === '气温骤降'));
});

test('evaluate: 每日简报时点触发、当日防重、附 AQI 与预警数', () => {
  const st = baseState();
  const now = new Date(2026, 7, 17, 7, 5);
  const c = current({ aqi: 180, category: '中度污染', warnings: [{ id: 'w1', title: 't', level: '黄色', typeName: '大风', text: 'x' }] });
  const r1 = evaluate(st, c, now, CFG);
  const l = r1.letters.find(x => x.title === '今日天气');
  assert.ok(l);
  assert.match(l.description, /晴，最高 35°C，最低 24°C，AQI 180（中度污染），预警 1 条/);
  assert.equal(r1.next.lastBriefingDate, '2026-08-17');
  const r2 = evaluate(r1.next, c, now, CFG); // 同日不再发
  assert.ok(!r2.letters.some(x => x.title === '今日天气'));
  const r3 = evaluate(baseState(), c, new Date(2026, 7, 17, 6, 59), CFG); // 未到时点
  assert.ok(!r3.letters.some(x => x.title === '今日天气'));
});

test('evaluate: 预警新发来信（红色→ThreatBig）、按 id 去重、新签发再发', () => {
  const w1 = { id: 'a1', title: '北京市气象台发布暴雨红色预警', level: '红色', typeName: '暴雨', text: 'x'.repeat(200) };
  const st = baseState();
  const r1 = evaluate(st, current({ warnings: [w1] }), new Date(2026, 7, 17, 8, 0), CFG);
  const l = r1.letters.find(x => x.title === '北京市气象台发布暴雨红色预警');
  assert.ok(l);
  assert.equal(l.severity, 'ThreatBig');
  assert.ok(l.description.length <= 151); // 文本截断
  assert.equal(r1.next.warningActive.length, 1);
  // 同 id 再轮 → 不重复发
  const r2 = evaluate(r1.next, current({ warnings: [w1] }), new Date(2026, 7, 17, 8, 30), CFG);
  assert.ok(!r2.letters.some(x => x.title === '北京市气象台发布暴雨红色预警'));
  // 解除后同 id 重现 → 视为同一签发，仍不重复发
  const r3 = evaluate(r2.next, current({ warnings: [] }), new Date(2026, 7, 17, 9, 0), CFG);
  assert.equal(r3.next.warningActive.length, 0);
  const r4 = evaluate(r3.next, current({ warnings: [w1] }), new Date(2026, 7, 17, 9, 30), CFG);
  assert.ok(!r4.letters.some(x => x.title === '北京市气象台发布暴雨红色预警'));
  // 新签发（新 id，如升级为红色重发）→ 再发
  const w2 = { ...w1, id: 'a2' };
  const r5 = evaluate(r4.next, current({ warnings: [w1, w2] }), new Date(2026, 7, 17, 10, 0), CFG);
  assert.ok(r5.letters.some(x => x.title === '北京市气象台发布暴雨红色预警'));
});

test('evaluate: 预警开关关闭则只记 id 不发信', () => {
  const st = baseState();
  const { letters, next } = evaluate(st, current({ warnings: [{ id: 'a1', title: 't', level: '橙色', typeName: '暴雨', text: 'x' }] }), new Date(2026, 7, 17, 8, 0), { ...CFG, notifyWarning: false });
  assert.ok(!letters.some(x => x.title === 't'));
  assert.deepEqual(next.warningActive, ['a1']);
});

test('evaluate: 高温触发一次，回落重置；严寒同理', () => {
  const st = baseState({ temp: 20 });
  const r1 = evaluate(st, current({ temp: 36 }), new Date(2026, 7, 17, 8, 0), CFG);
  const hot = r1.letters.find(x => x.title === '高温预警');
  assert.ok(hot);
  assert.equal(hot.severity, 'ThreatBig');
  const r2 = evaluate(r1.next, current({ temp: 37 }), new Date(2026, 7, 17, 8, 30), CFG);
  assert.ok(!r2.letters.some(x => x.title === '高温预警')); // 持续高温不再刷
  const r3 = evaluate(r2.next, current({ temp: 30 }), new Date(2026, 7, 17, 9, 0), CFG);
  assert.equal(r3.next.lastHeatFreeze, false); // 回落重置
  const r4 = evaluate(r3.next, current({ temp: -6 }), new Date(2026, 7, 17, 9, 30), CFG);
  assert.ok(r4.letters.some(x => x.title === '严寒预警'));
});

test('evaluate: 空气质量超标触发一次，回落重置', () => {
  const st = baseState();
  const r1 = evaluate(st, current({ aqi: 160, category: '中度污染' }), new Date(2026, 7, 17, 8, 0), CFG);
  const l = r1.letters.find(x => x.title === '空气质量超标');
  assert.ok(l);
  assert.match(l.description, /AQI 160（中度污染），首要污染物 PM2\.5（阈值 150）/);
  const r2 = evaluate(r1.next, current({ aqi: 200 }), new Date(2026, 7, 17, 9, 0), CFG);
  assert.ok(!r2.letters.some(x => x.title === '空气质量超标'));
  const r3 = evaluate(r2.next, current({ aqi: 80 }), new Date(2026, 7, 17, 10, 0), CFG);
  assert.equal(r3.next.lastAqi, false);
  const r4 = evaluate(r3.next, current({ aqi: 155 }), new Date(2026, 7, 17, 11, 0), CFG);
  assert.ok(r4.letters.some(x => x.title === '空气质量超标'));
});

test('evaluate: warningSeen 上限 100', () => {
  const st = baseState({ warningSeen: Array.from({ length: 100 }, (_, i) => 'old' + i) });
  const ws = Array.from({ length: 10 }, (_, i) => ({ id: 'new' + i, title: 't' + i, level: '蓝色', typeName: '大风', text: 'x' }));
  const { next } = evaluate(st, current({ warnings: ws }), new Date(2026, 7, 17, 8, 0), CFG);
  assert.ok(next.warningSeen.length <= 100);
  assert.ok(!next.warningSeen.includes('old0'));
});

test('evaluate: 首次轮询只建基线（除预警外不发信）', () => {
  const st = baseState({ weather: '', temp: null });
  const { letters, next } = evaluate(st, current({ text: '多云', temp: 28, warnings: [{ id: 'w9', title: 't9', level: '黄色', typeName: '大风', text: 'x' }] }), new Date(2026, 7, 17, 8, 0), CFG);
  assert.ok(!letters.some(x => ['天气变化', '气温骤升', '气温骤降', '高温预警'].includes(x.title)));
  assert.ok(letters.some(x => x.title === 't9')); // 生效中的预警值得立即告知
  assert.equal(next.weather, '多云');
  assert.equal(next.temp, 28);
});

test('fmtDate / trimText', () => {
  assert.equal(fmtDate(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(trimText('1234567890', 5), '12345…');
  assert.equal(trimText('abc', 5), 'abc');
});
