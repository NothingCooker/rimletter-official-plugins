'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _test } = require('../plugin-dsh.js');

const { summarize, normalizeEndpoint, mapFrame, dispatch, runStream } = _test;

test('summarize: 折叠空白并截断', () => {
  assert.equal(summarize('  a\n  b  c ', 5), 'a b c');
  assert.equal(summarize('hello world', 3), 'hel');
  assert.equal(summarize('', 10), '');
});

test('normalizeEndpoint: 合法值透传', () => {
  assert.deepEqual(normalizeEndpoint({ host: '0.0.0.0', port: 8080 }), { host: '0.0.0.0', port: 8080 });
  assert.deepEqual(normalizeEndpoint({}), { host: '127.0.0.1', port: 3080 });
});

test('normalizeEndpoint: 非法端口/地址兜底', () => {
  assert.equal(normalizeEndpoint({ host: '127.0.0.1', port: 'abc' }).port, 3080);
  assert.equal(normalizeEndpoint({ host: '127.0.0.1', port: 0 }).port, 3080);
  assert.equal(normalizeEndpoint({ host: '127.0.0.1', port: 99999 }).port, 3080);
  assert.equal(normalizeEndpoint({ host: '   ', port: 3080 }).host, '127.0.0.1');
});

const DEFAULT_CFG = {
  enabled: true,
  host: '127.0.0.1',
  port: 3080,
  notifyApproval: true,
  notifyDone: true,
  notifyError: true,
  approvalSeverity: 'ThreatSmall',
  doneSeverity: 'PositiveEvent',
  errorSeverity: 'NegativeEvent',
  doneDebounceMs: 8000
};

const approvalFrame = (toolName = 'bash', reason) => ({
  type: 'server-request', rpcId: 'r1', method: 'approval/requested',
  payload: { sessionId: 's1', approvalId: 'a1', toolName, reason }
});
const doneFrame = () => ({
  type: 'server-request', rpcId: 'r1', method: 'session/event',
  payload: { sessionId: 's1', event: { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } }
});
const errorTurnFrame = (message = ' 5xx\n  from api ', code = 'server_error') => ({
  type: 'server-request', rpcId: 'r1', method: 'session/event',
  payload: { sessionId: 's1', event: { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message, code } } } } }
});
const agentErrorFrame = (message = 'provider 5xx') => ({
  type: 'server-request', rpcId: 'r1', method: 'host/agent-error',
  payload: { sessionId: 's1', message }
});

test('mapFrame: approval/requested → 授权信', () => {
  const l = mapFrame(DEFAULT_CFG, approvalFrame('Bash'));
  assert.equal(l.severity, 'ThreatSmall');
  assert.equal(l.title, 'dsh 需要你的授权');
  assert.match(l.description, /Bash/);
  assert.equal(l.sound, 'auto');
});

test('mapFrame: approval/requested 带 reason → 描述含 reason', () => {
  const l = mapFrame(DEFAULT_CFG, approvalFrame('bash', '高危命令'));
  assert.match(l.description, /高危命令/);
});

test('mapFrame: turn/end completed → 完成信', () => {
  const l = mapFrame(DEFAULT_CFG, doneFrame());
  assert.equal(l.severity, 'PositiveEvent');
  assert.equal(l.title, 'dsh 完成回答');
  assert.equal(l.sound, 'auto');
});

test('mapFrame: turn/end error → 报错信（描述取 message）', () => {
  const l = mapFrame(DEFAULT_CFG, errorTurnFrame());
  assert.equal(l.severity, 'NegativeEvent');
  assert.equal(l.title, 'dsh 报错');
  assert.ok(l.description.startsWith('5xx from api'));
});

test('mapFrame: turn/end error 无 message → 描述取 code', () => {
  const l = mapFrame(DEFAULT_CFG, errorTurnFrame('', 'rate_limit'));
  assert.equal(l.description, 'rate_limit');
});

test('mapFrame: host/agent-error → 报错信', () => {
  const l = mapFrame(DEFAULT_CFG, agentErrorFrame());
  assert.equal(l.severity, 'NegativeEvent');
  assert.equal(l.title, 'dsh 报错');
  assert.match(l.description, /provider 5xx/);
});

test('mapFrame: enabled=false → null', () => {
  assert.equal(mapFrame({ ...DEFAULT_CFG, enabled: false }, approvalFrame()), null);
  assert.equal(mapFrame({ ...DEFAULT_CFG, enabled: false }, doneFrame()), null);
});

test('mapFrame: notifyApproval=false → null', () => {
  assert.equal(mapFrame({ ...DEFAULT_CFG, notifyApproval: false }, approvalFrame()), null);
});

test('mapFrame: notifyDone=false → null', () => {
  assert.equal(mapFrame({ ...DEFAULT_CFG, notifyDone: false }, doneFrame()), null);
});

test('mapFrame: notifyError=false → 报错帧 null', () => {
  assert.equal(mapFrame({ ...DEFAULT_CFG, notifyError: false }, errorTurnFrame()), null);
  assert.equal(mapFrame({ ...DEFAULT_CFG, notifyError: false }, agentErrorFrame()), null);
});

test('mapFrame: turn/end 其他 kind → null', () => {
  for (const kind of ['aborted', 'blocked', 'max-tokens', 'interrupted']) {
    const frame = { ...doneFrame() };
    frame.payload.event.data.reason = { kind };
    assert.equal(mapFrame(DEFAULT_CFG, frame), null, kind);
  }
});

test('mapFrame: 无关帧 → null', () => {
  assert.equal(mapFrame(DEFAULT_CFG, { method: 'session/subscribed', payload: {} }), null);
  assert.equal(mapFrame(DEFAULT_CFG, { method: 'session/event', payload: { event: { type: 'tool/call', data: {} } } }), null);
  assert.equal(mapFrame(DEFAULT_CFG, { method: 'stream/error', payload: { error: {} } }), null);
});

test('dispatch: 正常发信并返回 true', () => {
  const sent = [];
  const ok = dispatch(DEFAULT_CFG, { letter: l => sent.push(l) }, { last: 0 }, approvalFrame());
  assert.equal(ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, 'dsh 需要你的授权');
});

test('dispatch: 完成信在防抖窗口内被跳过', () => {
  const sent = [];
  const last = { last: Date.now() };
  const ok = dispatch(DEFAULT_CFG, { letter: l => sent.push(l) }, last, doneFrame());
  assert.equal(ok, false);
  assert.equal(sent.length, 0);
});

test('dispatch: 完成信防抖后恢复', () => {
  const sent = [];
  const last = { last: Date.now() - 10000 };
  const ok = dispatch(DEFAULT_CFG, { letter: l => sent.push(l) }, last, doneFrame());
  assert.equal(ok, true);
  assert.equal(sent.length, 1);
});

test('dispatch: 报错帧不受完成信防抖影响', () => {
  const sent = [];
  const last = { last: Date.now() };
  const ok = dispatch(DEFAULT_CFG, { letter: l => sent.push(l) }, last, agentErrorFrame());
  assert.equal(ok, true);
  assert.equal(sent.length, 1);
});

// 极简 WebSocket 服务器：完成握手；send() 发文本帧（服务端→客户端，不掩码）；支持多连接（断线重连）
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function createWsServer() {
  return new Promise(resolve => {
    const server = http.createServer();
    let sockRef = null;
    const watchers = [];
    const whenConnected = () => new Promise(r => watchers.push(r));
    server.on('upgrade', (req, socket) => {
      sockRef = socket;
      const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + WS_GUID).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
      );
      const w = watchers.shift();
      if (w) w();
    });
    const send = payload => {
      const buf = Buffer.from(payload);
      const header = buf.length < 126
        ? Buffer.from([0x81, buf.length])
        : Buffer.from([0x81, 126, (buf.length >> 8) & 0xff, buf.length & 0xff]);
      sockRef.write(Buffer.concat([header, buf]));
    };
    // 直接销毁当前 socket：不响应 close 帧时 closeAllConnections 不会关闭 WS 连接，server.close() 会挂起
    const close = () => { if (sockRef) { try { sockRef.destroy(); } catch { /* 忽略 */ } } };
    server.listen(0, '127.0.0.1', () => resolve({ server, send, connected: whenConnected(), whenConnected, close, port: server.address().port }));
  });
}

test('runStream: 读取 WebSocket 帧', async () => {
  const frames = [];
  const { server, send, connected, close, port } = await createWsServer();
  const stopSignal = new AbortController();
  const stop = runStream({
    name: 'test',
    url: 'ws://127.0.0.1:' + port + '/api/events.mux',
    onFrame: f => frames.push(f),
    logger: { warn: () => {}, info: () => {} },
    stopSignal: stopSignal.signal
  });
  await connected;
  send(JSON.stringify({ method: 'approval/requested', payload: { toolName: 'Bash' } }));
  send(JSON.stringify({ method: 'host/agent-error', payload: { message: 'x' } }));
  const waitUntil = Date.now() + 2000;
  while (frames.length < 2 && Date.now() < waitUntil) await new Promise(r => setTimeout(r, 20));
  stop();
  stopSignal.abort();
  close();
  await new Promise(r => server.close(r));
  assert.equal(frames.length, 2);
  assert.equal(frames[0].method, 'approval/requested');
  assert.equal(frames[1].method, 'host/agent-error');
});

async function waitFor(cond, timeout = 2000) {
  const end = Date.now() + timeout;
  while (!cond() && Date.now() < end) await new Promise(r => setTimeout(r, 20));
  assert.ok(cond(), 'condition not met');
}

test('runStream: 断线后自动重连', async () => {
  const frames = [];
  const { server, send, connected, whenConnected, close, port } = await createWsServer();
  const stopSignal = new AbortController();
  const stop = runStream({
    name: 'test',
    url: 'ws://127.0.0.1:' + port + '/api/events.mux',
    onFrame: f => frames.push(f),
    logger: { warn: () => {}, info: () => {} },
    stopSignal: stopSignal.signal,
    reconnectMs: 50,
    maxReconnectMs: 100
  });
  await connected;
  send(JSON.stringify({ method: 'approval/requested', payload: { toolName: 'Bash' } }));
  await waitFor(() => frames.length === 1);
  const c2 = whenConnected(); // 先登记下一次升级，再断开
  close();
  await c2;
  send(JSON.stringify({ method: 'host/agent-error', payload: { message: 'x' } }));
  await waitFor(() => frames.length === 2);
  stop();
  stopSignal.abort();
  close();
  await new Promise(r => server.close(r));
  assert.equal(frames[0].method, 'approval/requested');
  assert.equal(frames[1].method, 'host/agent-error');
});
