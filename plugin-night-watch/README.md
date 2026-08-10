# plugin-night-watch 深夜提醒

RimLetter 插件：每晚固定时点从屏幕右缘滑入一封「夜深了」红信，提醒休息，一天一封不重复。

## 安装

1. 把 `plugin-night-watch.js` 复制到 `%APPDATA%\rimletter\plugins\`（设置窗「打开插件目录」可直达）
2. 在 设置 → 插件管理 中启用

## 配置

| 字段 | 说明 | 默认 |
|---|---|---|
| 启用插件 | 总开关 | 开 |
| 提醒时点（时） | 0–23 | 23 |
| 提醒时点（分） | 0–59 | 30 |
| 信紧急度 | | 重大威胁（ThreatBig 红信） |
| 信文案 | 信描述正文 | 夜深了，殖民者需要休息 |

信标题固定「夜深了」，描述 = 文案 + `（现在是 HH:MM）`。

## 防重复

`lastSentDate` 写入 `%APPDATA%\rimletter\plugin-night-watch.json`，应用重启不会在同日补发。

## 故障排查

- **没来信**：确认插件已启用、时点配置正确；主进程日志应输出「深夜提醒已启动，每晚 HH:MM 来信」
- **重启后补发**：正常情况下不会；若状态文件被删除会补发一封（属预期）
- **禁用后重新启用**：在 设置→插件管理 关闭再开启即可恢复，无需重启

## 卸载与清理

1. 设置 → 插件管理 中禁用（或直接删除 `%APPDATA%\rimletter\plugins\plugin-night-watch.js`）
2. 可选：删除状态文件 `%APPDATA%\rimletter\plugin-night-watch.json`（仅含 `lastSentDate`，无敏感数据；删除后当晚可能补发一封）

支持 RimLetter v0.2.5+
