# plugin-workbuddy-notify — WorkBuddy 通知插件

把 WorkBuddy 桌面版的任务事件接进 RimLetter：任务完成、需要你处理、任务失败、定时任务产物，都会在屏幕右缘滑入一封 RimWorld 风格的信。任务完成的信还会带上本轮 Token 用量（上传 / 输出 / 缓存率）。

## 前提

- Windows，装着 WorkBuddy 桌面版（日志格式按 5.13.x 解析）。
- 插件只读 WorkBuddy 的本机文件，不改它，也不联网；不启动 WorkBuddy 时插件照样加载，只是不会来信。
- 想让 RimLetter 接管通知，可到 Windows 设置 → 系统 → 通知 → WorkBuddy 里关掉 WorkBuddy 自带通知；不关也能一起用。

## 效果

| WorkBuddy 事件 | 信标题 | 默认紧急度 |
|---|---|---|
| 任务完成 | 任务完成 | PositiveEvent（正面） |
| 等待回答 / 授权 / 输入 | 需要你处理 | ThreatSmall（威胁） |
| 任务失败 | 任务失败 | NegativeEvent（负面） |
| 定时任务产物 | 定时任务产物 | NeutralEvent（中性） |

信里标题不带「WorkBuddy」。描述格式示例：

```
「会话标题」任务已完成｜上传 1.84M｜输出 16.5K｜缓存率 92.4%
「会话标题」等待你的授权
「会话标题」任务失败
「会话标题」定时任务已生成产物（产物 demo0001）
```

查不到会话标题时退回 `会话 1a2b3c4d`（会话 ID 前 8 位）。

### Token 用量口径（只对完成信）

- **上传**：最后一条你的消息之后，所有模型调用的输入 token 总和（含缓存命中部分），不是单次上下文大小。
- **输出**：同范围的输出 token 总和。
- **缓存率**：缓存命中 token ÷ 上传 token。
- 数据来自 `%USERPROFILE%\.workbuddy\projects\<项目目录>\<sessionId>.jsonl` 里每次模型调用的 `providerData.rawUsage`；读不到就不显示这一段。

## 安装

1. 设置 → 插件管理 → 插件市场 → 安装「WorkBuddy 通知」；或把 `plugin-workbuddy-notify.js` 复制到 `%APPDATA%\rimletter\plugins\` 后重载。
2. 启用 `plugin-workbuddy-notify`。

## 配置项（设置 → 插件管理 → plugin-workbuddy-notify → 配置）

| 字段 | 说明 | 默认 |
|---|---|---|
| 启用插件 | 总开关 | 开 |
| 日志路径 / 会话数据库路径 | 留空用默认位置 | `%USERPROFILE%\.workbuddy\logs\main.log` / `%USERPROFILE%\.workbuddy\workbuddy.db` |
| 任务完成 / 等待处理 / 任务失败 / 定时任务产物来信 | 四类事件独立开关 | 全开 |
| 完成信 / 待处理信 / 失败信 / 产物信紧急度 | ThreatBig / ThreatSmall / NegativeEvent / NeutralEvent / PositiveEvent | PositiveEvent / ThreatSmall / NegativeEvent / NeutralEvent |
| 完成信显示本轮 Token 用量 | 完成信描述后追加 上传 / 输出 / 缓存率 | 开 |
| 日志轮询间隔 | 毫秒（500–5000） | 1000 |
| 测试 | 发一封测试信 | — |

测试按钮每次随机挑一类通知，标题为「测试-任务完成 / 测试-需要你处理 / 测试-任务失败 / 测试-定时任务产物」，不受各类开关影响。

> 自定义路径支持 `~` 和 `%USERPROFILE%` 这类环境变量（`%VAR%` 形式），填错或变量不存在就按字面路径找，不会回退到默认位置。

## 工作方式

- 轮询 `main.log` 的新增行，识别 `[TaskNotify]` 事件；从插件启用时的文件末尾开始读，不回放历史。文件轮转 / 截断时从头重读。单条日志超过 1MB 时跳过该行（正常 WorkBuddy 日志行远小于此），避免卡死读取。
- 会话标题：只读 `workbuddy.db` 的 `sessions` 表（`custom_title` 优先，其次 `title`），用 Node 内置 `node:sqlite`；没有该模块或查不到时退回短会话 ID。
- 任务完成时，扫描 `projects/*/<sessionId>.jsonl` 算本轮用量（从文件尾部倒读，先 8MB，找不到用户消息边界再扩大窗口）。
- 只读，不写 WorkBuddy 任何文件。日志里的 `sent` / `wasFocused` 不参与过滤：窗口聚焦时也发信。

## 卸载

设置 → 插件管理 → 禁用 `plugin-workbuddy-notify`（或删掉插件文件）。插件不写状态文件，也不改 WorkBuddy 配置。

## 故障排查

- **收不到信**：确认 WorkBuddy 正在运行过、`%USERPROFILE%\.workbuddy\logs\main.log` 里有 `[TaskNotify]` 行（日志级别太低时可能不写）；确认插件已启用；路径在配置里改对了。
- **信里只有「会话 xxxx」**：`workbuddy.db` 里查不到标题，或当前 RimLetter 的 Node 没有 `node:sqlite`；不影响发信。
- **完成信没有 Token 用量**：会话 jsonl 在 `projects\*\` 下找不到，或那一轮没有 `rawUsage`；可在配置里关掉该开关确认。
- **WorkBuddy 弹窗和信同时出现**：插件不会关 WorkBuddy 的系统通知，需要手动在 Windows 设置里关。
- **看日志**：RimLetter 设置 → 日志级别设 debug，看 `[plugin:workbuddy-notify]`。

## 测试

在仓库根目录运行：

```
node --test plugin-workbuddy-notify/test/workbuddy-notify.test.js
```

## 支持版本

- RimLetter v1.0.0（实测）。测试按钮需要 `api.registerAction`（v0.2.6+）；旧版会自动隐藏测试按钮，其余功能不受影响。
- WorkBuddy 桌面版 5.13.x（按这个版本的日志解析）。WorkBuddy 改了日志格式时，插件会静默不匹配，需要跟进调整。
