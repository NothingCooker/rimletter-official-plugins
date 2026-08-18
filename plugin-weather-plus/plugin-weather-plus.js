// plugin-weather-plus.js — 天气 Plus（RimLetter 官方插件）
// 数据源：和风天气 QWeather（中国气象局数据，中国大陆最精准的免费数据源）。
// 轮询「实时天气 + 逐天预报 + 气象台预警 + 空气质量」，六类事件来信：
//   天气状况变化 / 气温骤变 / 每日简报 / 气象台预警 / 高温严寒 / 空气质量超标。
// 需要免费 API Key 与账号专属 API Host（和风天气 2026 年起公有域名停服，见 README）。
// 传感器注册名：weather-plus（{ temp, feelsLike, humidity, windSpeed, precip, aqi, warningCount }），
// 供规则引擎下拉 / API /state 使用；读数来自插件自身轮询缓存（不额外消耗 API 配额）。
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

// 气象台预警颜色 → RimWorld 紧急度（中国大陆预警标准色；无颜色/未知时用配置回退值）
const WARNING_LEVEL_SEVERITY = {
  '红色': 'ThreatBig',
  '橙色': 'ThreatSmall',
  '黄色': 'NegativeEvent',
  '蓝色': 'NeutralEvent',
  '白色': 'NeutralEvent'
};

function warningSeverityOf(w, cfg) {
  return WARNING_LEVEL_SEVERITY[w && w.level] || cfg.warningSeverity;
}

// 数值防御：非有限值返回 null（避免 NaN 漏进信体/传感器）
function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// QWeather 成功码是字符串 '200'（HTTP 200 不等于业务成功，如 401/403 也可能走 HTTP 200）
function qwOk(json) {
  return !!(json && json.code === '200');
}

function trimText(s, n) {
  const t = String(s || '');
  return t.length > n ? t.slice(0, n) + '…' : t;
}

// —— 解析（纯函数）——

// /v7/weather/now → { text, temp, feelsLike, humidity, windSpeed, precip }；结构不符返回 null
function parseNow(json) {
  if (!qwOk(json) || !json.now) return null;
  const n = json.now;
  return {
    text: String(n.text || ''),
    temp: toNum(n.temp),
    feelsLike: toNum(n.feelsLike),
    humidity: toNum(n.humidity),
    windSpeed: toNum(n.windSpeed),
    precip: toNum(n.precip)
  };
}

// /v7/weather/3d → { max, min }（今天）；结构不符返回 null
function parseDaily(json) {
  if (!qwOk(json) || !Array.isArray(json.daily) || !json.daily[0]) return null;
  const d = json.daily[0];
  return { max: toNum(d.tempMax), min: toNum(d.tempMin) };
}

// /v7/warning/now → [{ id, title, level, typeName, text }]；无预警/失败返回 []
function parseWarnings(json) {
  if (!qwOk(json) || !Array.isArray(json.warning)) return [];
  return json.warning
    .filter(w => w && typeof w === 'object')
    .map(w => ({
      id: w.id != null ? String(w.id) : '',
      title: w.title ? String(w.title) : '',
      level: w.level ? String(w.level) : '',
      typeName: w.typeName ? String(w.typeName) : '',
      text: w.text ? String(w.text) : ''
    }))
    .filter(w => w.id || w.title);
}

// /v7/air/now → { aqi, category, primary }；结构不符返回 null
function parseAir(json) {
  if (!qwOk(json) || !json.now) return null;
  const n = json.now;
  return {
    aqi: toNum(n.aqi),
    category: n.category ? String(n.category) : '',
    primary: n.primary ? String(n.primary) : ''
  };
}

// 合并四路解析结果；实时天气必须成功，其余可缺省（海外/无预警城市优雅降级）
function buildCurrent(nowJson, dailyJson, warnJson, airJson) {
  const now = parseNow(nowJson);
  if (!now) return null;
  const daily = parseDaily(dailyJson);
  const warnings = parseWarnings(warnJson);
  const air = parseAir(airJson);
  return {
    ...now,
    max: daily ? daily.max : null,
    min: daily ? daily.min : null,
    aqi: air ? air.aqi : null,
    category: air ? air.category : '',
    primary: air ? air.primary : '',
    warnings
  };
}

// —— 城市写法 ——
// LocationID：纯数字 ≥6 位（中国 101010100 式）或全大写字母数字 ≥8 位（海外 WMIBW3XH5UF6 式）；
// 含逗号 → 经纬度（39.9,116.4）；其余 → 城市名（走 GeoAPI 解析，支持中文/拼音）
function classifyLocation(input) {
  const s = String(input || '').trim();
  if (!s) return 'empty';
  if (/^[0-9]{6,}$/.test(s) || /^[A-Z0-9]{8,}$/.test(s)) return 'id';
  if (s.includes(',')) return 'coord';
  return 'name';
}

// API Host 归一：剥协议/路径/空白（控制台复制的形如 abc.def.qweatherapi.com）
function normalizeHost(host) {
  return String(host || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}

// 解析城市 → { location: LocationID, name: 展示名 }。
// LocationID 直通不请求网络；城市名/经纬度走 GeoAPI（结果缓存到状态文件，仅配置变更时调用）。
// 上级地区（adm）两级解析：先走 QWeather adm 参数严格过滤（省级/市级消歧，同名城市首选）；
// 区县名不被 adm 参数接受（实测返回 HTTP 400），改走「市 区县」复合名查询兜底（如 "shanghai baoshan"）。
async function resolveLocation({ city, adm = '', apiKey, apiHost, fetchFn = fetchQw }) {
  const kind = classifyLocation(city);
  if (kind === 'empty') throw new Error('未填写城市');
  const trimmed = String(city).trim();
  if (kind === 'id') return { location: trimmed, name: '' };
  const admTrim = String(adm || '').trim();
  let json = null;
  if (kind === 'name' && admTrim) {
    try {
      json = await fetchFn(apiHost, '/geo/v2/city/lookup', { location: trimmed, adm: admTrim, range: 'cn', number: '10', lang: 'zh' }, apiKey);
    } catch { json = null; }
    if (!json || !qwOk(json) || !Array.isArray(json.location) || !json.location.length) json = null;
  }
  if (!json) {
    const params = { location: (kind === 'name' && admTrim) ? trimmed + ' ' + admTrim : trimmed, range: 'cn', number: '10', lang: 'zh' };
    json = await fetchFn(apiHost, '/geo/v2/city/lookup', params, apiKey);
  }
  const locs = (json && qwOk(json) && Array.isArray(json.location)) ? json.location : [];
  if (!locs.length) throw new Error('城市解析失败：' + trimmed + (admTrim ? '（' + admTrim + '）' : ''));
  const best = locs[0];
  const name = [best.adm1, best.adm2, best.name].filter(Boolean).join(' ');
  return { location: best.id, name: name || best.name || '' };
}

// —— 网络（HTTP 错误抛异常；业务 code 由调用方按需判断）——
async function fetchQw(apiHost, qwPath, params, apiKey) {
  const host = normalizeHost(apiHost);
  if (!host) throw new Error('API Host 为空');
  const url = 'https://' + host + qwPath + '?' + new URLSearchParams(params).toString();
  const headers = {};
  if (apiKey) headers['X-QW-Api-Key'] = apiKey;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!res.ok) {
    const err = new Error('HTTP ' + res.status);
    err.status = res.status;
    throw err;
  }
  return await res.json();
}

// 容错变体：失败返回 null（预警/空气对非中国城市可能 404，不应拖垮整轮）
async function fetchQwSafe(apiHost, qwPath, params, apiKey, warn) {
  try { return await fetchQw(apiHost, qwPath, params, apiKey); }
  catch (e) {
    if (warn) warn(qwPath + ' 请求失败（已跳过）: ' + (e.message || e));
    return null;
  }
}

// 四路并行拉取 → 合并后的 current；实时天气失败返回 null
async function fetchAll(apiHost, location, apiKey, warn) {
  const base = { location, lang: 'zh' };
  const [nowJ, dailyJ, warnJ, airJ] = await Promise.all([
    fetchQw(apiHost, '/v7/weather/now', base, apiKey),
    fetchQwSafe(apiHost, '/v7/weather/3d', base, apiKey, warn),
    fetchQwSafe(apiHost, '/v7/warning/now', base, apiKey, warn),
    fetchQwSafe(apiHost, '/v7/air/now', base, apiKey, warn)
  ]);
  return buildCurrent(nowJ, dailyJ, warnJ, airJ);
}

// —— 触发判定（纯函数）——
// state: { weather, temp, lastBriefingDate, lastHeatFreeze, lastAqi, warningSeen[], warningActive[], last }
// current: { text, temp, feelsLike, humidity, windSpeed, precip, max, min, aqi, category, primary, warnings[] }
// 返回 { letters, next }；letters 每封 { severity, title, description, sound:'auto' }
function evaluate(state, current, now, cfg) {
  if (!cfg.enabled) return { letters: [], next: { ...state } };
  const letters = [];
  const next = {
    ...state,
    warningSeen: [...(state.warningSeen || [])],
    warningActive: []
  };
  const tempTxt = current.temp != null ? `（当前 ${current.temp}°C）` : '';
  // 1. 天气状况变化（QWeather text 已是中文：晴/多云/小雨/暴雨…）
  if (cfg.notifyConditionChange && state.weather && current.text && current.text !== state.weather) {
    letters.push({ severity: cfg.conditionChangeSeverity, title: '天气变化', description: `${state.weather} → ${current.text}${tempTxt}`, sound: 'auto' });
  }
  if (current.text) next.weather = current.text;
  // 2. 气温骤变
  if (cfg.notifyTempSwing && state.temp !== null && current.temp !== null) {
    const d = current.temp - state.temp;
    if (Math.abs(d) >= cfg.tempSwingThreshold) {
      letters.push({
        severity: cfg.tempSwingSeverity,
        title: `气温骤${d > 0 ? '升' : '降'}`,
        description: `较上次检测${d > 0 ? '上升' : '下降'} ${Math.abs(d).toFixed(1)}°C（当前 ${current.temp}°C）`,
        sound: 'auto'
      });
    }
  }
  if (current.temp !== null) next.temp = current.temp;
  // 3. 每日简报（本地日期防重；附空气质量与生效预警数）
  const today = fmtDate(now);
  if (cfg.notifyDailyBriefing && today !== state.lastBriefingDate && now.getHours() >= cfg.briefingHour) {
    const parts = [current.text || '未知'];
    if (current.max != null) parts.push(`最高 ${current.max}°C`);
    if (current.min != null) parts.push(`最低 ${current.min}°C`);
    if (current.aqi != null) parts.push(`AQI ${current.aqi}（${current.category || '--'}）`);
    if (current.warnings.length > 0) parts.push(`预警 ${current.warnings.length} 条`);
    letters.push({ severity: cfg.briefingSeverity, title: '今日天气', description: parts.join('，'), sound: 'auto' });
    next.lastBriefingDate = today;
  }
  // 4. 气象台预警（按预警 id 去重，重启不重复；红/橙/黄/蓝自动映射紧急度）
  for (const w of current.warnings) {
    if (w.id) next.warningActive.push(w.id);
    if (!cfg.notifyWarning) continue;
    if (w.id && !next.warningSeen.includes(w.id)) {
      letters.push({
        severity: warningSeverityOf(w, cfg),
        title: w.title || `${w.typeName || '天气'}${w.level || ''}预警`,
        description: w.text ? trimText(w.text, 150) : '气象台发布天气预警，请注意防范',
        sound: 'auto'
      });
      next.warningSeen.push(w.id);
    }
  }
  if (next.warningSeen.length > 100) next.warningSeen = next.warningSeen.slice(-100);
  // 5. 高温 / 严寒（防刷 latch：触发一次，恢复常态才重置）
  if (cfg.notifyHeatFreeze && current.temp !== null) {
    const hot = current.temp >= cfg.heatThreshold;
    const cold = current.temp <= cfg.freezeThreshold;
    if ((hot || cold) && !state.lastHeatFreeze) {
      letters.push({
        severity: cfg.heatFreezeSeverity,
        title: hot ? '高温预警' : '严寒预警',
        description: `当前 ${current.temp}°C（阈值 ${hot ? cfg.heatThreshold : cfg.freezeThreshold}°C）`,
        sound: 'auto'
      });
    }
    next.lastHeatFreeze = hot || cold;
  }
  // 6. 空气质量超标（防刷 latch）
  if (cfg.notifyAqi && current.aqi !== null) {
    const bad = current.aqi >= cfg.aqiThreshold;
    if (bad && !state.lastAqi) {
      letters.push({
        severity: cfg.aqiSeverity,
        title: '空气质量超标',
        description: `AQI ${current.aqi}（${current.category || '--'}）${current.primary ? '，首要污染物 ' + current.primary : ''}（阈值 ${cfg.aqiThreshold}）`,
        sound: 'auto'
      });
    }
    next.lastAqi = bad;
  }
  next.last = current;
  return { letters, next };
}

function fmtDate(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// —— 与 config.json 同目录（%APPDATA%\rimletter）；不用 electron（纯 Node）——
function userDataDir() {
  return process.env.APPDATA ? path.join(process.env.APPDATA, 'rimletter') : path.join(os.homedir(), '.rimletter');
}
function stateFile() {
  return path.join(userDataDir(), 'plugin-weather-plus.json');
}
// 插件是否在 config.json 的 plugins.disabled 中（禁用后 tick 自检 → clearInterval 自退）
function isPluginDisabled(pluginName) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(userDataDir(), 'config.json'), 'utf-8'));
    return !!((cfg.plugins && cfg.plugins.disabled) || []).includes(pluginName);
  } catch { return false; }
}

module.exports = async ({ api, logger }) => {
  const fields = [
    { key: 'enabled', label: '启用插件', type: 'bool', default: true },
    { key: 'apiKey', label: 'API Key（和风天气，免费）', type: 'text', default: '' },
    { key: 'apiHost', label: 'API Host', type: 'text', default: '', placeholder: '控制台 → 设置 → API Host，如 abc.def.qweatherapi.com' },
    { key: 'city', label: '城市（名称 / LocationID / 经纬度）', type: 'text', default: '' },
    { key: 'adm', label: '上级地区（可选，省/市/区县名）', type: 'text', default: '', placeholder: '同名城市消歧填省/市（如 江苏），要区县天气直接填区县（如 宝山）' },
    { key: 'checkIntervalMinutes', label: '轮询间隔（分钟）', type: 'slider', default: 30, min: 15, max: 180, step: 5, unit: '分钟' },
    { key: 'notifyConditionChange', label: '天气状况变化来信', type: 'bool', default: true },
    { key: 'conditionChangeSeverity', label: '状况信紧急度', type: 'select', options: SEVERITIES, default: 'NeutralEvent' },
    { key: 'notifyTempSwing', label: '气温骤变来信', type: 'bool', default: true },
    { key: 'tempSwingThreshold', label: '温差阈值（°C）', type: 'number', default: 5 },
    { key: 'tempSwingSeverity', label: '骤变信紧急度', type: 'select', options: SEVERITIES, default: 'NegativeEvent' },
    { key: 'notifyDailyBriefing', label: '每日天气简报来信', type: 'bool', default: true },
    { key: 'briefingHour', label: '简报时点（时）', type: 'number', default: 7, min: 0, max: 23 },
    { key: 'briefingSeverity', label: '简报信紧急度', type: 'select', options: SEVERITIES, default: 'NeutralEvent' },
    { key: 'notifyWarning', label: '气象台预警来信', type: 'bool', default: true },
    { key: 'warningSeverity', label: '预警信紧急度（无颜色时）', type: 'select', options: SEVERITIES, default: 'ThreatBig' },
    { key: 'notifyHeatFreeze', label: '高温 / 严寒来信', type: 'bool', default: true },
    { key: 'heatThreshold', label: '高温阈值（°C）', type: 'number', default: 35 },
    { key: 'freezeThreshold', label: '严寒阈值（°C）', type: 'number', default: -5 },
    { key: 'heatFreezeSeverity', label: '高温严寒信紧急度', type: 'select', options: SEVERITIES, default: 'ThreatBig' },
    { key: 'notifyAqi', label: '空气质量超标来信', type: 'bool', default: true },
    { key: 'aqiThreshold', label: 'AQI 阈值', type: 'number', default: 150, min: 50, max: 500 },
    { key: 'aqiSeverity', label: '空气信紧急度', type: 'select', options: SEVERITIES, default: 'NegativeEvent' }
  ];
  if (api.registerAction) fields.push({ key: 'test', label: '测试天气连接', type: 'button', buttonText: '测试' });
  api.registerConfig({ title: '天气 Plus（和风天气）', fields });

  if (api.registerAction) {
    api.registerAction('test', async () => {
      const cfg = api.getConfig();
      if (!cfg.apiKey) return '缺少 API Key：请先填写（和风天气控制台免费获取）';
      if (!normalizeHost(cfg.apiHost)) return '缺少 API Host：请填写控制台 → 设置 → API Host（形如 abc.def.qweatherapi.com）';
      if (!cfg.city) return '未填写城市：填城市名（如 北京）/ LocationID / 经纬度';
      try {
        const loc = await resolveLocation({ city: cfg.city, adm: cfg.adm, apiKey: cfg.apiKey, apiHost: cfg.apiHost });
        const current = await fetchAll(cfg.apiHost, loc.location, cfg.apiKey, m => logger.warn(m));
        if (!current) return '数据解析失败：请检查 API Key / API Host 是否正确';
        const parts = ['已解析到 ' + (loc.name || loc.location)];
        if (current.temp != null) parts.push(current.text + ' ' + current.temp + '°C（体感 ' + current.feelsLike + '°C）');
        if (current.aqi != null) parts.push('AQI ' + current.aqi + '（' + (current.category || '--') + '）');
        parts.push('预警 ' + current.warnings.length + ' 条');
        return parts.join(' | ');
      } catch (e) {
        return '请求失败：' + (e.message || e) + '（请检查 API Key / API Host / 城市 / 上级地区是否正确）';
      }
    });
  }

  const cfgRef = { current: api.getConfig() };
  api.on('config', next => { cfgRef.current = next; reschedule(); });

  const pluginName = path.basename(__filename, '.js');
  // 全局注册表：重载时清理旧定时器（api.setInterval 重载不清除，防止双定时器/泄漏）；状态跨重载保留
  const reg = global.__rimletterWeatherPlus || (global.__rimletterWeatherPlus = {
    timer: null,
    locationCache: null,
    lastName: '',
    configWarned: false,
    state: {
      weather: '', temp: null, lastBriefingDate: '', lastHeatFreeze: false, lastAqi: false,
      warningSeen: [], warningActive: [], last: null
    }
  });
  if (reg.timer) { clearInterval(reg.timer); reg.timer = null; }
  // 载入持久化：LocationID 缓存（重启免 GeoAPI）+ 已通知预警 id（重启不重复预警）
  try {
    const saved = JSON.parse(fs.readFileSync(stateFile(), 'utf-8'));
    if (saved && saved.locationCache) reg.locationCache = saved.locationCache;
    if (saved && Array.isArray(saved.warningSeen)) reg.state.warningSeen = saved.warningSeen;
  } catch { /* 无状态文件（首次运行） */ }

  function saveState() {
    try {
      fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
      fs.writeFileSync(stateFile(), JSON.stringify({ locationCache: reg.locationCache, warningSeen: reg.state.warningSeen }), 'utf-8');
    } catch { /* 写失败不致命 */ }
  }

  // 配置类错误（缺 Key/Host、鉴权失败）只提醒一次，避免每轮刷屏
  function notifyConfigError(msg) {
    if (reg.configWarned) return;
    reg.configWarned = true;
    api.letter({ severity: 'NeutralEvent', title: '天气 Plus 配置错误', description: msg + '，请在 设置 → 插件管理 → 天气 Plus 中检查', sound: 'auto' });
  }

  // 城市 → LocationID（GeoAPI 结果缓存，仅城市/省级配置变更时重新解析）
  async function getLocation(cfg) {
    const cache = reg.locationCache;
    if (cache && cache.city === cfg.city && (cache.adm || '') === (cfg.adm || '')) return cache;
    const resolved = await resolveLocation({ city: cfg.city, adm: cfg.adm, apiKey: cfg.apiKey, apiHost: cfg.apiHost });
    reg.locationCache = { city: cfg.city, adm: cfg.adm || '', location: resolved.location, name: resolved.name };
    saveState();
    return reg.locationCache;
  }

  async function tick() {
    if (isPluginDisabled(pluginName)) {
      if (reg.timer) { clearInterval(reg.timer); reg.timer = null; }
      return;
    }
    const cfg = cfgRef.current;
    if (!cfg.enabled) return;
    const missing = [];
    if (!cfg.apiKey) missing.push('API Key');
    if (!normalizeHost(cfg.apiHost)) missing.push('API Host');
    if (missing.length) {
      logger.warn('未配置 ' + missing.join('、') + '，跳过轮询');
      notifyConfigError('未配置 ' + missing.join('、'));
      return;
    }
    if (!cfg.city) return;
    let loc;
    try { loc = await getLocation(cfg); }
    catch (e) { logger.warn('城市解析失败: ' + (e.message || e)); return; }
    let current;
    try {
      current = await fetchAll(cfg.apiHost, loc.location, cfg.apiKey, m => logger.warn(m));
    } catch (e) {
      logger.warn('天气请求失败: ' + (e.message || e));
      const code = (e && (e.code || e.status)) || '';
      if (code === '401' || code === '403') notifyConfigError('API Key 无效或无权访问（' + code + '）');
      return;
    }
    if (!current) { logger.warn('天气数据解析失败（业务码非 200）'); return; }
    if (loc.name && loc.name !== reg.lastName) {
      reg.lastName = loc.name;
      logger.info('天气已解析到：' + loc.name);
    }
    const { letters, next } = evaluate(reg.state, current, new Date(), cfg);
    reg.state = next;
    saveState();
    for (const l of letters) api.letter(l);
  }

  function reschedule() {
    if (reg.timer) { clearInterval(reg.timer); reg.timer = null; }
    const cfg = cfgRef.current;
    if (!cfg.enabled || !cfg.city) return;
    // 兜底：config.json 手改出非法间隔时回退 30 分钟，避免 NaN/0 → 疯狂轮询
    const intervalMs = cfg.checkIntervalMinutes * 60 * 1000;
    const safeMs = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : 30 * 60 * 1000;
    reg.timer = api.setInterval(tick, safeMs);
    tick(); // 立即跑一轮（建基线）
  }

  // 传感器：读数来自最近一次轮询缓存（读传感器不额外请求 API，避免规则轮询打爆免费配额）
  api.registerSensor('weather-plus', async () => {
    const s = reg.state.last;
    if (!s) return {};
    const out = {};
    for (const k of ['temp', 'feelsLike', 'humidity', 'windSpeed', 'precip', 'aqi']) {
      if (s[k] !== null && s[k] !== undefined) out[k] = s[k];
    }
    out.warningCount = (s.warnings || []).length;
    return out;
  });

  reschedule();
  const missing = [];
  if (!cfgRef.current.apiKey) missing.push('API Key');
  if (!normalizeHost(cfgRef.current.apiHost)) missing.push('API Host');
  logger.info(missing.length
    ? '天气 Plus 已加载，待配置 ' + missing.join('、') + '（设置 → 插件管理 → 天气 Plus）'
    : '天气 Plus 已加载，城市=' + (cfgRef.current.city || '未设置'));
};

module.exports._test = {
  toNum, qwOk, trimText, parseNow, parseDaily, parseWarnings, parseAir, buildCurrent,
  classifyLocation, normalizeHost, resolveLocation, fetchQw, fetchQwSafe, fetchAll,
  warningSeverityOf, evaluate, fmtDate, isPluginDisabled, userDataDir
};
