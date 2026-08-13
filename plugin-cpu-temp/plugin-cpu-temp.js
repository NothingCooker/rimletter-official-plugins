// plugin-cpu-temp.js — CPU 温度信（RimLetter 官方插件）
// 轮询 LibreHardwareMonitor 的本地 Web API（http://127.0.0.1:{port}/data.json），
// CPU 封装温度 / 最高核心温度过高来信。
// 需 RimLetter v0.3.1+（插件传感器链路修复所在版本）；需运行 LibreHardwareMonitor。
'use strict';

const SEVERITIES = [
  { value: 'ThreatBig', label: '重大威胁' },
  { value: 'ThreatSmall', label: '威胁' },
  { value: 'NegativeEvent', label: '负面' },
  { value: 'NeutralEvent', label: '中性' },
  { value: 'PositiveEvent', label: '正面' }
];

// 数值容错：数字直接返回；字符串剥单位、兼容逗号/点小数点（LHM 按系统区域格式化）。
function toNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const m = v.replace(/[^\d.,-]/g, '').match(/-?\d+[.,]?\d*/);
  if (!m) return null;
  const n = Number(m[0].replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

// 遍历 LHM data.json 的 Children 树，收集 CPU 硬件节点的温度传感器。
// data.json 结构（LHM HttpServer.cs 源码确认）：
//   根 { Text:"Sensor", Children:[ 电脑节点 ] } → 电脑节点.Children → 硬件节点 → 类型分组 → 传感器节点
//   CPU 硬件节点 ImageURL === "images_icon/cpu.png"；温度传感器 Type === "Temperature"，RawValue 为干净的数值。
// 返回 { temps:[{name,value}], coreTemps:[number], pkg:number|null }。
function collectCpuTempSensors(json) {
  const root = (json && Array.isArray(json.Children)) ? json.Children : (Array.isArray(json) ? json : []);
  const temps = [];
  const coreTemps = [];
  let pkg = null;
  function collectTemps(nodes) {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      collectTemps(node.Children);
      if (node.Type === 'Temperature') {
        const v = toNum(node.RawValue != null ? node.RawValue : node.Value);
        if (v === null) continue;
        const name = String(node.Text || '');
        temps.push({ name, value: v });
        if (/^Core\s*#/i.test(name)) coreTemps.push(v);
        if (!pkg && (/Package/i.test(name) || /Tctl/i.test(name) || /Tdie/i.test(name))) pkg = v;
      }
    }
  }
  function walk(nodes) {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      const isCpu = typeof node.ImageURL === 'string' && node.ImageURL.indexOf('cpu') !== -1;
      if (isCpu) { collectTemps(node.Children); continue; } // CPU 硬件下无嵌套硬件，收完即止
      walk(node.Children);
    }
  }
  walk(root);
  return { temps, coreTemps, pkg };
}

// → { temp, maxCore, cores }；找不到 CPU 温度返回 null。
function parseLhm(json) {
  const { temps, coreTemps, pkg } = collectCpuTempSensors(json);
  if (temps.length === 0) return null;
  const temp = pkg !== null ? pkg : temps[0].value;
  const maxCore = coreTemps.length ? Math.max(...coreTemps) : undefined;
  return { temp, maxCore, cores: coreTemps, count: temps.length };
}

async function fetchLhm(port) {
  const url = 'http://127.0.0.1:' + port + '/data.json';
  const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return await res.json();
}

module.exports = async ({ api, logger }) => {
  const fields = [
    { key: 'enabled', label: '启用插件', type: 'bool', default: true },
    { key: 'port', label: 'LHM 端口', type: 'number', default: 8085, min: 1, max: 65535 },
    { key: 'notifyTemp', label: 'CPU 封装温度过高来信', type: 'bool', default: true },
    { key: 'tempThreshold', label: '封装温度阈值（°C）', type: 'number', default: 85, min: 40, max: 110 },
    { key: 'tempSeverity', label: '封装温度信紧急度', type: 'select', options: SEVERITIES, default: 'ThreatSmall' },
    { key: 'notifyCore', label: 'CPU 最高核心过高来信', type: 'bool', default: true },
    { key: 'coreThreshold', label: '最高核心阈值（°C）', type: 'number', default: 90, min: 40, max: 110 },
    { key: 'coreSeverity', label: '核心信紧急度', type: 'select', options: SEVERITIES, default: 'ThreatSmall' },
    { key: 'durationSec', label: '持续时长（秒）', type: 'number', default: 5, min: 0, max: 60 },
    { key: 'test', label: '测试读取温度', type: 'button', buttonText: '测试' }
  ];
  api.registerConfig({ title: 'CPU 温度监控', fields });

  if (api.registerAction) {
    api.registerAction('test', async () => {
      const cfg = api.getConfig();
      try {
        const r = parseLhm(await fetchLhm(cfg.port));
        if (!r) return '未找到 CPU 温度传感器：请确认 LibreHardwareMonitor 已运行并勾选 Remote web server（端口 ' + cfg.port + '）';
        return 'LHM 已连接：CPU ' + r.temp + '°C，最高核心 ' + (r.maxCore != null ? r.maxCore + '°C' : '--') + '，共 ' + r.count + ' 个温度传感器';
      } catch (e) {
        return '连接失败：' + (e && e.message || e) + '（请确认 LibreHardwareMonitor 已运行，端口 ' + cfg.port + '）';
      }
    });
  }

  const cfgRef = { current: api.getConfig() };
  api.on('config', next => { cfgRef.current = next; applyRules(); });

  function applyRules() {
    const cfg = cfgRef.current;
    api.registerRule({
      id: 'plugin-cpu-temp-high',
      sensor: 'cpu-temp', metric: 'temp', operator: '>', threshold: cfg.tempThreshold,
      durationMs: (cfg.durationSec || 0) * 1000, severity: cfg.tempSeverity,
      label: 'CPU 温度过高', description: 'CPU 温度已持续 ' + cfg.tempThreshold + '°C 以上', sound: 'auto',
      enabled: !!cfg.enabled && !!cfg.notifyTemp
    });
    api.registerRule({
      id: 'plugin-cpu-temp-core',
      sensor: 'cpu-temp', metric: 'maxCore', operator: '>', threshold: cfg.coreThreshold,
      durationMs: (cfg.durationSec || 0) * 1000, severity: cfg.coreSeverity,
      label: 'CPU 核心过热', description: '最高核心温度已持续 ' + cfg.coreThreshold + '°C 以上', sound: 'auto',
      enabled: !!cfg.enabled && !!cfg.notifyCore
    });
  }
  applyRules();

  let warned = false;
  api.registerSensor('cpu-temp', async () => {
    const cfg = cfgRef.current;
    if (!cfg.enabled) return { temp: undefined, maxCore: undefined, cores: [] };
    try {
      const r = parseLhm(await fetchLhm(cfg.port));
      warned = false;
      if (!r) return { temp: undefined, maxCore: undefined, cores: [] };
      return { temp: r.temp, maxCore: r.maxCore, cores: r.cores };
    } catch (e) {
      if (!warned) { warned = true; logger.warn('CPU 温度读取失败（LibreHardwareMonitor 未运行？）: ' + (e && e.message || e)); }
      return { temp: undefined, maxCore: undefined, cores: [] };
    }
  });

  logger.info('CPU 温度插件已加载（数据源 LibreHardwareMonitor，端口 ' + cfgRef.current.port + '）');
};

module.exports._test = { toNum, collectCpuTempSensors, parseLhm, fetchLhm };
