# CLT // ORBITAL — Local Companion

> 本地优先的 Windows 遥测伴侣。它通过回环 WebSocket 把真实系统指标提供给 **CLT // ORBITAL Live HUD**（Wallpaper Engine Web 壁纸）或任何兼容 `clt-hud v1` 的客户端；可选媒体控制和显式开启的 Windows Toast 通知桥。  
> 本仓库只包含伴侣组件；壁纸本体不在此仓库中。

A local-only Windows telemetry companion for the **CLT // ORBITAL Live HUD** Wallpaper Engine web wallpaper and compatible `clt-hud v1` WebSocket clients.

## 特性

- **真实本机遥测**：CPU 负载、GPU 负载/显存占用、内存、系统盘容量与磁盘 IO、网络速率、默认网关延迟/抖动、活动端口、Top 进程、前台窗口、电池。
- **可选真实 CPU 温度**：普通权限下尝试 ACPI 热区；AMD Ryzen ＋已安装的 AMD Ryzen Master SDK 可通过管理员模式读取封装温度。
- **媒体播放控制**：兼容壁纸的媒体面板可通过伴侣发送上一首、播放/暂停、下一首、音量−、静音、音量+（无需管理员权限）。
- **可选 Windows 系统通知**：使用 `--notifications` 显式开启后，通过 Windows 通知监听把启动后新到的 Toast 文本送入兼容壁纸的信号流；默认关闭，启动前已有通知不读取。
- **回环 only**：只监听 `127.0.0.1:17890`，不开放局域网或公网；无云端、无账号、无遥测上传、无自动更新。
- **可选 token**：需要通过壁纸传入共享 token 时使用 `?token=…`；没有 token 时仅接受本机连接。
- **明确边界**：系统通知默认不读取，仅在 `--notifications` 时读取新到的 Toast；始终不读取 IM、邮件、日历、剪贴板、键盘输入或屏幕内容；不安装服务或驱动。只有收到白名单控制指令时才发送系统媒体键/音量键。

## 要求

- Windows 10/11。
- [Node.js](https://nodejs.org/) ≥ 20（实测 Node.js 26）。
- Windows PowerShell 5.1（Windows 内置）。
- 使用 `--notifications` 时，还需要当前 Windows 环境允许 `UserNotificationListener`（Toast）访问；不可用时伴侣会记录原因并继续以无通知模式运行。
- 只有需要 **AMD Ryzen CPU 温度** 时才需要：本机已安装的 AMD Ryzen Master SDK（由 AMD 或主板厂商软件提供；本仓库不分发）。

## 快速开始

1. 下载本仓库（GitHub 页面 **Code → Download ZIP** 或 `git clone`）。
2. 在解压后的目录打开终端，安装唯一依赖：

   ```powershell
   npm install
   ```

3. 普通权限（大多数指标可用）：

   ```powershell
   npm start
   ```

   或双击 [`start-companion.cmd`](start-companion.cmd)，保持弹出的窗口打开。

4. 在兼容壁纸中启用“连接本地伴侣”。默认连接地址为：

   ```text
   ws://127.0.0.1:17890
   ```

   连接成功后，兼容壁纸媒体面板的上一首、播放/暂停、下一首、音量−、静音、音量+ 会自动启用；未连接伴侣时按钮保持禁用。

5. （可选）启用真实 Windows 通知：关闭普通窗口，改为：

   ```powershell
   npm start -- --notifications
   ```

   日志出现 `Windows notifications: live` 后，兼容壁纸会收到启动后新到的 Toast 通知；启动前已有的通知不会重放。需要 Windows 已允许通知访问；如果日志提示不可用，通知保持模拟，其他遥测不受影响。

6. 要启用 AMD Ryzen CPU 温度，关闭普通窗口，改为：

   ```powershell
   npm run companion:admin
   ```

   或双击 [`start-companion-admin.cmd`](start-companion-admin.cmd)，在 UAC 提示中允许。管理员模式只解锁温度读取，仍只监听回环地址。

> `npm run companion:admin` 需要仓库自带脚本；如只使用普通 Node 命令，请在“以管理员身份运行”的终端里执行 `npm start`。

### 只采集一帧（调试）

```powershell
npm run once
```

它会打印一帧 JSON（包含主机名、账号名、局域网 IP、进程/窗口标题等本机信息）。**公开贴出输出前请先脱敏。**

## 命令行选项

| 选项 | 默认 | 说明 |
|---|---|---|
| `--port <1024-65535>` | `17890` | 回环 WebSocket 端口（环境变量 `CLT_COMPANION_PORT`）。 |
| `--token <text>` | 空 | 可选共享 token（环境变量 `CLT_COMPANION_TOKEN`）；启用后客户端 URL 必须带 `?token=…`。 |
| `--interval <ms>` | `2000` | 采样周期，1000–10000 ms（环境变量 `CLT_COMPANION_INTERVAL`）。 |
| `--latency-host <host|none|auto>` | `auto` | ICMP 延迟探测目标；`auto` 仅探测默认网关，`none` 完全关闭（环境变量 `CLT_COMPANION_LATENCY_HOST`）。 |
| `--once` | false | 打印一帧快照后退出。 |
| `--no-controls` | false | 禁用媒体控制通道：不通告 `controls` 能力，不启动媒体 helper，壁纸端按钮禁用。 |
| `--dry-run-controls` | false | 仅测试用：接受控制指令并记录日志，但不注入任何键。 |
| `--notifications` | false | 显式启用 Windows Toast 通知桥：只转发启动后新到的 Toast（应用名、标题、正文）；启动前已有通知仅用于身份去重，不读取正文。默认关闭。 |
| `--notifications-test` | false | 仅测试用：不通告/读取真实 Windows 通知，只在客户端发送 `test-notification` 时生成合成通知事件。普通使用不要带此参数。 |
| `--verbose` | false | 输出连接/断开与 helper 诊断信息。 |
| `--help` | — | 显示帮助。 |

```powershell
npm start -- --port 17890 --interval 3000 --latency-host none --verbose
npm start -- --token "use-a-long-random-token"
npm start -- --notifications
node companion/server.mjs --help
```

默认的延迟探针指向本机默认网关，不会访问公网。把 `--latency-host` 设为你指定的外网地址会产生相应 ICMP 流量；不需要时请使用 `none`。

## CPU 温度（AMD Ryzen）

很多 AMD 桌面主板不向 Windows 暴露 ACPI 热区，普通权限读取温度会得到 `null`，壁纸显示 `--`。这不是渲染故障，程序不会用随机值冒充真实温度。

管理员模式会：

1. 检查本机已安装的 AMD Ryzen Master SDK CLI（典型路径：`<ProgramFiles>\AMD\RyzenMasterSDK\AMDRyzenMasterCLI\bin-prebuilt\AMDRyzenMasterCLI.exe`）。
2. 验证它的 Authenticode 签名由 Advanced Micro Devices 签发。
3. 调用 `AMDRyzenMasterCLI.exe --api GetPMTableData`，从输出解析 `GetCurrentTemperature ... <数值> Celsius`。
4. 启动时读一次，之后每 4 个采样拍读取一次；单次最长等待 5 秒，只接受 `-20..150°C`。

说明：

- 管理员模式会以管理员令牌运行 Node 进程和采样脚本。请只在需要温度时使用；普通模式无需管理员权限。
- SDK CLI 不随本仓库分发，使用须遵守本机 AMD SDK 的许可。本仓库不安装驱动或服务。
- `GPU 温度`、`CPU 频率` 当前不采集，始终为 `null`。
- 非 Ryzen、未安装 SDK、CPU 不受 SDK 支持、签名校验失败或 UAC 被拒绝时，温度保持 `null` / `--`。

## 媒体控制

Wallpaper Engine 的 Web 媒体集成只提供只读监听（标题/艺术家/封面/播放状态/时间线），没有播放控制接口。要让兼容壁纸的媒体面板按钮生效，需要使用本伴侣：

- 支持动作：`prev`（上一首）、`next`（下一首）、`playpause`（播放/暂停）、`voldown`（音量−）、`mute`（静音切换）、`volup`（音量+）。
- 客户端发送 `{"protocol":"clt-hud","v":1,"type":"control","action":"next"}`；服务端只接受以上六种动作，其余丢弃，并串行转发给一个隐藏的 PowerShell helper。
- helper 使用 Win32 `keybd_event` 注入 Windows 媒体键/音量键；普通权限即可，不读取键盘、屏幕或音频。仅当连接客户端发送控制指令时才按键。
- 禁用控制可使用 `--no-controls`（或 `npm start -- --no-controls`）；`--dry-run-controls` 仅用于测试/集成验证，不会真的按键。
- 音量按钮使用系统音量键，步进由 Windows 决定；本工具不读取或显示当前音量，也不提供进度拖动。部分播放器、远程桌面/锁屏会话或禁用媒体键的环境可能不响应系统媒体键。
- 启用 token 后，控制指令同样要求认证；请只允许可信的本机客户端连接。

## Windows 系统通知（可选）

Windows 通知读取是**显式 opt-in**；默认 `npm start` 不读取通知。

- 启用：`npm start -- --notifications`。该功能使用 Windows 的 `UserNotificationListener`（Toast 类型），普通权限即可查询/请求系统授权，不需要管理员权限。
- 启动时已有的通知：`notifications.ps1` 只读取它们的应用 ID / 通知 ID / 创建时间作为基线，用于避免重放；**不会读取标题或正文**。
- 运行期间的新通知：约每秒轮询当前操作中心，提取应用显示名和 Toast 文本（第一个文本为标题、其余用 ` · ` 连接为正文），以 `events` 消息中的 `notification` 桶发给兼容客户端。图片、按钮、输入框等非文本内容不会提取；无文本 Toast 会被跳过。
- 能力发布：通知 helper 就绪后，服务端会将 `hello.data.eventBuckets` 更新为 `["notification"]`、在 `capabilities` 中通告 `notifications`，并向已连接客户端重新发送 `hello`。权限被拒、接口不可用或 helper 退出时，服务端不会再通告该桶，遥测和其他功能继续运行。
- 兼容壁纸端会清除旧的同桶模拟通知，再把真实通知标为「宿主」来源；事件面板来源变为「混合」，其他消息桶仍为模拟。若客户端自行接入，请确保同样处理来源标注。
- 范围限制：只处理启动后新出现、仍在操作中心的 Toast；启动前已有、已关闭/清除、helper 重启期间错过或仅原地更新且身份未变的通知不保证出现。只支持 Toast 类型，不读取 IM/邮件/日历/剪贴板。
- 隐私：通知正文只经本机回环发出，不写磁盘、不发外网、默认不打印到终端（`--verbose` 也不打印正文）。通知文本可能包含验证码、姓名、地址等敏感信息；兼容壁纸应开启脱敏和黑名单。默认应用黑名单只覆盖少数密码管理器，请按需要调整。
- 权限排查：若日志显示 `Windows notifications unavailable (access-denied/access-unspecified/winrt-unavailable)`，通知不会被读取；请检查 Windows 通知权限/当前会话是否支持该 WinRT API 后重启伴侣。`--notifications-test` 仅供自动化测试，不读取真实通知。

## 隐私与安全

- 只用回环 WebSocket，没有账号系统、分析统计、崩溃报告或自动下载。
- 默认不读取通知；仅显式 `--notifications` 时读取启动后新到的 Windows Toast 文本（启动前已有通知只用于身份去重）。不读取 IM、邮件、日历、剪贴板、键盘、屏幕或文件内容。
- 不监听键盘；媒体控制只在收到壁纸的白名单动作时注入系统媒体键/音量键，`--no-controls` 可完全关闭。
- 不写入遥测历史；不安装服务/驱动/开机启动项。
- 通知 helper 不保存通知正文；内存中最多保留 512 个已见通知身份用于去重，退出即清空。窗口/通知文本会发送到本机回环客户端，请使用兼容壁纸的脱敏/隐私模式。
- **窗口标题和应用名可能包含敏感信息**，它们会发送到本机回环客户端。请使用兼容壁纸的脱敏/隐私模式；不要把含本机信息的 `npm run once` 输出发到公开 Issue。
- 可选 token 通过回环 URL 查询参数传递，默认不写入日志。不需要 token 时请勿在不可信的本机环境中开放其他端口转发。
- 完整的采集清单、管理员模式风险和仓库隐私约定见 [`PRIVACY.md`](PRIVACY.md)。

## 客户端协议

WebSocket 消息为 UTF-8 JSON，协议名 `clt-hud`、版本 `1`。服务端会在连接时发送 `hello` 与最近一次 `snapshot`，默认每 2000 ms 推送一次快照；支持 `ping`/`pong` 和白名单 `control` 动作。控制能力通过 `hello.data.capabilities` 中的 `controls` 通告；通知桥就绪后会重新发送携带 `notifications` 能力与 `eventBuckets:["notification"]` 的 `hello`，并通过 `events` 消息推送通知事件。字段、示例与限制见 [`PROTOCOL.md`](PROTOCOL.md)。

本仓库只实现采集端。壁纸端应自行执行字段钳制、HTML 转义以及隐私脱敏——伴侣传来的文本不等于可以直接信任的 HTML。

## 测试

```powershell
npm test
```

测试仅在 Windows 上运行：通过 Windows PowerShell 解析 AMD CLI 输出样例并检查使用 `GetPMTableData`；以 `-DryRun` 检查媒体控制 helper 的六动作白名单；以 `-SelfTest` 检查通知 helper 的事件形状、文本清理与长度边界。测试不会启动 AMD CLI、不会触发 UAC、不会读取真实温度、不会读取真实通知，也不会注入任何媒体/音量键。

## 目录结构

```text
.
├─ companion/
│  ├─ server.mjs          WebSocket 服务、token、心跳/背压
│  ├─ telemetry.ps1       常驻 PowerShell 采样器
│  ├─ amd-temp.ps1        可选的 AMD Ryzen Master SDK 温度桥
│  ├─ media-control.ps1   媒体/音量键控制 helper
│  ├─ notifications.ps1   可选的 Windows Toast 通知桥（--notifications）
│  └─ start-elevated.ps1  UAC 启动器
├─ tests/
│  ├─ amd-temp.test.mjs   温度输出解析测试
│  ├─ media-control.test.mjs 媒体控制白名单 dry-run 测试
│  └─ notifications.test.mjs 通知 helper 自测
├─ start-companion.cmd    普通权限启动
├─ start-companion-admin.cmd 管理员温度模式启动
├─ package.json
├─ PRIVACY.md
├─ PROTOCOL.md
└─ LICENSE
```

## English quick start

1. Install Node.js 20+ on Windows 10/11.
2. Download this repository and run `npm install`.
3. Double-click `start-companion.cmd` (or run `npm start`). Keep the window open.
4. Enable the local companion in a compatible wallpaper; the default endpoint is `ws://127.0.0.1:17890`.
5. (Optional) Enable Windows toast notifications with `npm start -- --notifications`. Notifications already present at startup are ignored; access must be allowed by Windows. If the log reports notifications as unavailable, telemetry still works and the event feed stays simulated.
6. For AMD Ryzen CPU temperature, close the normal companion and run `start-companion-admin.cmd` as administrator through the UAC prompt. GPU temperature and CPU frequency are not collected.

When connected, compatible wallpapers can use the companion to send previous/next, play/pause, volume down/up and mute actions as Windows media/volume keys. Use `--no-controls` to disable this channel completely. Notifications are off by default; with explicit `--notifications`, only newly arriving Windows toast notifications are read after startup. Messages, mail, calendar and clipboard are never read. The companion binds to `127.0.0.1` only. See [PRIVACY.md](PRIVACY.md) and [PROTOCOL.md](PROTOCOL.md).

## 许可与声明

- 代码采用 MIT License，见 [`LICENSE`](LICENSE)。
- 依赖 [`ws`](https://github.com/websockets/ws)（MIT）。本仓库不分发 AMD SDK、Wallpaper Engine 或 Windows 组件。
- 本项目与 Valve、Wallpaper Engine、AMD、Microsoft 无隶属或官方背书关系；相关名称仅用于说明兼容性。
- CPU 温度读取依赖用户自行安装的 AMD Ryzen Master SDK。请遵守你与本机软件相关的许可条款。
