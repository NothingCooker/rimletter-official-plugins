# Home Assistant 集成（测试版）

> ⚠ **测试版**：功能与边界仍在验证，欢迎反馈 bug —— [GitHub Issues](https://github.com/NothingCooker/rimletter-official-plugins/issues)

把 Home Assistant 接进 RimLetter：HA 通知滑入屏幕右侧变成环世界风格的信，HA 实体接入规则引擎告警。
需 **RimLetter v0.5.1+**（局域网能力依赖 `api.host`）。

## 功能

1. **接收 HA 通知**：HA 自动化经 `rest_command` POST 到 RimLetter `/letter`，显示成信。
2. **实体监控**：轮询 HA 实体状态，注册成 `ha_*` 传感器，可在 RimLetter 设置 → 规则编辑器里像 CPU/内存一样配阈值告警。

## 安装与配置

设置 → 插件管理 → 从市场安装「Home Assistant 集成」，然后填写：

| 字段 | 说明 |
|---|---|
| HA 地址 | `http://127.0.0.1:8123`（同机）或 `http://<HA 设备 IP>:8123` |
| HA 长期令牌 | HA 侧 个人资料 → 长期访问令牌 → 创建 |
| 监控实体 | 要监控的实体 ID，逗号分隔，如 `sensor.temperature,binary_sensor.door` |
| 刷新间隔 | HA 实体状态刷新秒数（默认 15） |
| 校验 SSL | HA 用自签 https 时关闭 |
| RimLetter 推送地址 / token | 生成 rest_command 用；token 同 `%APPDATA%\rimletter\config.json` 里的 `api.token` |

填好后点「测试连接」，返回 HA 版本与实体数即成功。

## 实体监控用法

1. 配置里填好要监控的实体 ID（如 `sensor.temperature`）。
2. 设置 → 规则编辑器 → 新增规则：传感器选 `ha_temperature`，指标 `value`，配阈值/紧急度/持续/回落。
3. 达到阈值滑入信，回落自动恢复。

> 说明：
> - `on`/`off` 实体按 1/0 处理；`unavailable`/非数值状态不计（规则跳过）。
> - 取属性值的场景请在 HA 侧建 template sensor 转成带状态的新实体。
> - 测试版暂只识别 `on`/`off` 二值；`open/closed`、`true/false`、`locked/unlocked` 等需在 HA 侧转成 `on/off` 或数值实体。
> - 修改「监控实体」后需在设置 → 插件管理重新加载插件（或重启应用），旧的 `ha_*` 传感器才会清除。

## 接收 HA 通知用法

1. 插件配置里点「复制 rest_command YAML」，把生成的 YAML 加到 HA `configuration.yaml` 的 `rest_command` 段并重启 HA。
2. 在 HA 自动化里调用：

```yaml
action: rest_command.rimletter_notify
data:
  title: "门口有人"
  message: "前门传感器触发"
  severity: ThreatSmall
```

> 同机：地址默认 `127.0.0.1`。局域网：RimLetter 设置 → 常规 → API 绑定地址改 `0.0.0.0`，HA 里把 YAML 的 url 改成 RimLetter 电脑的局域网 IP，并放行防火墙端口。
> ⚠ token 在 HTTP 明文传输（局域网推送），请仅用于可信局域网。

## 故障排查

| 现象 | 排查 |
|---|---|
| 测试连接失败 | 检查 haUrl、token；HA 未启动/端口不对 |
| 实体没数 | 实体 ID 是否在「监控实体」里；实体 state 是否为数字/on/off |
| 收不到通知 | rest_command 是否重启生效；RimLetter API 是否启动（日志里有「API 已启动」）；token 是否一致 |
| 局域网连不上 | api.host 是否 0.0.0.0；防火墙是否放行；url 的 IP 是否本机局域网 IP |
