// plugin-homeassistant.js — Home Assistant 集成（RimLetter 官方插件，测试版）
//
// 功能：
//   1. 接收 HA 通知：HA 侧 rest_command POST 到 RimLetter /letter（配置里「复制 rest_command YAML」生成模板）
//   2. 实体监控：轮询 HA 实体状态，注册成 ha_* 传感器，进 RimLetter 规则引擎告警
//
// 需 RimLetter v0.6.0+（api.host 局域网支持，见设置 → 常规 → API 绑定地址）。
// ⚠ 测试版：功能与边界仍在验证，欢迎反馈 bug：
//   https://github.com/NothingCooker/rimletter-official-plugins/issues
'use strict';

const https = require('node:https');

const STALE_MULTIPLIER = 3;       // 缓存超过 3×刷新间隔视为断连
const ERR_LOG_THROTTLE_MS = 60000; // 同一错误 60s 内最多记一次日志

// 实体 ID → 传感器名后缀：剥离前导 sensor. 域（通用测量域，与 ha_ 前缀冗余），
// 保留其余 [a-z0-9_]、其余转 _，去连续/首尾下划线；binary_sensor. 等语义域保留以区分开关量。
// 'sensor.Living Room Temp' → 'living_room_temp'
// 'binary_sensor.front_door' → 'binary_sensor_front_door'
function sanitize(entityId) {
  return String(entityId || '')
    .toLowerCase()
    .replace(/^sensor\./, '')
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

// HA state 对象 → 数值。on/off → 1/0；数字/数字字符串 → Number；其它（含 unavailable/unknown）→ undefined。
function entityToValue(st) {
  if (!st || typeof st !== 'object') return undefined;
  const s = st.state;
  if (s === 'on') return 1;
  if (s === 'off') return 0;
  if (typeof s === 'number') return Number.isFinite(s) ? s : undefined;
  if (typeof s === 'string') {
    const t = s.trim();
    if (t === '') return undefined;
    const n = Number(t);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

// https 自签场景的 fetch 替代（rejectUnauthorized=false），返回与 fetch 兼容的 { ok, status, json, text }。
function insecureFetch(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: opts.method || 'GET',
      headers: opts.headers || {},
      rejectUnauthorized: false
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({
        ok: res.statusCode >= 200 && res.statusCode < 300,
        status: res.statusCode,
        json: async () => JSON.parse(data),
        text: async () => data
      }));
    });
    req.on('error', reject);
    const abort = () => req.destroy(opts.signal.reason || new Error('aborted'));
    if (opts.signal) opts.signal.addEventListener('abort', abort, { once: true });
    req.setTimeout(10000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

// 决定 fetch 实现：https 且 verifySsl=false → insecureFetch；否则用注入的 fetchImpl（默认全局 fetch）。
function pickFetch(fetchImpl, verifySsl, url) {
  if (verifySsl === false && String(url).startsWith('https:')) return insecureFetch;
  return fetchImpl || globalThis.fetch;
}

// 拉取 HA 全量 states 并按 watchSet 过滤 → { entity_id → stateObj }。失败抛错。
async function fetchHaStates(fetchImpl, { haUrl, token, watchSet }) {
  const base = String(haUrl || '').replace(/\/+$/, '');
  const res = await fetchImpl(base + '/api/states', {
    headers: { Authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(10000)
  });
  if (!res.ok) throw new Error('HA /api/states HTTP ' + res.status);
  const states = await res.json();
  if (!Array.isArray(states)) throw new Error('HA /api/states 响应格式异常');
  const out = {};
  for (const st of states) {
    if (st && typeof st.entity_id === 'string' && watchSet.has(st.entity_id)) out[st.entity_id] = st;
  }
  return out;
}

// 生成 HA 侧 rest_command YAML（粘贴进 configuration.yaml 的 rest_command 段）。
function buildRestCommandYaml({ url, token }) {
  const base = String(url || 'http://127.0.0.1:17301').replace(/\/+$/, '');
  const auth = token ? '"' + token + '"' : '!secret rimletter_token';
  return [
    '# RimLetter 收信 rest_command（HA → RimLetter，测试版）',
    '# 用法：自动化里调用 rest_command.rimletter_notify(title=..., message=..., severity=...)',
    '# severity 取值：ThreatBig / ThreatSmall / NegativeEvent / NeutralEvent / PositiveEvent',
    'rest_command:',
    '  rimletter_notify:',
    '    url: "' + base + '/letter"',
    '    method: POST',
    '    content_type: "application/json"',
    '    headers:',
    '      x-rimletter-token: ' + auth,
    '    payload: >-',
    '      {"severity": "{{ severity | default(\'NeutralEvent\') }}",',
    '       "title": "{{ title }}",',
    '       "description": "{{ message | default(\'\') }}"}'
  ].join('\n');
}

module.exports = async ({ api, logger }) => {
  const fields = [
    { key: 'enabled', label: '启用监控', type: 'bool', default: true },
    { key: 'haUrl', label: 'HA 地址', type: 'text', default: 'http://127.0.0.1:8123' },
    { key: 'token', label: 'HA 长期令牌', type: 'text', default: '' },
    { key: 'watchEntities', label: '监控实体（逗号分隔）', type: 'text', default: '' },
    { key: 'pollIntervalSec', label: '刷新间隔（秒）', type: 'number', default: 15, min: 5, max: 300 },
    { key: 'verifySsl', label: '校验 SSL（自签 https 时关闭）', type: 'bool', default: true },
    { key: 'rimLetterUrl', label: 'RimLetter 推送地址', type: 'text', default: 'http://127.0.0.1:17301' },
    { key: 'rimLetterToken', label: 'RimLetter API token', type: 'text', default: '' },
    { key: 'test_connection', label: '测试 HA 连接', type: 'button', buttonText: '测试连接' },
    { key: 'copy_rest_command', label: '生成 HA rest_command', type: 'button', buttonText: '复制 YAML' }
  ];
  api.registerConfig({ title: 'Home Assistant 集成（测试版）', fields });

  const cfgRef = { current: api.getConfig() };
  const state = { cache: {}, lastPollAt: 0, lastErrAt: 0 };
  api.on('config', next => { cfgRef.current = next; registerSensors(); });

  function watchSetOf(cfg) {
    return new Set((cfg.watchEntities || '').split(',').map(s => s.trim()).filter(Boolean));
  }

  // 惰性限频刷新：read() 触发；pollIntervalSec 内最多拉一次；失败保留旧缓存、节流记日志。
  function refreshIfDue() {
    const cfg = cfgRef.current;
    if (!cfg.enabled) return;
    const watchSet = watchSetOf(cfg);
    if (watchSet.size === 0) return;
    const pollMs = (cfg.pollIntervalSec || 15) * 1000;
    const now = Date.now();
    if (now - state.lastPollAt < pollMs) return;
    state.lastPollAt = now;
    const fetchImpl = pickFetch(globalThis.fetch, cfg.verifySsl, cfg.haUrl);
    fetchHaStates(fetchImpl, { haUrl: cfg.haUrl, token: cfg.token, watchSet })
      .then(map => {
        const t = Date.now();
        for (const [id, st] of Object.entries(map)) {
          const v = entityToValue(st);
          if (v === undefined) delete state.cache[id];
          else state.cache[id] = { value: v, ts: t };
        }
      })
      .catch(e => {
        const now2 = Date.now();
        if (now2 - state.lastErrAt >= ERR_LOG_THROTTLE_MS) {
          state.lastErrAt = now2;
          logger.warn('HA 拉取失败（检查 haUrl/token/连接/证书）: ' + (e && e.message || e));
        }
      });
  }

  // 每个监控实体注册一个 ha_* 传感器（同名替换；重载插件后旧实体传感器自动清除）。
  function registerSensors() {
    const cfg = cfgRef.current;
    const pollMs = (cfg.pollIntervalSec || 15) * 1000;
    for (const entityId of watchSetOf(cfg)) {
      const name = 'ha_' + sanitize(entityId);
      if (!name || name === 'ha_') continue;
      api.registerSensor(name, async () => {
        if (!cfgRef.current.enabled) return { value: undefined };
        refreshIfDue();
        const c = state.cache[entityId];
        const val = (c && Date.now() - c.ts < STALE_MULTIPLIER * pollMs) ? c.value : undefined;
        return { value: val };
      });
    }
  }
  registerSensors();

  if (api.registerAction) {
    api.registerAction('test_connection', async () => {
      const cfg = cfgRef.current;
      const fetchImpl = pickFetch(globalThis.fetch, cfg.verifySsl, cfg.haUrl);
      try {
        const base = String(cfg.haUrl || '').replace(/\/+$/, '');
        const res = await fetchImpl(base + '/api/', { headers: { Authorization: 'Bearer ' + cfg.token }, signal: AbortSignal.timeout(10000) });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const info = await res.json();
        const st = await fetchImpl(base + '/api/states', { headers: { Authorization: 'Bearer ' + cfg.token }, signal: AbortSignal.timeout(10000) });
        if (!st.ok) throw new Error('HTTP ' + st.status);
        const states = await st.json();
        const n = Array.isArray(states) ? states.length : 0;
        return '连接成功：HA ' + (info.version || '?') + '，共 ' + n + ' 个实体';
      } catch (e) {
        return '连接失败：' + (e && e.message || e) + '（检查 haUrl/token）';
      }
    });
    api.registerAction('copy_rest_command', async () => {
      const cfg = cfgRef.current;
      const yaml = buildRestCommandYaml({ url: cfg.rimLetterUrl, token: cfg.rimLetterToken });
      try {
        const { clipboard } = require('electron');
        clipboard.writeText(yaml);
        return '已复制到剪贴板：\n\n' + yaml;
      } catch (e) {
        return '（未能自动复制，请手动复制下方 YAML）\n\n' + yaml;
      }
    });
  }

  logger.info('Home Assistant 集成（测试版）已加载：' + (cfgRef.current.haUrl || '') + '，监控 ' + watchSetOf(cfgRef.current).size + ' 个实体');
};

module.exports._test = { sanitize, entityToValue, pickFetch, fetchHaStates, buildRestCommandYaml, insecureFetch };
