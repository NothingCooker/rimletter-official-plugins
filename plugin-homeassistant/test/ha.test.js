'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _test } = require('../plugin-homeassistant.js');
const { sanitize, entityToValue, pickFetch, fetchHaStates, buildRestCommandYaml } = _test;

test('sanitize: 实体 ID → 传感器名后缀', () => {
  assert.equal(sanitize('sensor.living_room_temperature'), 'living_room_temperature');
  assert.equal(sanitize('sensor.Living Room Temp'), 'living_room_temp');
  assert.equal(sanitize('binary_sensor.front_door'), 'binary_sensor_front_door');
  assert.equal(sanitize('Sensor.Temp'), 'temp');       // 大写域也剥离（剥离须在 lowercase 之后）
  assert.equal(sanitize(''), '');
});

test('entityToValue: on/off → 1/0', () => {
  assert.equal(entityToValue({ state: 'on' }), 1);
  assert.equal(entityToValue({ state: 'off' }), 0);
});

test('entityToValue: 数字与数字字符串 → Number', () => {
  assert.equal(entityToValue({ state: 23.5 }), 23.5);
  assert.equal(entityToValue({ state: '23.5' }), 23.5);
  assert.equal(entityToValue({ state: '0' }), 0);
});

test('entityToValue: 非数值状态（unavailable/文本）→ undefined', () => {
  assert.equal(entityToValue({ state: 'unavailable' }), undefined);
  assert.equal(entityToValue({ state: 'heating' }), undefined);
  assert.equal(entityToValue({ state: '' }), undefined);
  assert.equal(entityToValue(null), undefined);
  assert.equal(entityToValue(undefined), undefined);
});

test('buildRestCommandYaml: 生成可粘贴的 rest_command 模板', () => {
  const yaml = buildRestCommandYaml({ url: 'http://192.168.1.100:17301', token: 'abc' });
  assert.match(yaml, /url: "http:\/\/192\.168\.1\.100:17301\/letter"/);
  assert.match(yaml, /x-rimletter-token: "abc"/);
  assert.match(yaml, /rest_command:/);
  assert.match(yaml, /payload: >-/);
});

test('buildRestCommandYaml: token 为空时用 !secret 占位', () => {
  const yaml = buildRestCommandYaml({ url: 'http://127.0.0.1:17301', token: '' });
  assert.match(yaml, /x-rimletter-token: !secret rimletter_token/);
});

test('fetchHaStates: 拉全量并过滤 watchSet', async () => {
  const fake = async () => ({
    ok: true, status: 200,
    json: async () => [
      { entity_id: 'sensor.temperature', state: '23.5' },
      { entity_id: 'binary_sensor.door', state: 'on' },
      { entity_id: 'light.living_room', state: 'unavailable' }
    ]
  });
  const watchSet = new Set(['sensor.temperature', 'binary_sensor.door']);
  const out = await fetchHaStates(fake, { haUrl: 'http://127.0.0.1:8123', token: 't', watchSet });
  assert.ok(out['sensor.temperature']);
  assert.ok(out['binary_sensor.door']);
  assert.ok(!out['light.living_room']);
});

test('fetchHaStates: HTTP 错误抛错', async () => {
  const fake = async () => ({ ok: false, status: 401 });
  await assert.rejects(() => fetchHaStates(fake, { haUrl: 'http://x', token: 't', watchSet: new Set() }));
});

test('fetchHaStates: 非数组响应抛错', async () => {
  const fake = async () => ({ ok: true, status: 200, json: async () => ({}) });
  await assert.rejects(() => fetchHaStates(fake, { haUrl: 'http://x', token: 't', watchSet: new Set() }));
});

test('fetchHaStates: 请求带 Bearer token 头', async () => {
  let captured;
  const fake = async (url, opts) => { captured = opts.headers; return { ok: true, status: 200, json: async () => [] }; };
  await fetchHaStates(fake, { haUrl: 'http://x', token: 'secret', watchSet: new Set() });
  assert.equal(captured.Authorization, 'Bearer secret');
});

test('pickFetch: https + verifySsl=false → insecureFetch；否则用注入实现', () => {
  const fakeFetch = () => {};
  assert.equal(pickFetch(fakeFetch, false, 'https://ha:8123'), _test.insecureFetch);
  assert.equal(pickFetch(fakeFetch, true, 'https://ha:8123'), fakeFetch);
  assert.equal(pickFetch(fakeFetch, false, 'http://ha:8123'), fakeFetch);
});

test('pickFetch: fetchImpl 为空时回退全局 fetch', () => {
  assert.equal(pickFetch(null, true, 'http://ha:8123'), globalThis.fetch);
});
