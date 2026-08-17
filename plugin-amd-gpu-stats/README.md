# amd-gpu-stats — AMD 显卡温度/占用信

AMD 显卡温度过高 / 占用过高时来信（含配置表单，阈值/紧急度可调）。

## 安装

1. RimLetter 设置 → 插件管理 → 插件市场 → 找到「AMD 显卡监控」→ 安装
2. 安装并运行 **LibreHardwareMonitor**（https://github.com/LibreHardwareMonitor/LibreHardwareMonitor）
3. LHM 设置 → 勾选 **Remote web server**（默认端口 8085）
4. 插件默认启用；端口不一致时在 插件管理 → 配置 里修改

## 传感器与规则

- 注册传感器 **amd-gpu**：{ temp（°C）, load（%）}，出现在规则下拉、API /state
- 默认规则：
  - AMD 显卡过热：温度 > 85°C 持续 5s（ThreatSmall）
  - AMD 显卡满载：占用 > 95% 持续 5s（ThreatSmall）

## 配置

| 字段 | 说明 |
|---|---|
| 启用插件 | 总开关 |
| LHM 端口 | LibreHardwareMonitor Remote web server 端口，默认 8085 |
| 显卡温度过高来信 / 温度阈值 / 紧急度 | 温度告警开关与参数 |
| 显卡占用过高来信 / 占用阈值 / 紧急度 | 占用告警开关与参数 |
| 持续时长 | 需持续超阈值多少秒才来信（防瞬时尖峰），默认 5s |
| 测试读取显卡 | 立即连接 LHM 读一次，返回当前温度/占用 |

## 故障排查

- 测试按钮提示「连接失败」→ LHM 未运行 / 未勾选 Remote web server / 端口不对
- 测试按钮提示「未找到 GPU 传感器」→ LHM 里能看到显卡但 Web API 未暴露（确认勾选 Remote web server 后**重启 LHM**）
- **占用恒为 0%**（RDNA3/7000 系常见）→ LHM 的 ADL「GPU Core」活动度读数在该架构上有已知问题（[LibreHardwareMonitor issue #1188](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/issues/1188)），插件 v1.0.1 起会自动回退读取「D3D 3D」占用（与任务管理器同源）；若回退后仍为 0 且 LHM 自己界面里也是 0（如无显示输出的卡），属 LHM/驱动读取限制，插件无法修复
- 核显 + 独显双 A 卡时，插件按「最高温度/最高占用」取信（任一张卡过热/满载都会来信）
- 日志 userData/logs/rimletter.log 搜 AMD GPU 可看读取错误
