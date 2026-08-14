// plugin-dsh.js — DeepSeek Harness（dsh）对接插件（RimLetter）
// 直连 dsh web 的两条 SSE 事件流（/api/events.mux + /api/events.host），
// 把 授权 / 报错 / 回答完成 三类事件映射成 RimWorld 风格的信。
// 无需钩子、无需监听器：dsh 未运行时自动重连。
'use strict';

const SEVERITIES = [
  { value: 'ThreatBig', label: '重大威胁' },
  { value: 'ThreatSmall', label: '威胁' },
  { value: 'NegativeEvent', label: '负面' },
  { value: 'NeutralEvent', label: '中性' },
  { value: 'PositiveEvent', label: '正面' }
];

const DEFAULT_PORT = 3080;
const RECONNECT_MS = 5000;      // 基础重连间隔
const MAX_RECONNECT_MS = 30000; // 退避封顶

// ---------- 纯函数 ----------

function summarize(text, max = 120) {
  if (!text) return '';
  return String(text).replace(/\s+/g, ' ').trim().slice(0, max);
}

// 归一 dsh 地址；非法 host/port 兜底默认值
function normalizeEndpoint(cfg) {
  const host = (cfg && typeof cfg.host === 'string' && cfg.host.trim())
    ? cfg.host.trim() : '127.0.0.1';
  let port = Number(cfg && cfg.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) port = DEFAULT_PORT;
  return { host, port };
}

// 把 SSE 帧映射成信；cfg 为插件配置（已合并默认值）；frame 为解析后的 {type, method, payload}
function mapFrame(cfg, frame) {
  if (!cfg.enabled) return null;
  const method = frame && frame.method;
  if (method === 'approval/requested') {
    if (!cfg.notifyApproval) return null;
    const p = frame.payload || {};
    const tool = String(p.toolName || '').trim();
    const reason = summarize(p.reason, 60);
    const desc = (tool ? '等待你授权执行工具：' + tool : 'dsh 正在等待你的授权') + (reason ? '（' + reason + '）' : '');
    return { severity: cfg.approvalSeverity, title: 'dsh 需要你的授权', description: desc, sound: 'auto' };
  }
  if (method === 'session/event') {
    const ev = (frame.payload && frame.payload.event) || {};
    if (ev.type !== 'turn/end') return null;
    const reason = ((ev.data || {}).reason) || {};
    if (reason.kind === 'completed') {
      if (!cfg.notifyDone) return null;
      return { severity: cfg.doneSeverity, title: 'dsh 完成回答', description: 'dsh 完成一次回答', sound: 'auto' };
    }
    if (reason.kind === 'error') {
      if (!cfg.notifyError) return null;
      const err = reason.error || {};
      return {
        severity: cfg.errorSeverity,
        title: 'dsh 报错',
        description: summarize(err.message || err.code, 120) || 'dsh 运行出错',
        sound: 'auto'
      };
    }
    return null;
  }
  if (method === 'host/agent-error') {
    if (!cfg.notifyError) return null;
    const p = frame.payload || {};
    return {
      severity: cfg.errorSeverity,
      title: 'dsh 报错',
      description: summarize(p.message, 120) || 'dsh 运行出错',
      sound: 'auto'
    };
  }
  return null;
}

// 是否「完成回答」帧（用于防抖）
function isDoneTurnEnd(frame) {
  if (!frame || frame.method !== 'session/event') return false;
  const ev = (frame.payload && frame.payload.event) || {};
  return ev.type === 'turn/end' && !!(ev.data && ev.data.reason && ev.data.reason.kind === 'completed');
}

// 发信分派：完成信防抖在此做（插件进程常驻内存）；返回是否真的发了信
function dispatch(cfg, api, lastDoneRef, frame) {
  const letter = mapFrame(cfg, frame);
  if (!letter) return false;
  if (isDoneTurnEnd(frame)) {
    const now = Date.now();
    if (now - lastDoneRef.last < cfg.doneDebounceMs) return false;
    lastDoneRef.last = now;
  }
  api.letter(letter);
  return true;
}

function sleep(ms, signal) {
  return new Promise(resolve => {
    if (signal && signal.aborted) { resolve(); return; }
    const onAbort = () => { clearTimeout(t); resolve(); };
    const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    if (signal) signal.addEventListener('abort', onAbort);
  });
}

// ---------- 连接层 ----------

// 单条 SSE 连接循环：连上→逐帧回调→断/错→指数退避重连；stop() 终止
// stopSignal.abort() 会同时中止进行中的 fetch 与 sleep。
function runStream({ name, url, onFrame, logger, stopSignal }) {
  const streamAbort = new AbortController();
  let reader = null;
  const onAbort = () => streamAbort.abort();
  stopSignal.addEventListener('abort', onAbort);

  async function connectOnce() {
    let res;
    try {
      res = await fetch(url, { signal: streamAbort.signal });
    } catch (e) {
      if (streamAbort.signal.aborted) return undefined;
      return '连接失败: ' + (e.message || e);
    }
    if (streamAbort.signal.aborted) {
      try { res.body && res.body.cancel && res.body.cancel().catch(() => {}); } catch { /* 忽略 */ }
      return undefined;
    }
    if (!res.ok || !res.body) return 'HTTP ' + res.status;
    reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx); buf = buf.slice(idx + 1);
          const trimmed = line.replace(/\r$/, '');
          if (!trimmed.startsWith('data:')) continue;
          const data = trimmed.slice(5).trim();
          if (!data) continue;
          let frame;
          try { frame = JSON.parse(data); } catch (e) { logger.warn(name + ' 帧解析失败: ' + e.message); continue; }
          try { onFrame(frame); } catch (e) { logger.warn(name + ' 处理帧出错: ' + (e.message || e)); }
        }
      }
    } catch (e) {
      if (streamAbort.signal.aborted) return undefined;
      return '流中断: ' + (e.message || e);
    } finally {
      const r = reader;
      reader = null;
      if (r) { try { r.cancel().catch(() => {}); } catch { /* 忽略 */ } }
    }
    return null; // 正常结束
  }

  (async function loop() {
    let attempt = 0;
    while (!streamAbort.signal.aborted) {
      const err = await connectOnce();
      if (streamAbort.signal.aborted) break;
      if (!err) attempt = 0; // 曾成功连上 → 重置退避
      attempt++;
      const delay = Math.min(RECONNECT_MS * Math.pow(2, attempt - 1), MAX_RECONNECT_MS);
      if (err) logger.warn(name + ' ' + err + '，' + delay + 'ms 后重连');
      else logger.info(name + ' 连接结束，' + delay + 'ms 后重连');
      await sleep(delay, streamAbort.signal);
    }
  })();

  return function stop() {
    streamAbort.abort();
    if (reader) { try { reader.cancel().catch(() => {}); } catch { /* 忽略 */ } }
    stopSignal.removeEventListener('abort', onAbort);
  };
}

// ---------- 插件模式 ----------

module.exports = async ({ api, logger }) => {
  api.registerConfig({
    title: 'DeepSeek Harness 对接',
    fields: [
      { key: 'enabled', label: '启用插件', type: 'bool', default: true },
      { key: 'host', label: 'dsh 地址', type: 'text', default: '127.0.0.1' },
      { key: 'port', label: 'dsh 端口', type: 'number', default: DEFAULT_PORT },
      { key: 'notifyApproval', label: '授权时发信', type: 'bool', default: true },
      { key: 'notifyDone', label: '回答完成发信', type: 'bool', default: true },
      { key: 'notifyError', label: '报错时发信', type: 'bool', default: true },
      { key: 'approvalSeverity', label: '授权信紧急度', type: 'select', options: SEVERITIES, default: 'ThreatSmall' },
      { key: 'doneSeverity', label: '完成信紧急度', type: 'select', options: SEVERITIES, default: 'PositiveEvent' },
      { key: 'errorSeverity', label: '报错信紧急度', type: 'select', options: SEVERITIES, default: 'NegativeEvent' },
      { key: 'doneDebounceMs', label: '完成信最小间隔', type: 'slider', default: 8000, min: 0, max: 60000, step: 1000, unit: '毫秒' }
    ]
  });

  const cfgRef = { current: api.getConfig() };
  api.on('config', next => { cfgRef.current = next; restart(); });

  const lastDoneRef = { last: 0 };
  const reg = global.__rimletterDsh || (global.__rimletterDsh = { stop: null });

  function restart() {
    const old = reg.stop;
    if (old) { try { old(); } catch { /* 忽略 */ } }
    reg.stop = null;
    if (!cfgRef.current.enabled) { logger.info('插件已禁用，停止连接'); return; }
    const { host, port } = normalizeEndpoint(cfgRef.current);
    const base = 'http://' + host + ':' + port;
    const stopSignal = new AbortController();
    const onFrame = frame => dispatch(cfgRef.current, api, lastDoneRef, frame);
    const stopMux = runStream({ name: 'mux', url: base + '/api/events.mux', onFrame, logger, stopSignal: stopSignal.signal });
    const stopHost = runStream({ name: 'host', url: base + '/api/events.host', onFrame, logger, stopSignal: stopSignal.signal });
    reg.stop = () => { stopSignal.abort(); stopMux(); stopHost(); };
    logger.info('dsh SSE 连接已启动 base=' + base);
  }

  restart();
};

// 供单测导出
module.exports._test = { summarize, normalizeEndpoint, mapFrame, isDoneTurnEnd, dispatch, runStream, DEFAULT_PORT };
