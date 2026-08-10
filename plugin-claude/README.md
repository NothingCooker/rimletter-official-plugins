# plugin-claude — Claude Code 对接插件

RimLetter 与 Claude Code 联动：Claude 需要你授权、报错、或完成一次回答时，屏幕右缘滑入一封 RimWorld 风格的信。

## 效果

| 事件（Claude Code 钩子） | 信标题 | 默认紧急度 |
|---|---|---|
| 需要授权（PermissionRequest） | Claude 需要你的授权 | ThreatSmall |
| 报错（StopFailure） | Claude 报错了 | NegativeEvent |
| 回答结束（Stop，防抖 8s） | Claude 已完成回答 | PositiveEvent |

## 安装

1. 把 `plugin-claude.js` 复制到 `%APPDATA%\rimletter\plugins\`（设置 → 插件管理 →「打开插件目录」直达）。
2. 设置 → 插件管理 → 启用 `plugin-claude`。
3. 插件启动时会自动把 3 条 Claude Code 钩子合并进 `~/.claude/settings.json`（保留原有内容）。可关掉配置里的「自动安装 Claude 钩子」改用手动方式。

## 手动装钩子

不想要自动安装时，在 `~/.claude/settings.json` 的 `hooks` 下加（`<你的用户名>` 换成实际路径）：

```json
"hooks": {
  "PermissionRequest": [{ "hooks": [{ "type": "command", "command": "node \"C:/Users/<你的用户名>/AppData/Roaming/rimletter/plugins/plugin-claude.js\"" }] }],
  "StopFailure": [{ "matcher": "*", "hooks": [{ "type": "command", "command": "node \"C:/Users/<你的用户名>/AppData/Roaming/rimletter/plugins/plugin-claude.js\"" }] }],
  "Stop": [{ "hooks": [{ "type": "command", "command": "node \"C:/Users/<你的用户名>/AppData/Roaming/rimletter/plugins/plugin-claude.js\"" }] }]
}
```

## 配置项（设置 → 插件管理 → plugin-claude → 配置）

| 字段 | 说明 | 默认 |
|---|---|---|
| 启用插件 | 总开关 | 开 |
| 自动安装 Claude 钩子 | 启动时合并钩子到 ~/.claude/settings.json | 开 |
| 授权时发信 / 报错时发信 / 回答完成发信 | 三类事件独立开关 | 全开 |
| 授权信/报错信/完成信紧急度 | ThreatBig / ThreatSmall / NegativeEvent / NeutralEvent / PositiveEvent | ThreatSmall / NegativeEvent / PositiveEvent |
| 完成信最小间隔 | 两次完成信的最短间隔（毫秒） | 8000 |

> 音效恒为各紧急度默认游戏原声；全局静音/音量在 RimLetter 设置里调。

## 工作方式（简要）

- 插件启动 → 在 `127.0.0.1` 开监听端口（17342 起，被占自动 +1）→ 状态写入 `%APPDATA%\rimletter\plugin-claude.json`（端口+随机密钥）。
- 钩子进程（每次事件独立 `node` 进程）读该状态文件，把事件 POST 到监听器后退出 0，绝不阻塞 Claude。
- 插件映射事件→信并 `api.letter()` 播报；回答完成信受防抖限制。

## 卸载

1. 设置 → 插件管理 → 禁用 `plugin-claude`。
2. 需要彻底移除时：删 `~/.claude/settings.json` 里的上述 3 条钩子，删 `%APPDATA%\rimletter\plugin-claude.json` 状态文件。
   （插件禁用后监听器不在，遗留钩子会静默失效、无副作用。）

## 故障排查

- **信不来**：确认 RimLetter 在运行、插件已启用；用 `curl -X POST http://127.0.0.1:17342/event -H "X-RimLetter-Claude-Secret: <密钥>" -d '{"hook_event_name":"Stop","last_assistant_message":"测试"}'` 测监听器（密钥在状态文件里）。
- **钩子不触发**：检查 `~/.claude/settings.json` 里命令路径是否正斜杠、用户名是否正确；改完重启 Claude Code。
- **端口被占**：插件会自动 +1，状态文件里能看到实际端口。

## 支持版本

- RimLetter v0.2.5+
<!---->
