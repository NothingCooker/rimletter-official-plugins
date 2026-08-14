# plugin-dsh — DeepSeek Harness（dsh）对接插件

RimLetter 与 DeepSeek Harness 联动：dsh 需要你授权、报错、或完成一次回答时，屏幕右缘滑入一封 RimWorld 风格的信。

## 前提

先运行 dsh Web：`dsh web`（默认 `http://127.0.0.1:3080`）。插件直连它的 WebSocket 事件流，dsh 未运行时插件会自动重试、连上即恢复。

## 效果

| 事件（dsh WebSocket 事件流） | 信标题 | 默认紧急度 |
|---|---|---|
| 需要授权（approval/requested） | dsh 需要你的授权 | ThreatSmall |
| 报错（turn/end error / host agent-error） | dsh 报错 | NegativeEvent |
| 回答完成（turn/end completed，防抖 8s） | dsh 完成回答 | PositiveEvent |

## 安装

1. 把 `plugin-dsh.js` 复制到 `%APPDATA%\rimletter\plugins\`（设置 → 插件管理 →「打开插件目录」直达）。
2. 设置 → 插件管理 → 启用 `plugin-dsh`。
3. 确认 dsh 正在运行（`dsh web`，`127.0.0.1:3080`）。

## 配置项（设置 → 插件管理 → plugin-dsh → 配置）

| 字段 | 说明 | 默认 |
|---|---|---|
| 启用插件 | 总开关 | 开 |
| dsh 地址 / dsh 端口 | dsh web 的 host / port | 127.0.0.1 / 3080 |
| 授权时发信 / 回答完成发信 / 报错时发信 | 三类事件独立开关 | 全开 |
| 授权信/完成信/报错信紧急度 | ThreatBig / ThreatSmall / NegativeEvent / NeutralEvent / PositiveEvent | ThreatSmall / PositiveEvent / NegativeEvent |
| 完成信最小间隔 | 两次完成信的最短间隔（毫秒） | 8000 |

> 音效恒为各紧急度默认游戏原声；全局静音/音量在 RimLetter 设置里调。

## 工作方式（简要）

- 插件启动 → 直连 dsh 的两条 WebSocket 事件流（`/api/events.mux` 与 `/api/events.host`，`127.0.0.1` 免鉴权）。
- 解析帧 → 映射成信 → `api.letter()` 播报；完成信受防抖限制。
- dsh 未运行 / 中途断开 → 自动重连（5s→30s 退避封顶），连上即恢复。

## 卸载

设置 → 插件管理 → 禁用 `plugin-dsh`。无需清理其他文件（插件不写状态文件、不改任何配置）。

## 故障排查

- **信不来**：确认 dsh 已运行（浏览器开 `http://127.0.0.1:3080` 应见 UI）；确认插件已启用。
- **改了端口/地址**：在插件配置里把 dsh 地址/端口改对。
- **看日志**：RimLetter 设置 → 日志级别设 debug，看 `[plugin:plugin-dsh]` 连接日志。

## 支持版本

- RimLetter v0.2.5+（需 Electron 43 / Node ≥22，内置全局 WebSocket 客户端）
