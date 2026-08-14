'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _test } = require('../plugin-dsh.js');

const { summarize, normalizeEndpoint } = _test;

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
