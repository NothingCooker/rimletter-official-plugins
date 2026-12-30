# rimletter 官方插件

RimLetter「边缘信使」的官方插件仓库。

> RimLetter 本体仓库：https://github.com/NothingCooker/rimletter

## 插件是什么

插件 = `%APPDATA%\rimletter\plugins\` 目录下放一个 `.js` 文件（CommonJS），导出 `async ({ api, logger }) => {}`。
应用启动 / 重载时执行，可注册自定义传感器、规则、配置表单，也可主动触发播报。

## 目录约定

每个官方插件一个子目录 `plugin-<名字>/`，内含插件 `.js` 与说明文档：

```
official-plugin/
├── README.md
└── plugin-example/
    ├── plugin-example.js
    └── README.md
```

## 可用插件

| 插件 | 说明 |
|---|---|
| `plugin-weather` | 天气环境事件信：天气变化 / 气温骤变 / 每日简报 / 恶劣预警（wttr.in 数据源，免 Key） |
| `plugin-weather-plus` | 天气 Plus：和风天气数据源（中国大陆精准），天气变化 / 气温骤变 / 每日简报 / 气象台预警 / 高温严寒 / 空气质量来信（需免费 API Key 与 API Host） |
| `plugin-night-watch` | 深夜提醒：每晚固定时点一封「夜深了」红信 |
| `plugin-claude` | Claude Code 对接：授权 / 报错 / 回答完成来信 |
| `plugin-cpu-temp` | CPU 温度信：CPU 封装 / 最高核心温度过高来信（需运行 LibreHardwareMonitor，需 RimLetter v0.3.1+） |
| `plugin-amd-gpu-stats` | AMD 显卡监控：AMD 显卡温度 / 占用过高来信（需运行 LibreHardwareMonitor，需 RimLetter v0.3.1+） |
| `plugin-homeassistant` | Home Assistant 集成（测试版）：接收 HA 通知来信 + 实体监控告警（需 RimLetter v0.5.1+） |
| `plugin-workbuddy-notify` | WorkBuddy 通知：任务完成 / 等待处理 / 任务失败 / 定时任务产物来信，完成信可显示本轮 Token 用量（上传 / 输出 / 缓存率，需 WorkBuddy 桌面版 5.13.x） |

每个插件目录内 README 含安装、配置与故障排查。

## 插件 API 速览

| API | 说明 |
|---|---|
| `api.registerConfig({title, fields})` | 声明配置表单（text/number/bool/select/slider/button 六种字段），设置 → 插件管理内可视化编辑，配置持久化到 config.json 并实时回调 |
| `api.getConfig()` | 读取当前插件配置（默认值已合并） |
| `api.registerAction(action, fn)` | 注册配置表单 button 字段的动作（需 RimLetter v0.2.6+）：点按钮调 fn()，返回的字符串显示在按钮旁 |
| `api.registerSensor(name, fn)` | 注册自定义传感器，自动进入规则引擎下拉 |
| `api.registerRule(rule)` | 注册规则（结构同内置规则，按 id 去重，可安全重注册） |
| `api.letter({severity, title, description, sound})` | 主动触发一封播报 |
| `api.on('config', cb)` | 配置变更回调（另有 `alert` / `recovered` / `rule` 事件） |
| `api.getState()` | 读取当前全部传感器实时值 |
| `api.setInterval(fn, ms)` | 定时器（应用退出自动清理） |
| `logger.info/warn/error(...)` | 带插件名前缀的日志 |

> `button` 字段 + `registerAction` 示例：字段 `{ key: 'test', label: '测试', type: 'button', buttonText: '点我' }` 配合 `api.registerAction('test', async () => '结果文本')`，key 需一致。旧版 RimLetter（< v0.2.6）无 `registerAction`，插件应加 `if (api.registerAction)` 守卫以保证兼容。

完整参考见 RimLetter 设置窗 → 插件管理 → 插件开发文档。

## 安装到 RimLetter

1. 把插件的 `.js` 复制到 `%APPDATA%\rimletter\plugins\`（设置窗「打开插件目录」可直达）
2. 在 设置 → 插件管理 中启用该插件

## 发布与维护

- 本仓库独立于 RimLetter 主仓库，各自版本管理
- 插件发布以本仓库 tag 为准，README 中注明每个插件对应支持的 RimLetter 版本
