'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _test } = require('../plugin-amd-gpu-stats.js');
const { toNum, collectGpuSensors, parseLhm } = _test;

// 基于真实 LHM data.json 结构的 fixture（AMD 卡 + CPU，验证只取 GPU）
const SAMPLE = {
  id: 0, Text: 'Sensor', Children: [
    { id: 1, Text: 'MYPC', ImageURL: 'images_icon/computer.png', Children: [
      { id: 2, Text: 'AMD Ryzen 7 7800X3D', ImageURL: 'images_icon/cpu.png', Children: [
        { id: 3, Text: 'Temperatures', Children: [
          { id: 4, Text: 'CPU Package', Type: 'Temperature', RawValue: 55.0 }
        ]},
        { id: 5, Text: 'Loads', Children: [
          { id: 6, Text: 'CPU Total', Type: 'Load', RawValue: 20.0 }
        ]}
      ]},
      { id: 7, Text: 'AMD Radeon RX 6800 XT', ImageURL: 'images_icon/amd.png', Children: [
        { id: 8, Text: 'Temperatures', Children: [
          { id: 9, Text: 'GPU Core', Type: 'Temperature', Value: '67,0 °C', RawValue: 67.0 },
          { id: 10, Text: 'GPU Hot Spot', Type: 'Temperature', RawValue: 82.0 }
        ]},
        { id: 11, Text: 'Loads', Children: [
          { id: 12, Text: 'GPU Core', Type: 'Load', Value: '42 %', RawValue: 42.0 },
          { id: 13, Text: 'GPU Memory', Type: 'Load', RawValue: 31.0 }
        ]}
      ]}
    ]}
  ]
};

// 真实 LHM：AMD 显卡硬件节点图标是 images_icon/ati.png（HttpServer.cs
// GetHardwareImageFile：HardwareType.GpuAmd → "ati.png"），此前插件漏识别导致
// 「未找到 GPU 传感器」（用户实测案例：蓝宝石 RX 7700 XT）。
const ATI_SAMPLE = {
  id: 0, Text: 'Sensor', Children: [
    { id: 1, Text: 'MYPC', ImageURL: 'images_icon/computer.png', Children: [
      { id: 2, Text: 'AMD Ryzen 7 7800X3D', ImageURL: 'images_icon/cpu.png', Children: [
        { id: 3, Text: 'Temperatures', Children: [
          { id: 4, Text: 'CPU Package', Type: 'Temperature', RawValue: 55.0 }
        ]}
      ]},
      { id: 5, Text: 'AMD Radeon RX 7700 XT', ImageURL: 'images_icon/ati.png', Children: [
        { id: 6, Text: 'Temperatures', Children: [
          { id: 7, Text: 'GPU Core', Type: 'Temperature', Value: '67,0 °C', RawValue: 67.0 },
          { id: 8, Text: 'GPU Hot Spot', Type: 'Temperature', RawValue: 82.0 }
        ]},
        { id: 9, Text: 'Loads', Children: [
          { id: 10, Text: 'GPU Core', Type: 'Load', Value: '42 %', RawValue: 42.0 },
          { id: 11, Text: 'GPU Memory', Type: 'Load', RawValue: 31.0 }
        ]}
      ]}
    ]}
  ]
};

// 核显 + 独显双 GPU（AMD 核显与独显都是 ati.png，核显节点在前）：
// 占用/温度必须取更高者（独显），而不是先到先得读到核显的 0%。
const DUAL_GPU_SAMPLE = {
  Children: [
    { Text: 'MYPC', ImageURL: 'images_icon/computer.png', Children: [
      { Text: 'AMD Radeon(TM) Graphics', ImageURL: 'images_icon/ati.png', Children: [
        { Text: 'Temperatures', Children: [ { Text: 'GPU Core', Type: 'Temperature', RawValue: 45.0 } ]},
        { Text: 'Loads', Children: [ { Text: 'GPU Core', Type: 'Load', RawValue: 0.0 } ]}
      ]},
      { Text: 'AMD Radeon RX 7700 XT', ImageURL: 'images_icon/ati.png', Children: [
        { Text: 'Temperatures', Children: [ { Text: 'GPU Core', Type: 'Temperature', RawValue: 71.0 } ]},
        { Text: 'Loads', Children: [ { Text: 'GPU Core', Type: 'Load', RawValue: 99.0 } ]}
      ]}
    ]}
  ]
};

// RDNA3/7000 系：LHM 的 ADL "GPU Core" 占用可能恒为 0（LibreHardwareMonitor issue #1188），
// 应回退 "D3D 3D"（WDDM 引擎占用，与任务管理器同源）；"D3D Video Decode" 等不算显卡占用。
const RDNA3_ZERO_LOAD = {
  Children: [
    { Text: 'AMD Radeon RX 7700 XT', ImageURL: 'images_icon/ati.png', Children: [
      { Text: 'Temperatures', Children: [ { Text: 'GPU Core', Type: 'Temperature', RawValue: 70.0 } ]},
      { Text: 'Loads', Children: [
        { Text: 'GPU Core', Type: 'Load', RawValue: 0.0 },
        { Text: 'D3D 3D', Type: 'Load', RawValue: 95.0 },
        { Text: 'D3D Video Decode', Type: 'Load', RawValue: 0.0 }
      ]}
    ]}
  ]
};

test('toNum: 数字直接通过', () => {
  assert.equal(toNum(52.3), 52.3);
  assert.equal(toNum(0), 0);
});

test('toNum: 字符串剥单位、兼容逗号小数点', () => {
  assert.equal(toNum('67,0 °C'), 67.0);
  assert.equal(toNum('42 %'), 42);
  assert.equal(toNum('  -5,0 °C '), -5);
});

test('toNum: 非有限值返回 null', () => {
  assert.equal(toNum('--'), null);
  assert.equal(toNum(''), null);
  assert.equal(toNum(undefined), null);
  assert.equal(toNum(NaN), null);
});

test('parseLhm: 解析 AMD 显卡温度（GPU Core 优先）与占用（GPU Core）', () => {
  const r = parseLhm(SAMPLE);
  assert.equal(r.temp, 67.0);
  assert.equal(r.load, 42);
});

test('parseLhm: 忽略 CPU 硬件，只取 GPU 节点', () => {
  const json = {
    Children: [
      { ImageURL: 'images_icon/cpu.png', Children: [
        { Text: 'Temperatures', Children: [{ Text: 'CPU Package', Type: 'Temperature', RawValue: 55 }] }
      ]}
    ]
  };
  assert.equal(parseLhm(json), null);
});

test('parseLhm: 无 GPU 传感器返回 null（LHM 未跑/无独显）', () => {
  assert.equal(parseLhm({ Children: [] }), null);
  assert.equal(parseLhm(null), null);
});

test('collectGpuSensors: 无 Temperature 时仍返回 Load，反之亦然', () => {
  const onlyLoad = { Children: [{ ImageURL: 'images_icon/amd.png', Children: [{ Text: 'Loads', Children: [{ Text: 'GPU Core', Type: 'Load', RawValue: 88 }] }] }] };
  assert.deepEqual(collectGpuSensors(onlyLoad), { temp: null, load: 88 });
  const onlyTemp = { Children: [{ ImageURL: 'images_icon/nvidia.png', Children: [{ Text: 'Temperatures', Children: [{ Text: 'GPU Core', Type: 'Temperature', RawValue: 71 }] }] }] };
  assert.deepEqual(collectGpuSensors(onlyTemp), { temp: 71, load: null });
});

test('parseLhm: 识别真实 LHM 的 ati.png 显卡节点（用户实测：RX 7700 XT）', () => {
  const r = parseLhm(ATI_SAMPLE);
  assert.equal(r.temp, 67.0);
  assert.equal(r.load, 42);
});

test('parseLhm: 核显+独显双 ati 节点取温度/占用更高者（不先到先得读到核显 0%）', () => {
  const r = parseLhm(DUAL_GPU_SAMPLE);
  assert.equal(r.temp, 71.0);
  assert.equal(r.load, 99);
});

test('parseLhm: GPU Core 占用恒 0 时回退 D3D 3D（RDNA3 ADL 缺陷）', () => {
  const r = parseLhm(RDNA3_ZERO_LOAD);
  assert.equal(r.temp, 70.0);
  assert.equal(r.load, 95);
});

test('parseLhm: GPU Core 占用正常时优先于 D3D 3D', () => {
  const json = { Children: [{ ImageURL: 'images_icon/ati.png', Children: [
    { Text: 'Temperatures', Children: [{ Text: 'GPU Core', Type: 'Temperature', RawValue: 65 }] },
    { Text: 'Loads', Children: [
      { Text: 'GPU Core', Type: 'Load', RawValue: 88 },
      { Text: 'D3D 3D', Type: 'Load', RawValue: 99 }
    ]}
  ]}]};
  assert.deepEqual(collectGpuSensors(json), { temp: 65, load: 88 });
});

test('collectGpuSensors: GPU Core 与 D3D 3D 都缺失时 load 为 null（不虚报 0）', () => {
  const json = { Children: [{ ImageURL: 'images_icon/ati.png', Children: [
    { Text: 'Temperatures', Children: [{ Text: 'GPU Core', Type: 'Temperature', RawValue: 60 }] },
    { Text: 'Loads', Children: [{ Text: 'GPU Memory', Type: 'Load', RawValue: 50 }] }
  ]}]};
  assert.deepEqual(collectGpuSensors(json), { temp: 60, load: null });
});
