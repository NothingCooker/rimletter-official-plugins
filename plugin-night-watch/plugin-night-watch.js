// plugin-night-watch.js — 深夜提醒（RimLetter）
// 每晚固定时点来一封「夜深了」红信；lastSentDate 持久化到状态文件避免重启补发。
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
const TICK_MS = 30 * 1000;

function userDataDir() {
  return process.env.APPDATA ? path.join(process.env.APPDATA, 'rimletter') : path.join(os.homedir(), '.rimletter');
}
function stateFilePath() { return path.join(userDataDir(), 'plugin-night-watch.json'); }

function fmtDate(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function fmtHM(d) {
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
function isRemindTime(now, cfg) {
  return now.getHours() === cfg.remindHour && now.getMinutes() === cfg.remindMinute;
}
function shouldSend(state, now, cfg) {
  if (!cfg.enabled) return false;
  if (!isRemindTime(now, cfg)) return false;
  return state.lastSentDate !== fmtDate(now);
}

// lastSentDate 状态文件读写（重启防补发）
function loadState() {
  try { return JSON.parse(fs.readFileSync(stateFilePath(), 'utf-8')); }
  catch { return {}; }
}
function saveState(state) {
  try {
    fs.mkdirSync(path.dirname(stateFilePath()), { recursive: true });
    fs.writeFileSync(stateFilePath(), JSON.stringify(state, null, 2));
  } catch { /* 写失败忽略，下次再试 */ }
}

// 插件是否在 config.json 的 plugins.disabled 中（禁用后 tick 自检 → clearInterval 自退）
function isPluginDisabled(pluginName) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(userDataDir(), 'config.json'), 'utf-8'));
    return !!((cfg.plugins && cfg.plugins.disabled) || []).includes(pluginName);
  } catch { return false; }
}

module.exports = async ({ api, logger }) => {
  api.registerConfig({
    title: '深夜提醒',
    fields: [
      { key: 'enabled', label: '启用插件', type: 'bool', default: true },
      { key: 'remindHour', label: '提醒时点（时）', type: 'number', default: 23, min: 0, max: 23 },
      { key: 'remindMinute', label: '提醒时点（分）', type: 'number', default: 30, min: 0, max: 59 },
      { key: 'severity', label: '信紧急度', type: 'select', options: SEVERITIES, default: 'ThreatBig' },
      { key: 'message', label: '信文案', type: 'text', default: '夜深了，殖民者需要休息' }
    ]
  });

  const cfgRef = { current: api.getConfig() };
  api.on('config', next => { cfgRef.current = next; reschedule(); });

  const pluginName = path.basename(__filename, '.js');
  // 全局注册表：重载时清理旧定时器；状态文件与内存双保险
  const reg = global.__rimletterNightWatch || (global.__rimletterNightWatch = { timer: null, state: null });
  if (reg.timer) { clearInterval(reg.timer); reg.timer = null; }
  if (!reg.state) {
    const s = loadState();
    reg.state = (s && typeof s === 'object' && !Array.isArray(s)) ? s : {}; // 状态文件为合法 JSON 但非对象时兜底
  }

  function tick() {
    if (isPluginDisabled(pluginName)) {
      if (reg.timer) { clearInterval(reg.timer); reg.timer = null; }
      return;
    }
    const cfg = cfgRef.current;
    const now = new Date();
    if (!shouldSend(reg.state, now, cfg)) return;
    reg.state.lastSentDate = fmtDate(now);
    saveState(reg.state);
    api.letter({ severity: cfg.severity, title: '夜深了', description: `${cfg.message}（现在是 ${fmtHM(now)}）`, sound: 'auto' });
  }

  // 关闭时不启动定时器；配置变更（含重新启用）时重建
  function reschedule() {
    if (reg.timer) { clearInterval(reg.timer); reg.timer = null; }
    if (!cfgRef.current.enabled) return;
    reg.timer = api.setInterval(tick, TICK_MS);
  }

  reschedule();
  const hm = String(cfgRef.current.remindHour).padStart(2, '0') + ':' + String(cfgRef.current.remindMinute).padStart(2, '0');
  logger.info(cfgRef.current.enabled
    ? '深夜提醒已启动，每晚 ' + hm + ' 来信'
    : '深夜提醒已加载，未启用（在 设置→插件管理 开启后生效）');
};

module.exports._test = { fmtDate, fmtHM, isRemindTime, shouldSend, loadState, saveState, isPluginDisabled };
