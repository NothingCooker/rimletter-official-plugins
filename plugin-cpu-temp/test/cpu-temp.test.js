'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _test } = require('../plugin-cpu-temp.js');
const { toNum, collectCpuTempSensors, parseLhm } = _test;

// 基于真实 LHM data.json 结构的 fixture（含 CPU + GPU 硬件）
const SAMPLE = {
  id: 0, Text: 'Sensor', Min: 'Min', Value: 'Value', Max: 'Max', ImageURL: '',
  Children: [
    { id: 1, Text: 'MYPC', ImageURL: 'images_icon/computer.png', Children: [
      { id: 2, Text: 'Intel Core i7-13700K', ImageURL: 'images_icon/cpu.png', Children: [
        { id: 3, Text: 'Temperatures', Children: [
          { id: 4, Text: 'CPU Package', Type: 'Temperature', Value: '52,3 °C', RawValue: 52.3, Min: '42,0 °C', Max: '71,0 °C', ImageURL: 'images/transparent.png' },
          { id: 5, Text: 'CPU Core Average', Type: 'Temperature', RawValue: 48.1 },
          { id: 6, Text: 'Core #1', Type: 'Temperature', RawValue: 47.0 },
          { id: 7, Text: 'Core #2', Type: 'Temperature', RawValue: 61.5 },
          { id: 8, Text: 'Core #3', Type: 'Temperature', RawValue: 49.2 }
        ]},
        { id: 9, Text: 'Loads', Children: [
          { id: 10, Text: 'CPU Total', Type: 'Load', RawValue: 12.0 }
        ]}
      ]},
      { id: 11, Text: 'NVIDIA GeForce RTX 4070', ImageURL: 'images_icon/nvidia.png', Children: [
        { id: 12, Text: 'Temperatures', Children: [
          { id: 13, Text: 'GPU Core', Type: 'Temperature', RawValue: 43.0 }
        ]}
      ]}
    ]}
  ]
};

test('toNum: 数字直接通过', () => {
  assert.equal(toNum(52.3), 52.3);
  assert.equal(toNum(0), 0);
});

test('toNum: 字符串剥单位、兼容逗号小数点', () => {
  assert.equal(toNum('52,3 °C'), 52.3);
  assert.equal(toNum('61.5'), 61.5);
  assert.equal(toNum('  -5,0 °C '), -5);
});

test('toNum: 非有限值返回 null', () => {
  assert.equal(toNum('--'), null);
  assert.equal(toNum(''), null);
  assert.equal(toNum(undefined), null);
  assert.equal(toNum(NaN), null);
});

test('parseLhm: 解析 CPU 封装温度、最高核心与逐核数组', () => {
  const r = parseLhm(SAMPLE);
  assert.equal(r.temp, 52.3);          // CPU Package
  assert.equal(r.maxCore, 61.5);       // Core #2
  assert.deepEqual(r.cores, [47, 61.5, 49.2]);
  assert.equal(r.count, 5);
});

test('parseLhm: 忽略 GPU 温度，只取 CPU 硬件', () => {
  const json = {
    Children: [
      { ImageURL: 'images_icon/nvidia.png', Children: [
        { Text: 'Temperatures', Children: [{ Text: 'GPU Core', Type: 'Temperature', RawValue: 43 }] }
      ]}
    ]
  };
  assert.equal(parseLhm(json), null);
});

test('parseLhm: 无 CPU 温度传感器返回 null（LHM 未跑/无传感器）', () => {
  assert.equal(parseLhm({ Children: [] }), null);
  assert.equal(parseLhm(null), null);
  assert.equal(parseLhm({}), null);
});

test('parseLhm: RawValue 缺失时回退解析 Value 字符串', () => {
  const json = {
    Children: [
      { ImageURL: 'images_icon/cpu.png', Children: [
        { Text: 'Temperatures', Children: [
          { Text: 'CPU Package', Type: 'Temperature', Value: '50,0 °C' }
        ]}
      ]}
    ]
  };
  const r = parseLhm(json);
  assert.equal(r.temp, 50);
  assert.equal(r.maxCore, undefined);
  assert.deepEqual(r.cores, []);
});

test('collectCpuTempSensors: 仅收集 CPU 硬件的 Temperature 传感器', () => {
  const { temps } = collectCpuTempSensors(SAMPLE);
  assert.equal(temps.length, 5);
  assert.ok(temps.every(t => t.name !== 'GPU Core'));
});
