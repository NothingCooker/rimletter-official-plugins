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

// 供单测导出（实现过程中逐步填充）
module.exports._test = { summarize, normalizeEndpoint, mapFrame, isDoneTurnEnd, dispatch, DEFAULT_PORT };
