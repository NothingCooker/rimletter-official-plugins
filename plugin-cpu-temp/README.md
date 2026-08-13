# plugin-cpu-temp CPU 温度信

RimLetter 插件：轮询 LibreHardwareMonitor 的本地 Web API，CPU 封装温度 / 最高核心温度过高时从屏幕右缘滑入「信」。

> 需要 **RimLetter v0.3.1+**（此版本修复了插件传感器链路）。数据源为 [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor)（开源免费）。

## 安装

1. 设置 → 插件管理 → 插件市场 → 找到「CPU 温度信」→ 安装（自动启用）；或把 `plugin-cpu-temp.js` 手动复制到 `%APPDATA%\rimletter\plugins\`
2. **安装并运行 LibreHardwareMonitor**（见下）
3. 设置 → 插件管理 → CPU 温度监控 → 点「测试读取温度」确认能连上

## 运行 LibreHardwareMonitor

1. GitHub Releases 下载 **LibreHardwareMonitor** 便携版（免安装）→ 解压 → 运行 `LibreHardwareMonitor.exe`
2. 菜单 **Options → Remote web server** 打勾（默认端口 8085）
3. **保持运行**：LHM 退出后本插件读不到温度（会优雅地不发信，不误报）
4. 托盘图标可最小化到托盘，不占任务栏

## 配置

| 字段 | 说明 | 默认 |
|---|---|---|
| 启用插件 | 总开关 | 开 |
| LHM 端口 | LibreHardwareMonitor Remote web server 端口 | 8085 |
| CPU 封装温度过高来信 | 封装温度 ≥ 阈值来信 | 开 |
| 封装温度阈值（°C） | | 85 |
| 封装温度信紧急度 | | 威胁 |
| CPU 最高核心过高来信 | 最高单核温度 ≥ 阈值来信 | 开 |
| 最高核心阈值（°C） | | 90 |
| 核心信紧急度 | | 威胁 |
| 持续时长（秒） | 超限持续多久才发信，防瞬时尖峰 | 5 |

紧急度可选：ThreatBig（重大威胁）/ ThreatSmall（威胁）/ NegativeEvent（负面）/ NeutralEvent（中性）/ PositiveEvent（正面）。

## 故障排查

- **不来信**：① 确认插件已启用；② 确认 LHM 在运行且已勾选 Remote web server；③ 在配置表单点「测试读取温度」，看按钮旁提示
- **测试提示「连接失败」**：LHM 没运行，或端口不对（在配置里改成 LHM 实际端口）
- **测试提示「未找到 CPU 温度传感器」**：LHM 在跑但没读到 CPU 温度（部分主板/CPU 不暴露），或未勾选 Remote web server
- **改配置后立即生效**：保存后自动重注册规则；若改了端口，保存后下一轮轮询即用新端口

## 数据源与免责

温度由 LibreHardwareMonitor 读取（经主板/CPU 传感器，Windows 原生不提供 CPU 温度）。能否读到取决于硬件与主板支持。RimLetter 仅消费其本地 Web API，不上传任何数据。
