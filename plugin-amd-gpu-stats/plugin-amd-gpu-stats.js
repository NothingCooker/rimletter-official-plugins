// plugin-amd-gpu-stats.js — AMD 显卡温度/占用信（RimLetter 官方插件）
// 轮询 LibreHardwareMonitor 的本地 Web API（http://127.0.0.1:{port}/data.json），
// AMD 显卡温度过高 / 占用过高来信。
// 需运行 LibreHardwareMonitor（设置 → Remote web server 勾选，默认端口 8085）。
// 传感器注册名：amd-gpu（{ temp, load }），可被规则下拉/API /state 使用。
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

// 遍历 LHM data.json 的 Children 树，收集 GPU 硬件节点的温度与占用传感器。
// data.json 结构（同官方 cpu-temp 插件）：根 { Text:"Sensor", Children:[ 电脑节点 ] } →
// 电脑节点.Children → 硬件节点（ImageURL 如 images_icon/amd.png / nvidia.png / intel.png）→
// 类型分组（Temperatures/Loads）→ 传感器节点。
// 温度优先取名字含 Core 的（"GPU Core"），否则取第一个；占用取名字含 Core 的 Load。
// 返回 { temp:number|null, load:number|null }。
function collectGpuSensors(json) {
  const root = (json && Array.isArray(json.Children)) ? json.Children : (Array.isArray(json) ? json : []);
  let temp = null;
  let load = null;
  function collect(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.Children)) for (const c of node.Children) collect(c);
    const raw = node.RawValue != null ? node.RawValue : node.Value;
    if (node.Type === 'Temperature') {
      const v = toNum(raw);
      if (v === null) return;
      if (/core/i.test(String(node.Text || ''))) { if (temp === null) temp = v; }
      else if (temp === null) temp = v;
    } else if (node.Type === 'Load' && /core/i.test(String(node.Text || ''))) {
      const v = toNum(raw);
      if (v !== null && load === null) load = v;
    }
  }
  function walk(nodes) {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      walk(node.Children);
      const url = typeof node.ImageURL === 'string' ? node.ImageURL : '';
      const isGpu = /gpu|nvidia|amd|intel/i.test(url);
      if (isGpu) collect(node);
    }
  }
  walk(root);
  return { temp, load };
}

// → { temp, load }；找不到 GPU 传感器返回 null。
function parseLhm(json) {
  const { temp, load } = collectGpuSensors(json);
  if (temp === null && load === null) return null;
  return { temp, load };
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
    { key: 'notifyTemp', label: '显卡温度过高来信', type: 'bool', default: true },
    { key: 'tempThreshold', label: '温度阈值（°C）', type: 'number', default: 85, min: 40, max: 110 },
    { key: 'tempSeverity', label: '温度信紧急度', type: 'select', options: SEVERITIES, default: 'ThreatSmall' },
    { key: 'notifyLoad', label: '显卡占用过高来信', type: 'bool', default: true },
    { key: 'loadThreshold', label: '占用阈值（%）', type: 'number', default: 95, min: 50, max: 100 },
    { key: 'loadSeverity', label: '占用信紧急度', type: 'select', options: SEVERITIES, default: 'ThreatSmall' },
    { key: 'durationSec', label: '持续时长（秒）', type: 'number', default: 5, min: 0, max: 60 },
    { key: 'test', label: '测试读取显卡', type: 'button', buttonText: '测试' }
  ];
  api.registerConfig({ title: 'AMD 显卡监控', fields });

  if (api.registerAction) {
    api.registerAction('test', async () => {
      const cfg = api.getConfig();
      try {
        const r = parseLhm(await fetchLhm(cfg.port));
        if (!r) return '未找到 GPU 传感器：请确认 LibreHardwareMonitor 已运行并勾选 Remote web server（端口 ' + cfg.port + '）';
        return 'LHM 已连接：显卡 ' + (r.temp != null ? r.temp + '°C' : '--') + '，占用 ' + (r.load != null ? r.load + '%' : '--');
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
      id: 'plugin-amd-gpu-temp',
      sensor: 'amd-gpu', metric: 'temp', operator: '>', threshold: cfg.tempThreshold,
      durationMs: (cfg.durationSec || 0) * 1000, severity: cfg.tempSeverity,
      label: 'AMD 显卡过热', description: 'AMD 显卡温度已持续 ' + cfg.tempThreshold + '°C 以上', sound: 'auto',
      enabled: !!cfg.enabled && !!cfg.notifyTemp
    });
    api.registerRule({
      id: 'plugin-amd-gpu-load',
      sensor: 'amd-gpu', metric: 'load', operator: '>', threshold: cfg.loadThreshold,
      durationMs: (cfg.durationSec || 0) * 1000, severity: cfg.loadSeverity,
      label: 'AMD 显卡满载', description: 'AMD 显卡占用已持续 ' + cfg.loadThreshold + '% 以上', sound: 'auto',
      enabled: !!cfg.enabled && !!cfg.notifyLoad
    });
  }
  applyRules();

  let warned = false;
  api.registerSensor('amd-gpu', async () => {
    const cfg = cfgRef.current;
    if (!cfg.enabled) return { temp: undefined, load: undefined };
    try {
      const r = parseLhm(await fetchLhm(cfg.port));
      warned = false;
      if (!r) return { temp: undefined, load: undefined };
      return { temp: r.temp, load: r.load };
    } catch (e) {
      if (!warned) { warned = true; logger.warn('AMD GPU 读取失败（LibreHardwareMonitor 未运行？）: ' + (e && e.message || e)); }
      return { temp: undefined, load: undefined };
    }
  });

  logger.info('AMD 显卡插件已加载（数据源 LibreHardwareMonitor，端口 ' + cfgRef.current.port + '）');
};

module.exports._test = { toNum, collectGpuSensors, parseLhm, fetchLhm };
