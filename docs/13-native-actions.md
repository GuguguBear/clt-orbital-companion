# 13 · 原生动作与自动化规则（v3.0.0）

适用版本：**v3.0.0**（版本唯一来源：[package.json](../package.json)）<br>
关联文档：[原生桌面界面](12-companion-ui.md) · [迷你 HUD 与桌面应用化](14-native-hud-and-desktop.md) · [Rust 后台说明](../rust/README.md) · [验证报告](07-verification.md)

## 1. 这一版新增了什么

v3.0.0 在原有的**遥测展示 + AI 对话 + 本地语音**之外，为 Rust 伴侣加入了可以直接操作 Windows / 系统的**本地动作层**：

- 一个**固定的动作目录**：音量、静音、媒体键、电源计划、打开 http/https 网址、打开 Windows 设置页、锁定工作站、启动白名单应用、运行白名单脚本。
- **原生确认**：控制台点击、`/api/actions/run`、聊天命令与桌面语音命令在真正执行前都会弹出真实的 Windows `MessageBoxW` 确认框，默认按钮为“否”。共享 token 本身不能让动作绕过确认。
- **自动化规则**：由用户手动编辑本机 `actions.json`，在遥测满足条件并持续达到 `forMs` 后，按 `cooldownMs` 冷却执行动作。
- **审计**：每次接受、取消、成功、失败都写入内存与本地 JSONL 日志。
- **AI/语音本地命令路由**：`/api/chat` 会在调用任何模型厂商之前匹配一组严格的本地指令，因此不依赖 API Key；模型本身**没有**执行系统动作的工具权限。
- **安全 allowlist**：应用与脚本路径只能由用户手动写进 `actions.json`，HTTP API 与 AI 都不能新增白名单条目。动作请求字段按固定目录校验，拒绝未知字段、非 http/https URL、带用户名/密码的 URL、非白名单目标。

> Node legacy 回退没有该动作引擎；AI 控制台会明确显示当前后端不支持，不会伪造动作成功。

## 2. 动作目录

`ActionRequest` 的字段与校验（`rust/clt-backend/src/actions.rs`）：

| `kind` | 参数 | 行为 | 说明 |
|---|---|---|---|
| `setVolume` | `volume` 0–100 | 通过默认输出设备的 Core Audio 端点设置系统音量 | 不处理单个应用音量；无默认输出设备时返回失败 |
| `setMute` | `muted` true/false | 设置默认输出设备静音 | 与现有媒体键解耦，结果确定 |
| `toggleMute` | 无 | 读取当前静音状态并取反 | |
| `setPowerPlan` | `plan`: `balanced` / `highPerformance` / `powerSaver` | 调用 `PowerSetActiveScheme` 切换 Windows 电源计划 | 使用 Windows 内置 GUID |
| `openUrl` | `url` | 用默认浏览器打开 http/https 网址 | 只允许 http/https；最长 2048；禁止空白、用户名、密码 |
| `openSettings` | `page`: `notifications` / `focus` / `sound` / `power` / `bluetooth` / `startup` / `storage` / `network` / `display` | 用 `ms-settings:` URI 打开对应页面 | **不直接切换**“勿扰/专注助手”；通知/专注页面打开后由用户在 Windows UI 里选择 |
| `lockWorkstation` | 无 | 调用 `LockWorkStation` 锁定当前会话 | 会立即锁屏，原生确认默认“否” |
| `mediaKey` | `key`: `prev` / `next` / `playpause` / `volup` / `voldown` | 发送媒体键 | 与 HUD 媒体控制同源 |
| `openApp` | `app`: allowlist id | 启动 `actions.json` 中该应用 | 必须存在于 `apps` 白名单；路径、参数来自配置 |
| `runScript` | `script`: allowlist id | 运行 `actions.json` 中的 `.ps1` 或 `.exe` | 仅允许白名单路径；以伴侣当前管理员权限运行；每次交互执行都有确认 |

- 未知 `kind`、未知字段、缺字段、越界值都会在执行前被拒绝并写入一条失败审计。
- 对一个动作传入不属于它的字段（例如 `setVolume` 附带 `command`）会被拒绝；不能借参数夹带任意命令。
- 媒体键不包含 `mute`，静音请使用 `setMute` / `toggleMute`。
- 电源计划、锁定和音量使用本机 Windows API；`.ps1` 通过 `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File` 运行，`.exe` 直接启动，二者都设置 `CREATE_NO_WINDOW`。

## 3. 配置：`actions.json`

默认位置：`%APPDATA%\CLT-ORBITAL\actions.json`；可用 `CLT_ACTIONS_CONFIG` 环境变量或 CLI `--actions-config <PATH>` 指定。首次以完整功能启动时会写入默认示例（所有自动化规则默认**停用**，`automationEnabled=false`）。配置文件读取失败/损坏时保留上一次有效配置并在动作中心显示错误；修改后点击“重新加载配置”或调用 `/api/actions/reload`。

```json
{
  "version": 1,
  "automationEnabled": false,
  "apps": [
    {
      "id": "notepad",
      "label": "记事本",
      "path": "C:\\Windows\\System32\\notepad.exe",
      "args": []
    }
  ],
  "scripts": [
    {
      "id": "cleanup",
      "label": "清理临时文件",
      "path": "C:\\Tools\\cleanup.ps1",
      "args": []
    }
  ],
  "rules": [
    {
      "id": "cpu-sustained-high",
      "name": "CPU 持续高于 85% 时切换到节能模式",
      "enabled": false,
      "when": {
        "type": "metric",
        "metric": "cpuLoad",
        "op": "gte",
        "value": 85,
        "forMs": 30000
      },
      "cooldownMs": 600000,
      "then": { "kind": "setPowerPlan", "plan": "powerSaver" }
    }
  ]
}
```

### 3.1 白名单

- `apps` / `scripts` 每项字段：`id`（1–32 位字母数字、下划线、连字符，首字符字母数字）、`label`（≤60 字符）、`path`（必须是绝对路径，≤1024 字符）、`args`（最多 16 项、每项 ≤500 字符）。
- `id` 在同一列表内必须唯一；`openApp`/`runScript` 引用不存在的 id 会被拒绝。
- `scripts` 的路径扩展名只能是 `.ps1` 或 `.exe`；`.cmd`/`.bat` 不在此版允许范围，避免命令解释器转义问题。
- **不能通过 API、动作中心或 AI 修改白名单**。编辑 `actions.json` 是本机用户明确的操作；请只加入你信任的绝对路径。脚本会继承管理员权限，这是高风险能力，请谨慎使用。
- 执行前会再次检查目标文件存在；应用与脚本的参数只来自配置，不接受动作请求里的临时参数。

### 3.2 自动化规则

- 顶层 `automationEnabled` 必须为 `true`，且规则自己的 `enabled` 为 `true`，规则才会运行。默认示例全部停用。
- `when` 支持：
  - `"type": "metric"`：`metric` 为 `cpuLoad`、`cpuTemp`、`gpuLoad`、`gpuTemp`、`memUsedPct`、`diskUsedPct`、`batteryPct`、`netLatencyMs`、`netJitterMs`、`processCount`、`portCount`、`diskReadBps` 之一；`op` 为 `gt/gte/lt/lte`；`value` 为有限数字；`forMs` 为持续阈值时间（0–3,600,000 ms）。缺失或非数值的遥测（例如无 GPU 时的 `gpuLoad`）不会触发条件。
  - `"type": "processRunning"`：`name` 为进程名（不区分大小写，按当前快照的 Top 进程列表检查）；可配合 `forMs`。
- `cooldownMs`：两次触发间的最小间隔（0–7 天）；`forMs` 未满足时重置持续计时。评估由动作规则线程在每次遥测快照到达时执行；默认遥测间隔约 2 秒，所以 `forMs` 的精度也约为一个遥测拍。
- 规则是用户在本地配置文件中**预先授权**的自动化：触发时不逐次弹确认框；API、动作中心和 AI 都不能创建或启用规则。只有手动编辑 `actions.json` 并显式打开两个开关才会生效。
- 规则触发的动作仍走同一白名单/校验/审计与 dry-run 路径；若白名单目标被删除，规则会写入失败审计而不会绕过。

## 4. 确认、dry-run 与审计

### 4.1 原生确认

- 交互执行（动作中心按钮、`POST /api/actions/run`、聊天/语音命令）调用 `MessageBoxW`，标题 `CLT // ORBITAL — 确认本地动作`，来源（动作中心 / 对话命令 / 桌面 AI 助手语音）、完整动作摘要、是否将启动本机程序/脚本的警告，默认按钮为“否”。
- token/Origin 只决定请求能否到达 API；即使持有共享 token 也必须通过这个原生确认。动作引擎同时只允许一个待确认动作（互斥 gate），避免确认提示堆叠。
- `--dry-run-controls` 下不弹确认、不调用真实系统 API，返回带“演练模式”的结果并照样写审计；`/api/actions` 的 `dryRun`/`nativeConfirmation` 字段公开这一状态。生产启动不会设置 dry-run。
- 取消后审计 `cancelled=true, ok=false`，结果消息为“用户取消了动作，未做任何更改”。

### 4.2 审计

- 内存保留最近 200 条；`GET /api/actions` 的 `audit` 以最新在前返回。JSONL 持久化到配置同目录的 `actions-audit.log`；文件超过约 2 MB 时轮转为 `actions-audit.log.1`。
- 每条包含 `id, ts, source, kind, summary, ok, cancelled, dryRun, message, rule(可选)`。
- `openUrl` 的审计摘要移除查询串与 fragment，避免把粘贴链接里的临时 token 持久化；确认框仍显示将要打开的完整 URL。
- 日志/响应不包含 API Key 或共享 token 明文；源码中不做 shell 字符串拼接。

## 5. 动作中心与 AI/语音命令

### 5.1 动作中心

Companion Center 新增“动作中心”按钮；托盘菜单新增 `Open Actions Center`。它打开 `http://127.0.0.1:<aiPort>/#actions`（仍需要本地 token 解锁 AI 控制台）并弹出动作面板：

- 音量滑杆、静音/取消/切换、电源计划、媒体键、Windows 设置页、锁定、http/https URL。
- 已批准应用/脚本按钮（来自 `actions.json`）。
- 当前 `automationEnabled`、规则列表（启用/停用与条件→动作摘要）、最近审计、配置路径与严格语音命令示例。
- `DRY RUN · 演练模式` 标签在 dry-run 启动时可见；`重新加载配置` 重新读取用户手改的 `actions.json`。
- 界面提示“每次点击都会先弹出 Windows 原生确认框”；按钮调用的是同一个 `/api/actions/run` 路径。

### 5.2 桌面语音与对话命令

`POST /api/chat` 在进入模型厂商逻辑前，先用 `ActionEngine::interpret_command()` 匹配严格命令；桌面语音回合最终也通过同一 `/api/chat` 路径，所以语音、控制台输入与 API 客户端行为一致。

支持的命令示例（大小写/空格/末尾标点容忍；可带“请帮我”等前缀）：

- `把音量调到 35` / `set volume to 35`、`静音`、`取消静音`、`切换静音`
- `下一首`、`上一首`、`播放暂停`、`音量调高`、`音量调低`
- `切换到高性能模式` / `切换到节能模式` / `切换到平衡模式`
- `打开 https://example.com`、`锁定电脑`
- `打开应用 notepad`、`运行脚本 cleanup`（按 `actions.json` 中 id 或 label 匹配）
- `打开通知设置`、`打开声音设置`、`打开专注助手`（打开 Windows 设置页，不直接改专注状态）

未匹配的文本会原样交给已选语言模型。**语言模型不能调用任何动作**：它的回答只作为普通文本流式返回，不会进入动作引擎；本地动作结果则以正常 NDJSON `delta`/`done` 事件返回（`provider="local"`, `model="actions"`），因此控制台、HUD 与语音播报能显示统一状态。动作命令在厂商/模型未配置时也能由 `/api/chat` 处理；控制台输入框仍按既有规则要求先选择模型。若选择云端 STT，语音转写阶段仍可能把这句话的临时录音发给所选转写厂商，这是识别设置本身的行为；匹配后的动作文本不会再发给聊天模型。

## 6. HTTP API

全部接口在 `127.0.0.1:<aiPort>`、沿用 Origin 过滤与 `X-CLT-AI-Token`（未带 token → 401），仅当 `--allow-actions` 或完整功能入口启用：

| 方法/路径 | 说明 |
|---|---|
| `GET /api/actions` | `ok, enabled, dryRun, nativeConfirmation, automationEnabled, configPath, auditPath, configError, catalog, apps, scripts, rules, audit, commands`；未启用时返回 `{ok:true, enabled:false}` |
| `POST /api/actions/run` | 请求体是 `ActionRequest` 对象（如 `{"kind":"setMute","muted":true}`）；字段校验失败 → 400；原生确认后执行；返回 `ExecutionOutcome`（200，`ok=false`/`cancelled=true` 为业务结果） |
| `POST /api/actions/reload` | 重新读取 `actions.json` 并返回最新 payload；配置损坏时保留旧配置并返回 `configError` |

- 未知字段会被 Serde 拒绝；未启用动作时 `/api/actions/run` 返回 403；动作请求与结果不包含 token/Key。
- 原 companion `clt-hud` WebSocket 不受影响；`hello` 在可信 Origin + token 下会额外通告 `actions` 能力，但 HUD 当前不依赖它。

## 7. 限制与安全检查清单

- 动作引擎只做白名单内的事情，**不提供任意 shell/命令行执行**；要在规则中使用脚本，必须先手动把该 `.ps1`/`.exe` 写进 `actions.json`。
- 脚本与应用以管理员权限运行（完整功能入口会自提升）；只加入完全可信的路径，执行前原生确认会显示完整路径与警告。
- 不直接修改 Windows 专注助手/勿扰状态；`openSettings notifications/focus` 只打开设置页。也不修改通知开关、注册表、防火墙或安全策略。
- 音量只控制默认输出端点的系统音量，不提供按应用混音、输入音量或设备切换。
- `openSettings` 的 URI 是固定白名单；`openUrl` 只允许 http/https 且禁止 URL 内嵌用户名/密码。
- 规则在遥测线程之外独立评估；默认每 2 秒快照一次。`processRunning` 只检查快照里的 Top 进程，不是全系统进程枚举。
- 动作中心仅在完整功能入口或显式 `--allow-actions` 下启用；legacy Node 后端没有该能力，其 `GET /api/actions` 会返回 `{ok:true, enabled:false, unsupported:true}`，界面明确说明不支持，不会伪造动作能力或让浏览器收到 404 console error。
- 原生确认框、管理员脚本运行与自动规则的真实系统副作用无法在无头 CI 中全部验证；本机已用 GUI 测试点击“否”验证了确认拦截与审计，真实执行由用户在有意义的动作上首次确认。

## 8. 自动化测试

- `actions::tests`：默认配置创建、严格命令解析与问题文本放行、白名单拒绝/未知字段/带凭据 URL、确认拒绝不执行且有审计、dry-run 接受且不执行真实副作用、配置损坏回退、持续 `forMs` 与冷却、`processRunning` 与缺失指标。
- `ai_bridge::tests`：动作 API token 门禁、dry-run 执行与审计、未知字段 400、白名单动作未启用返回 403、`/api/chat` 本地命令在无厂商配置时返回合法 NDJSON 并驱动状态。
- GUI 测试：在 Medium Integrity 隔离环境中确认原生确认框标题、拒绝按钮、取消结果与审计，同时验证动作中心按钮与 `nativeConfirmation=true`。
- Rust 总测试数、最终 verify 日志与 WE 同步结果见 [07 · 验证报告](07-verification.md) 的 v3.0.0 小节。
