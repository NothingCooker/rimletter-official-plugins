// plugin-weather.js — 环境事件信（RimLetter）
// 轮询 wttr.in，天气状况变化 / 气温骤变 / 每日简报 / 恶劣天气预警 四类事件来信。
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

// wttr.in weatherDesc（英文）→ RimWorld 风味中文
const WEATHER_MAP = {
  'Sunny': '晴朗',
  'Clear': '晴朗',
  'Sunny with cloudy intervals': '晴间多云',
  'Partly cloudy': '多云',
  'Cloudy': '阴',
  'Overcast': '阴',
  'Mist': '薄雾',
  'Fog': '浓雾',
  'Foggy': '浓雾',
  'Patchy light drizzle': '小雨',
  'Light drizzle': '小雨',
  'Drizzle': '小雨',
  'Patchy light rain': '小雨',
  'Light rain': '小雨',
  'Light rain shower': '小雨',
  'Patchy rain possible': '小雨',
  'Rain': '降雨',
  'Moderate rain': '降雨',
  'Moderate or heavy rain shower': '阵雨',
  'Rain shower': '阵雨',
  'Heavy rain': '暴雨',
  'Heavy rain shower': '暴雨',
  'Torrential rain shower': '暴雨',
  'Sleet': '雨夹雪',
  'Freezing rain': '冻雨',
  'Light snow': '小雪',
  'Patchy light snow': '小雪',
  'Snow': '降雪',
  'Heavy snow': '大雪',
  'Snow shower': '阵雪',
  'Blizzard': '暴风雪',
  'Thundery outbreaks possible': '雷暴',
  'Thundery outbreaks': '雷暴',
  'Thunderstorm': '雷暴',
  'Patchy light rain with thunder': '雷阵雨',
  'Moderate or heavy rain with thunder': '雷暴雨',
  'Hail': '冰雹'
};
const SEVERE_SET = ['浓雾', '暴雨', '冻雨', '大雪', '暴风雪', '雷暴', '雷暴雨', '冰雹'];

function mapWeather(desc) {
  if (!desc) return '';
  return WEATHER_MAP[desc] || desc;
}
function isSevereWeather(weatherZh) {
  return SEVERE_SET.includes(weatherZh);
}

// 数值字段防御：非有限值返回 null（避免 NaN 漏进信体）
function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// wttr.in j1 JSON → { weather, temp, max, min }；结构不符返回 null
function parseWttr(json) {
  if (!json || !json.current_condition || !json.weather) return null;
  const cur = json.current_condition[0];
  const today = json.weather[0];
  if (!cur || !today) return null;
  const desc = (cur.weatherDesc && cur.weatherDesc[0] && cur.weatherDesc[0].value) || '';
  const temp = cur.temp_C !== undefined ? toNum(cur.temp_C) : null;
  const max = today.maxtempC !== undefined ? toNum(today.maxtempC) : null;
  const min = today.mintempC !== undefined ? toNum(today.mintempC) : null;
  // 实际解析到的位置（nearest_area），用于验证城市名是否正确解析
  const area = json.nearest_area && json.nearest_area[0];
  const location = area
    ? [area.areaName, area.region, area.country].map(x => x && x[0] && x[0].value).filter(Boolean).join(', ')
    : '';
  return { weather: mapWeather(desc), temp, max, min, location };
}

function fmtDate(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// 比对上次状态，生成本轮要发的信（可多封）+ 下一状态；now 为当前 Date
function evaluate(state, current, now, cfg) {
  if (!cfg.enabled) return { letters: [], next: { ...state } };
  const letters = [];
  const next = { ...state };
  const tempTxt = current.temp != null ? `（当前 ${current.temp}°C）` : '';
  // 1. 天气状况变化
  if (cfg.notifyConditionChange && state.weather && current.weather && current.weather !== state.weather) {
    letters.push({ severity: cfg.conditionChangeSeverity, title: '天气变化', description: `${state.weather} → ${current.weather}${tempTxt}`, sound: 'auto' });
  }
  if (current.weather) next.weather = current.weather;
  // 2. 温度骤变
  if (cfg.notifyTempSwing && state.temp !== null && current.temp !== null) {
    const d = current.temp - state.temp;
    if (Math.abs(d) >= cfg.tempSwingThreshold) {
      letters.push({ severity: cfg.tempSwingSeverity, title: `气温骤${d > 0 ? '升' : '降'}`, description: `较上次检测${d > 0 ? '上升' : '下降'} ${Math.abs(d).toFixed(1)}°C（当前 ${current.temp}°C）`, sound: 'auto' });
    }
  }
  if (current.temp !== null) next.temp = current.temp;
  // 3. 每日简报（按本地日期防重）
  const today = fmtDate(now);
  if (cfg.notifyDailyBriefing && today !== state.lastBriefingDate && now.getHours() >= cfg.briefingHour) {
    const maxTxt = current.max != null ? `${current.max}°C` : '--';
    const minTxt = current.min != null ? `${current.min}°C` : '--';
    letters.push({ severity: cfg.briefingSeverity, title: '今日天气', description: `${current.weather}，${maxTxt} / ${minTxt}`, sound: 'auto' });
    next.lastBriefingDate = today;
  }
  // 4. 恶劣天气预警（防刷：恢复常态才重置）
  if (cfg.notifySevere) {
    const severe = isSevereWeather(current.weather) ||
      (current.temp !== null && current.temp >= cfg.heatThreshold) ||
      (current.temp !== null && current.temp <= cfg.freezeThreshold);
    if (severe && !state.lastSevereNotified) {
      letters.push({ severity: cfg.severeSeverity, title: '恶劣天气来袭', description: `${current.weather}${tempTxt}`, sound: 'auto' });
    }
    next.lastSevereNotified = severe;
  }
  return { letters, next };
}

// 与 config.json 同目录（%APPDATA%\rimletter）；不用 electron（纯 Node）
function userDataDir() {
  return process.env.APPDATA ? path.join(process.env.APPDATA, 'rimletter') : path.join(os.homedir(), '.rimletter');
}
// 插件是否在 config.json 的 plugins.disabled 中（禁用后 tick 自检 → clearInterval 自退）
function isPluginDisabled(pluginName) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(userDataDir(), 'config.json'), 'utf-8'));
    return !!((cfg.plugins && cfg.plugins.disabled) || []).includes(pluginName);
  } catch { return false; }
}

async function fetchWttr(city) {
  const url = 'https://wttr.in/' + encodeURIComponent(city) + '?format=j1';
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return await res.json();
}

module.exports = async ({ api, logger }) => {
  // 配置表单「测试解析位置」按钮：立即查一次天气，显示实际解析到的地点，核对城市写法。
  // registerAction 是较新 RimLetter 的 API——旧版无此 API 时不加按钮字段，保证 v0.2.5 兼容。
  const fields = [
    { key: 'enabled', label: '启用插件', type: 'bool', default: true },
    { key: 'city', label: '城市（名称或坐标）', type: 'text', default: '' },
    { key: 'checkIntervalMinutes', label: '轮询间隔（分钟）', type: 'slider', default: 30, min: 15, max: 180, step: 5, unit: '分钟' },
    { key: 'notifyConditionChange', label: '天气状况变化来信', type: 'bool', default: true },
    { key: 'conditionChangeSeverity', label: '状况信紧急度', type: 'select', options: SEVERITIES, default: 'NeutralEvent' },
    { key: 'notifyTempSwing', label: '气温骤变来信', type: 'bool', default: true },
    { key: 'tempSwingThreshold', label: '温差阈值（°C）', type: 'number', default: 5 },
    { key: 'tempSwingSeverity', label: '骤变信紧急度', type: 'select', options: SEVERITIES, default: 'NegativeEvent' },
    { key: 'notifyDailyBriefing', label: '每日天气简报来信', type: 'bool', default: true },
    { key: 'briefingHour', label: '简报时点（时）', type: 'number', default: 7, min: 0, max: 23 },
    { key: 'briefingSeverity', label: '简报信紧急度', type: 'select', options: SEVERITIES, default: 'NeutralEvent' },
    { key: 'notifySevere', label: '恶劣天气预警来信', type: 'bool', default: true },
    { key: 'heatThreshold', label: '高温预警阈值（°C）', type: 'number', default: 35 },
    { key: 'freezeThreshold', label: '严寒预警阈值（°C）', type: 'number', default: -5 },
    { key: 'severeSeverity', label: '恶劣信紧急度', type: 'select', options: SEVERITIES, default: 'ThreatBig' }
  ];
  if (api.registerAction) fields.push({ key: 'testLocation', label: '测试解析位置', type: 'button', buttonText: '测试' });
  api.registerConfig({ title: '天气环境事件', fields });

  if (api.registerAction) {
    api.registerAction('testLocation', async () => {
      const cfg = api.getConfig();
      if (!cfg.city) return '未填写城市：先在「城市」字段填写（推荐经纬度，如 39.9,116.4）再测试';
      try {
        const current = parseWttr(await fetchWttr(cfg.city));
        if (!current) return '解析失败：请检查城市写法，推荐经纬度（纬度,经度）';
        return '解析到：' + (current.location || '未知位置') + (current.temp != null ? ' | ' + current.weather + ' ' + current.temp + '°C' : '');
      } catch (e) {
        return '请求失败：' + (e.message || e);
      }
    });
  }

  const cfgRef = { current: api.getConfig() };
  api.on('config', next => { cfgRef.current = next; reschedule(); });

  const pluginName = path.basename(__filename, '.js');
  // 全局注册表：重载时清理旧定时器（api.setInterval 重载不清除，防止双定时器/泄漏）；状态跨重载保留
  const reg = global.__rimletterWeather || (global.__rimletterWeather = {
    timer: null,
    lastLocation: '',
    state: { weather: '', temp: null, lastBriefingDate: '', lastSevereNotified: false }
  });
  if (reg.timer) { clearInterval(reg.timer); reg.timer = null; }

  async function tick() {
    if (isPluginDisabled(pluginName)) {
      if (reg.timer) { clearInterval(reg.timer); reg.timer = null; }
      return;
    }
    const cfg = cfgRef.current;
    if (!cfg.enabled || !cfg.city) return;
    let current;
    try { current = parseWttr(await fetchWttr(cfg.city)); }
    catch (e) { logger.warn('天气请求失败: ' + (e.message || e)); return; }
    if (!current) { logger.warn('城市解析失败，请检查城市名/坐标'); return; }
    // 首次或位置变化时打日志，方便核对城市名是否解析正确（中文名易错解到别的国家）
    if (current.location && current.location !== reg.lastLocation) {
      reg.lastLocation = current.location;
      logger.info('天气已解析到：' + current.location);
    }
    const { letters, next } = evaluate(reg.state, current, new Date(), cfg);
    reg.state = next;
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

  reschedule();
  logger.info(cfgRef.current.city
    ? '天气插件已启动，城市=' + cfgRef.current.city
    : '天气插件已加载，未设置城市（在 设置→插件管理 填写后开始轮询）');
};

module.exports._test = { mapWeather, isSevereWeather, parseWttr, evaluate, fmtDate, isPluginDisabled, fetchWttr };
