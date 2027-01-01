# 04 · 可选本地伴侣采集器（Companion Daemon）

> **v2.0.0 默认实现更新：** 默认 03 已改用原生 Rust 后台 `clt-backend.exe`，协议、token、遥测字段、控制与 AI Bridge/语音能力保持兼容；本文中 `telemetry.ps1`、`eventlog.ps1`、`start-elevated.ps1` 等 PowerShell 实现及 Node 命令是 legacy 回退/对照路径，不再是默认后台。原生模块、原生 Windows API 与验证证据见 [09](09-rust-backend-migration.md) 与 [rust/README.md](../rust/README.md)。

> **v2.4.0 伴侣界面更新：** 默认 03 的 Rust 启动器现在嵌入原创品牌图标、在独自拥有控制台时隐藏 `--tray` 的黑色窗口，并在启动时自动显示原生 **Companion Center**（服务状态、双进程解释、打开 AI 控制台、复制共享令牌、打开日志、重启、退出）。托盘单击/双击或右键 `Open Companion Center` 可重新打开，关闭窗口只隐藏。下文描述的 PowerShell/WinForms/Node 托盘宿主属于 legacy 回退，只有手动回退时才会出现，**没有** Companion Center；默认行为与限制见 [12](12-companion-ui.md)。

> **v2.5.0 单进程更新：** 默认 Rust 伴侣现在在**同一个 `clt-backend.exe` 进程**内运行托盘/Companion Center 主线程与本地服务线程；任务管理器只有一个同名进程，`重启服务` 保持 PID 不变。“服务状态/双进程解释”的旧窗口文案已改为“为什么只看到一个进程？”。AI 语音不再有独立托盘图标：`Ctrl+Alt+Space` 或 HUD 的 AI 按钮触发；下文 Node/PowerShell 回退中的多进程结构、`Talk to AI` 语音托盘和 helper 父 PID 看门狗仍然只属于 legacy 回退。默认行为见 [12](12-companion-ui.md)。

> **v2.6.0 独立 GUI 入口更新：** 默认入口不再是 `03` 脚本：直接双击已安装的 GUI exe 或桌面 `CLT ORBITAL` 快捷方式（无参数）即启动完整 Companion，自动请求 UAC；`npm run rust:install` 写入项目根 `project-root.txt` 并创建桌面快捷方式，支持从任意位置启动。单进程/单托盘、同 PID 重启服务与 `Ctrl+Alt+Space`/HUD AI 触发保持不变。`03-启动完整功能伴侣.cmd` / `.vbs` 仅保留兼容；CLI/服务参数仍可通过 `npm run rust:run -- ...` 或直接调用已安装 exe 使用。下文 Node/PowerShell 的多进程宿主、`03` 依赖检查与托盘说明属于 legacy 回退或历史；当前入口、终端行为与边界见 [12](12-companion-ui.md)。

> **v3.0.0 原生动作与 Mini HUD 更新：** 默认 Rust 伴侣新增 `actions.rs` 动作层（10 类白名单动作、原生 Windows 确认默认“否”、dry-run、审计、`actions.json` 规则与 AI/语音本地命令路由）、可选同进程 `CltMiniHud`（置顶/穿透/全屏隐藏/可拖动，偏好 `ui.json`）、开始菜单/卸载脚本、登录自启动计划任务选项与 `--check-update`。Companion Center 现为 7 按钮（新增“动作中心”“迷你 HUD”）。这些能力只在 Rust 伴侣/AI 控制台侧；legacy Node/PowerShell 回退没有动作引擎或 Mini HUD，下文关于 Node 多进程结构、PowerShell helper 与 03 依赖检查的说明仍只属于 legacy 回退。协议、token、遥测数据面保持兼容；详见 [13](13-native-actions.md)、[14](14-native-hud-and-desktop.md) 与 [12](12-companion-ui.md)。

> **v2.1.0 遥测新增：** 快照的 `metrics` 增加 `cpuCoreLoads`（最多 64 个按逻辑处理器顺序的 0–100 负载；Rust 取 `sysinfo` 每核 `usage()`，Node 回退取 PDH `Win32_PerfFormattedData_PerfOS_Processor` 的编号行）；`processes` 从 Top 28 扩到 Top 40（前端与协议上限均为 40），供 `realtime64` 预置的 16 个逐核通道与 34 个 CPU 排名通道使用。`cpuCoreLoads` 缺失时 Rust 反序列化默认空数组，旧快照/旧伴侣仍兼容；前端协议会过滤非有限值、截断到 64 并钳制到 0–100。

> 定位：**可选**的本机采集进程，通过 `ws://127.0.0.1` 向壁纸提供真实系统遥测，并可选用媒体键控制、受保护的进程结束、按需网络诊断、Windows Toast 通知桥、v1.9.0 的本机阈值告警与 Windows 事件日志新记录、本地 AI Bridge 与桌面 AI 助手语音。默认完整功能入口以隐藏托盘宿主运行，不保留常驻 CMD 窗口。它**不在 `wallpaper/` 内**，纯壁纸端没有伴侣时仍完整可用（音频频谱 + 媒体信息 + 明确标注的模拟流）。上架创意工坊时不要把它打进壁纸文件夹。

## 1. 组成与运行

```text
companion/
├─ server.mjs      ← Node 进程：WebSocket 服务、token 校验、心跳/背压、子进程守护
├─ telemetry.ps1   ← 单个常驻 Windows PowerShell 进程：交错采样真实指标，按行输出 JSON
├─ amd-temp.ps1    ← 可选：调用本机已安装的 AMD Ryzen Master SDK CLI 读取 CPU 温度
├─ media-control.ps1 ← 可选：媒体面板按钮使用的媒体键/音量键 helper
├─ process-control.ps1 ← 可选：显式 --allow-process-control 时按 PID+名称校验并结束非保护进程
├─ net-probe.ps1   ← 可选：按需网络诊断（Ping/DNS/TCP）；HTTP 探测由 server 调用系统 curl
├─ notifications.ps1 ← 可选：显式 --notifications 时读取新到的 Windows Toast 通知
├─ localEvents.mjs ← v1.9.0：真实遥测的持续阈值/锁存/冷却监控（security 桶，`CLT Monitor`）
├─ eventlog.ps1    ← v1.9.0：显式 --local-events 时只读取新到的 System/Application Critical/Error
└─ start-elevated.ps1 ← v1.9.0：UAC + 隐藏 WinForms 托盘宿主（无 -Tray 时为诊断控制台）
../ai/            ← 可选 AI Bridge（--ai-bridge 时由 server.mjs 动态导入；控制台、厂商适配器、assistant.mjs、assistantVoice.mjs、assistant-voice.ps1、vendor/msedge-tts）
```

依赖：Node.js ≥ 20（使用内置 `node:util.parseArgs` 与 `node:readline`）、`ws`（已在根 `package.json` 依赖中；神经朗读另用 vendored MIT `msedge-tts` 及其 axios/ws 等依赖）；Windows 10/11 自带的 Windows PowerShell 5.1。手动 `npm run companion` 默认不需要管理员权限；根目录的 `03-启动完整功能伴侣.cmd`（或 `03-启动完整功能伴侣-托盘.vbs`）会请求一次 UAC，随后以隐藏 PowerShell/WinForms 托盘宿主在后台运行 Node，并以管理员权限**同时启用全部当前能力**（CPU 温度尝试、通知、本地阈值告警/事件日志、媒体控制、进程控制、网络诊断、AI Bridge、桌面 AI 助手语音）。**不再保留常驻 CMD 窗口**；.cmd 批处理自身会极短闪一下，`.vbs` 方式不闪批处理窗口。托盘宿主创建 `Local\CLT-ORBITAL-CompanionTray` 单实例互斥量，并通过 `--parent-pid` 让 Node 在宿主异常消失时自行退出。日志位于 `%LOCALAPPDATA%\CLT-ORBITAL\logs\`：`companion.log` 与 `companion.err.log` 是当前两份输出，每次启动时轮转，每个流保留最近 5 份旧日志。共享 token 通过托盘菜单 `Copy Shared Token` 复制，不再在窗口打印；设置 `CLT_COMPANION_VERBOSE=1` 可给 Node 加 `--verbose`。不带 `-Tray` 的旧可见控制台模式仍保留，仅作手动诊断。本项目不安装驱动或服务。Edge 神经朗读首次使用时需要联网访问微软语音服务；它和云端转写均为可选，默认本机识别与可切回的本机朗读不依赖额外密钥。`03-启动完整功能伴侣.cmd` 启动前用 `scripts/check-deps.mjs` 检查全部直接运行时依赖与锁文件，缺失或过期时先执行 `npm install`；还会检查 17890/17891 上的旧 CLT 进程并仅在确认后停止，非 CLT 进程不会被结束。托盘模式下这些确认使用系统 MessageBox；依赖安装期间宿主尚无托盘图标。

```powershell
npm install
npm run companion                         # 基础模式：127.0.0.1:17890，2000 ms 周期，无 token/通知/进程控制
npm run companion -- --port 17890 --token "my-secret" --interval 2000 --verbose
npm run companion -- --notifications      # 可选：显式启用 Windows Toast 通知桥
npm run companion -- --local-events       # 可选：真实遥测阈值 + 新到的 System/Application 错误日志
npm run companion -- --allow-process-control --token "my-secret"  # 可选：解锁进程结束（必须同时使用 token）
npm run companion -- --token "my-secret"  # 同样解锁按需网络诊断（net-probes）
npm run companion -- --ai-bridge --token "my-secret"  # 同时启动本地 AI Bridge/控制台（默认 17891）
npm run companion -- --ai-bridge --ai-port 17892 --token "my-secret"  # 自定义 AI 端口
npm run companion -- --ai-bridge --assistant --token "my-secret"  # 再加桌面 AI 助手（Ctrl+Alt+Space、托盘；默认神经朗读 + 本机识别，可在控制台改）
npm run companion:once                    # 采集一帧并打印 JSON 到终端（调试/回归）
node companion/server.mjs --help
# 完整功能：先从旧伴侣托盘菜单退出，再双击根目录 03-启动完整功能伴侣.cmd（或 -托盘.vbs）并允许 UAC
#（同一启动器会自动带上 --notifications --local-events --allow-process-control --ai-bridge --assistant --token）
```

| 参数 | 默认 | 说明 |
|---|---|---|
| `--port` | `17890`（环境变量 `CLT_COMPANION_PORT`） | 1024–65535；**只绑定 `127.0.0.1`**。 |
| `--token` | 空（`CLT_COMPANION_TOKEN`） | 可选共享令牌；非空时 URL 必须带 `?token=...`，否则以 WebSocket close code 1008 关闭，不发送任何数据。 |
| `--interval` | `2000` ms（`CLT_COMPANION_INTERVAL`） | 1000–10000；2 s 是默认值，笔记本/省电场景建议 3000–5000。 |
| `--latency-host` | `auto`（`CLT_COMPANION_LATENCY_HOST`） | `auto` 探测默认网关；`none` 完全关闭 ICMP；也可填指定主机。**默认不会向公网发 ping**。 |
| `--once` | false | 采集一帧打印后退出。 |
| `--no-controls` | false | 关闭媒体控制通道：不在 `hello.capabilities` 中通告 `controls`，壁纸端控制按钮禁用。 |
| `--dry-run-controls` | false | 仅用于测试：媒体动作只写日志不注入键；进程结束交给 helper 的 `-DryRun` 做身份校验但不真正终止进程。 |
| `--allow-process-control` | false | 显式允许壁纸结束非关键本机进程；**必须同时提供非空 `--token`**。仅在已连接、token 正确且来源允许的客户端上通告 `process-controls` 并接受 `kill-process` 请求。默认关闭。 |
| `--notifications` | false | 显式启用 Windows Toast 通知桥：启动后在通知访问可用时通告 `notification` 桶并推送**新到**通知；启动前已有通知仅用于去重，不读取正文。默认关闭。 |
| `--notifications-test` | false | 仅用于自动化测试：不通告/读取真实 Windows 通知；通告通知桶，客户端发送测试消息时才生成合成事件。普通使用不要带此参数。 |
| `--local-events` | false | v1.9.0：显式启用无需账号的本机真实事件源。`HealthEventMonitor` 只在 `source=live` 的真实遥测上评估持续阈值；`eventlog.ps1` 只推送启动后新到的 System/Application Critical/Error 记录（不读 Security 日志）。两者共用现有 `security` 桶并在 `hello` 通告；不新增 WE 属性。默认关闭，`03` 完整启动器会自动启用。 |
| `--local-events-test` | false | 仅用于自动化测试：通告 `security` 桶并接受 `test-local-event` 测试消息，不启动事件日志 helper、不读取真实日志，也不评估真实阈值。普通使用不要带此参数。 |
| `--parent-pid <pid>` | 空 | 可选监督进程看门狗：每 3 秒检查该 PID，父进程消失时清理子进程并退出。托盘宿主会自动传入自己的 PID；手动运行不需要设置。 |
| `--ai-bridge` | false | 同时启动本地 AI Bridge 与厂商控制台（默认 `127.0.0.1:17891`）。需要非空 `--token`；缺少 token 或 AI 端口被占用时只在日志报告，遥测照常运行。`03` 启动器会自动启用。 |
| `--ai-port` | `companion.port + 1`（环境变量 `CLT_AI_PORT`） | AI Bridge/控制台的回环端口，1024–65535 且不能等于 `--port`。真实端口通过 `hello.data.aiPort` 告知壁纸；详细协议见 [08](08-ai-bridge.md)。 |
| `--assistant` | false | 在已启用 `--ai-bridge` 且非 `--once` 时再启动桌面 AI 助手：一个隐藏的 Windows PowerShell helper 注册全局 `Ctrl+Alt+Space` 与托盘项，按需启动一次性的本机识别（或云端转写录音）、Edge 神经/本机朗读子进程。不会开机监听麦克风；只有热键、托盘或 HUD AI 按钮触发后才采集一句话。`03` 会自动启用；朗读音色、回答语气、本机/云端识别等在控制台「语音设置」中管理。详见 §2.6。 |
| `--probe-host <host>` | `223.5.5.5` | 按需「公网 Ping」的 ICMP 目标（也支持 `CLT_NET_PROBE_HOST`）。仅在设置 token 且用户点击时发送。 |
| `--probe-dns <host>` | `example.com` | 按需 DNS A 记录查询与 TCP 443 探测的目标主机（`CLT_NET_PROBE_DNS`）。 |
| `--probe-url <url>` | `https://example.com/` | 按需 HTTP/TLS 探测 URL（`CLT_NET_PROBE_URL`），使用 Windows 自带开源 `curl` 请求。 |
| `--nexttrace-bin <path>` | 自动检测 | 可选、仅 Rust v2.2+：用户自装 NextTrace 可执行文件路径（`CLT_NEXTTRACE_BIN`）；不随项目分发，不自动下载/安装。 |
| `--verbose` | false | 输出连接/断开与 helper 诊断信息。 |

在壁纸侧启用：Wallpaper Engine 右侧栏 →「本地伴侣（可选）」→ 勾选 `companion_enabled`，设置相同端口与 token（若使用）。顶栏链路徽标变为「宿主已连接」，遥测面板来源变为「实时」。未启用任何真实事件源时事件流保持「模拟」；用 `--notifications` 启动且 Windows 通知访问可用后，通知桶的来源标为「宿主」并清除旧的同桶模拟通知；用 `--local-events` 启动后，安全桶同样由真实来源接管并清除旧的同桶模拟事件；两个来源均可独立启用，未接管的桶继续模拟，因此事件面板整体显示「混合」而不是全部实时。进程详情弹窗可查看 PID、CPU、内存、路径与启动时间；只有伴侣同时使用 `--allow-process-control` 与匹配 token 启动后，才会解锁「结束进程」。网络面板可展开链路诊断弹窗；设置共享 token 后按需探测按钮解锁（只点击时发送）。托盘菜单 `Open AI Console` 会在默认控制台 `http://127.0.0.1:<aiPort>/` 打开控制台，输入同一 token 后配置厂商并使用；带 `--assistant` 时 HUD 顶栏会在语音 helper 就绪后出现 **AI** 按钮。详细人工验收见 [03 §9](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤)。

## 2. 真实采集范围与边界

| 领域 | 字段 | 实现 / 频率 | 说明 |
|---|---|---|---|
| CPU | `metrics.cpuLoad` | `Win32_PerfFormattedData_PerfOS_Processor(Name='_Total')`，每拍 | 0–100%。 |
| CPU 温度 | `metrics.cpuTemp` | 先尝试 `root/WMI:MSAcpi_ThermalZoneTemperature`；管理员模式下另用已安装的 AMD Ryzen Master SDK CLI（§2.1） | 多数 AMD 桌面主板不暴露 ACPI 热区，普通权限下为 `null`，UI 显示 `--`；不伪造。 |
| GPU | `metrics.gpuLoad` | `Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine` 最大 `UtilizationPercentage`，每 2 拍 | 0–100%。 |
| 显存 | `gpuModel`, `host.gpuMemBytes`, `metrics.gpuVramUsedPct` | 显卡名 + 注册表 `HardwareInformation.qwMemorySize`；占用取 `GPUAdapterMemory.DedicatedUsage` 最大值，每 2 拍 | 找不到总量时 `gpuVramUsedPct=null`。 |
| 内存 | `memUsedPct/UsedBytes/TotalBytes`, `host.totalMemBytes` | `Win32_OperatingSystem`，每拍 | 字节。 |
| 磁盘容量/IO | `diskUsedPct/UsedBytes/TotalBytes`, `diskReadBps`, `diskWriteBps` | 系统盘 `Win32_LogicalDisk`；`PerfDisk_PhysicalDisk(_Total)`，每 3 拍 | 总磁盘读/写字节/秒。 |
| 网络速率 | `netDownBps`, `netUpBps` | .NET `NetworkInterface.GetIPv4Statistics()` 对默认路由接口取差值 / 实际间隔 | 首次采样为 0；默认接口/网关每 20 拍刷新。 |
| 延迟/抖动 | `netLatencyMs`, `netJitterMs` | .NET `Ping` 至 `LatencyHost`（默认网关），每 2 拍；抖动=最近 8 个样本的总体标准差 | 网关常在局域网内，0 ms 显示为 0 属正常；可改为指定主机。 |
| 端口 | `portCount`, `network.ports[]` | `Get-NetTCPConnection` + `Get-NetUDPEndpoint` 按本地端口+协议聚合，每 6 拍 | 取计数最高的前 8 项；端口数为不同 `协议:端口` 组合数。 |
| 网络链路 | `network.adapter`, `ipv4`, `prefixLength`, `gateway`, `dns[]`, `linkSpeedMbps`, `linkStatus`, `rxBytes`, `txBytes`, `rxPackets`, `txPackets`, `rxPps`, `txPps`, `rxErrors`, `txErrors`, `rxDropped`, `txDropped`, `utilPct`, `lossPct`, `latencyMinMs`, `latencyAvgMs`, `latencyMaxMs`, `latencyTarget`, `tcpConnections`, `tcpEstablished`, `tcpListen`, `tcpTimeWait`, `tcpOther`, `udpEndpoints` | 默认路由接口：.NET `NetworkInterface`（描述/速率/状态/IPv4Statistics）、`Get-DnsClientServerAddress`；延迟统计与丢包来自最近 16 次 Ping 窗口；TCP 状态取自 `Get-NetTCPConnection` | 全部字段有界；新版壁纸端缺失字段时按 `--` 处理以兼容旧伴侣。`utilPct` 按当前上下行速率相对协商带宽估算；`lossPct` 是最近 16 次连续采样窗口的失败比例；TCP/UDP 计数不是抓包结果。 |
| 按需网络诊断 | 客户端 `control.action="net-probe"` 的 `control-result` | 需要非空 token 且在 `hello.capabilities` 通告 `net-probes`；`ping-gateway`/`ping-public` 调用 `net-probe.ps1 -Action ping`，`dns`/`tcp` 分别调用 helper 的 DNS/TCP；`http` 调用 Windows `curl.exe` | 只接受固定 probe 枚举；目标由网关/启动参数 `--probe-host`、`--probe-dns`、`--probe-url` 决定，客户端不能传地址或命令。一次只运行一个探测并带超时；`--dry-run-controls` 返回固定合成结果，不发起网络请求。 |
| 进程 | `processes[0..39]`, `metrics.processCount` | `Win32_PerfFormattedData_PerfProc_Process`，每 3 拍；另用 `Get-Process` 关联 `path` / `startedAt` | CPU% 以逻辑处理器数归一化并钳制 0–100；按 CPU 降序；内存取 `WorkingSetPrivate`。路径/启动时间对 Top 40 行受保护进程可能因权限不足而为空/`null`；最多 28 项，壁纸只展示聚合 Top 6。 |
| 前台窗口 | `activeWindow.app/title` | Win32 `GetForegroundWindow` + `GetWindowText` + 进程名，每拍 | 标题/主机名/账号/IP 的脱敏由壁纸端完成。 |
| Windows 通知（可选） | `events[]` 的 `notification` 桶 | `notifications.ps1` 通过 `UserNotificationListener` 读取 Toast，约每秒轮询；仅 `--notifications` 时启动 | 只转发启动后新出现且仍在操作中心的 Toast 文本；启动时已有通知仅用于身份去重，不读取标题/正文；不支持非 Toast 通知。文本可能敏感，由壁纸端脱敏。 |
| 本机健康告警（v1.9.0，可选） | `events[]` 的 `security` 桶，`app=CLT Monitor` | `localEvents.mjs` 在每个真实遥测快照上评估持续阈值（默认每 2 s）；仅 `--local-events` 时启用 | CPU 负载 ≥90%（3 拍）、CPU 温度 ≥88°C（2 拍）、内存 ≥92%（3 拍）、磁盘 ≥95%（2 拍）；见 §2.7。只接受 `source=live`，不伪造传感器。 |
| Windows 事件日志（v1.9.0，可选） | `events[]` 的 `security` 桶，`app=Windows Event Log` | `eventlog.ps1` 约每 1.6 s 轮询 **System / Application** 的 Level 1(Critical)/2(Error) 新记录；仅 `--local-events` 时启动 | 启动时已有记录只用于 RecordId 基线，不重放；不读取 Security 日志。每批读取各日志最新 16 条错误级记录，合计最多转发 16 条新事件（见 §2.7）。 |
| 网络模式 | `network.mode`: direct/offline/proxy/vpn | 默认路由 + 注册表代理开关/PAC + 接口名关键词（VPN/WireGuard/TUN/Tailscale/Clash 等） | 启发式；代理/PAC 开启优先判为 `proxy`，接口名命中关键词判为 `vpn`。 |
| 电池 | `metrics.batteryPct` | `Win32_Battery.EstimatedChargeRemaining`（初始化一次） | 无电池设备为 `null`（UI 显示交流电）。 |
| 主机 | hostname/os/arch/uptime/cpuModel/cores/threads/account/ip | `Win32_OperatingSystem/ComputerSystem/Processor/VideoController`、环境变量、默认路由接口 IP | OS 字符串保持 Windows 本地语言标题。 |

**不采集**：CPU 频率（`cpuFreqGhz=null`，UI 显示 `-- GHz`）、GPU 温度（`gpuTemp=null`）。v1 不为此引入额外驱动或权限；AMD Ryzen 的 CPU 温度是唯一可选的管理员来源。

**不由本伴侣采集**：微信/飞书/Slack、邮件未读、剪贴板、日历。这些桶在壁纸端继续由 Simulator 提供，并明确标注「模拟」；协议仍可扩展其他事件适配器（见 §5）。**可选的真实事件源**只有三种：显式 `--notifications` 时的新到 Windows Toast、显式 `--local-events` 时的真实遥测阈值告警，以及同一开关下的新到 System/Application 事件日志；完整功能启动器会自动带上这两个参数。事件日志 helper 从不请求 Security 日志，也不会读取 IM/邮件/日历/剪贴板或连接任何账号。

### 2.1 CPU 温度与 AMD Ryzen（可选管理员模式）

- **原因**：不少 AMD 桌面主板不给 Windows 暴露 `MSAcpi_ThermalZoneTemperature`（本机实测返回“不支持”，性能计数器也没有 Thermal Zone 实例）。此时非管理员只能得到 `null`，不是界面渲染 bug；伴侣不会用随机值冒充真实温度。
- **来源**：本机安装的 AMD Ryzen Master SDK 自带 AMD 签名的 `AMDRyzenMasterCLI.exe`（典型路径 `<ProgramFiles>\AMD\RyzenMasterSDK\AMDRyzenMasterCLI\bin-prebuilt\`）。它通过 AMD 内核驱动读取 Ryzen 封装温度；`telemetry.ps1` 只在进程本身是管理员时尝试它。
- **读取流程**：管理员模式下启动时探测候选路径，校验 Authenticode 签名有效且签发者为 Advanced Micro Devices；调用 `AMDRyzenMasterCLI.exe --api GetPMTableData`（本机 3.0.0.3620 上旧的 `GetCurrentTemperature` 会返回 `Deprecated API. Use GetPMTableData`），从其 stdout 中解析函数名后带点号/空格填充的 `GetCurrentTemperature ... <数值> Celsius`，只接受 `-20..150°C`。启动时读一次，之后每 4 个采样拍读一次（默认约 8 秒）；单次 5 秒超时，失败时保留 ACPI 结果或 `null`。
- **使用**：从旧伴侣托盘菜单选择 `Quit CLT Companion`，双击 `03-启动完整功能伴侣.cmd`（或 `.vbs`），在 Windows UAC 提示中允许。该启动器以隐藏托盘宿主和后台 Node 运行同一份代码，并同时启用通知、本地阈值/事件日志、进程控制、网络诊断与媒体控制；仍只监听 `127.0.0.1`，不安装驱动或服务，不增加采集项。若只需要尝试管理员 CPU 温度而不想启用进程控制或通知，请在“以管理员身份运行”的终端执行 `npm run companion`；验证一帧可用管理员终端执行 `npm run companion:once`，查看 `metrics.cpuTemp`。
- **边界**：`gpuTemp`、`cpuFreqGhz` 仍为 `null`；非 Ryzen、未安装 SDK、SDK 被策略阻止、拒绝 UAC 或较老 SDK 不支持当前 CPU 时仍显示 `--`。AMD CLI 不随本项目分发，使用须遵守本机 AMD SDK 的许可；AMD 驱动由 AMD/主板厂商软件安装，本项目不会下载或替换它。

### 2.2 媒体控制（可选伴侣能力）

- **边界**：Wallpaper Engine Web 媒体监听只提供属性、封面、播放状态与时间线（只读），没有播放控制接口。因此媒体面板的按钮不能由壁纸直接操作播放器，必须通过本地伴侣发送 Windows 媒体键/音量键。
- **启用条件**：伴侣启动时默认启用控制 helper，并在 `hello.data.capabilities` 中通告 `controls`；壁纸只有在已连接、实时数据生效且收到该能力时才启用按钮。否则按钮显示但禁用，悬停提示需要已连接且支持媒体控制的伴侣。`--no-controls` 可完全关闭；老版本伴侣没有 `controls` 能力时按钮同样禁用。
- **动作**：壁纸发送 `{"protocol":"clt-hud","v":1,"type":"control","action":"<action>"}`，`action` 只能是 `prev`、`next`、`playpause`、`voldown`、`mute`、`volup`。服务端丢弃其他动作；每次最多排队 8 个动作，helper 串行确认后继续。
- **实现**：`media-control.ps1` 是一个隐藏窗口、按 stdin 等待动作的 PowerShell helper，使用 Win32 `keybd_event` 注入系统媒体键（VK_MEDIA_PREV_TRACK / NEXT_TRACK / PLAY_PAUSE）和音量键（VK_VOLUME_DOWN / UP / MUTE）。普通权限即可工作，不读取键盘、屏幕或音频内容；只有用户点击按钮时才注入。
- **音量**：音量按钮使用系统音量键，步进由 Windows 决定，UI 不读取/显示当前音量；不提供绝对音量滑块或进度拖动。某些播放器、远程桌面/锁屏会话或禁用媒体键的环境可能不响应媒体键。
- **关闭/测试**：`--no-controls` 同时禁用 helper 启动与能力通告；`--dry-run-controls` 保留能力与完整消息链路，但只写日志不注入键，供 E2E 使用。

### 2.3 Windows 系统通知（可选，默认关闭）

- **启用方式**：使用 `03-启动完整功能伴侣.cmd`（自动带上 `--notifications` 与 `--local-events`），或手动运行 `npm run companion -- --notifications`。`--notifications` 是通知桥的唯一开关；手动 `npm run companion` 默认不读取通知，03 完整功能启动器则始终显式启用通知。该能力依赖 Windows 的 `UserNotificationListener`（Toast 类型）；仅对允许通知访问的 Windows 10/11 环境有效。若在管理员模式下通知访问被拒绝，从托盘菜单退出完整伴侣，再改用手动 `--notifications` 启动（此时 CPU 温度可能为 `--`）。
- **启动过程**：`notifications.ps1` 先检查/请求通知访问，读取当前操作中心里的通知身份并作为基线（**不读取这些已有通知的正文**），就绪后输出 `ready`。服务端随后向所有已连接客户端重新发送 `hello`，把 `notification` 加入 `eventBuckets` 并加入 `notifications` 能力；壁纸端收到后清除旧的同桶模拟通知并把事件面板标为「混合」。若访问被拒、超时或接口不可用，服务端只在控制台说明原因，遥测仍可用，通知桶保持模拟。
- **转发范围**：只处理**启动后**新出现且仍在操作中心的 Toast。对每个新 Toast 读取应用显示名与文本元素：第一个文本作标题，剩余文本用 ` · ` 连接为正文；图片、按钮、输入框等非文本内容忽略。没有文本的 Toast 被跳过。已清除的通知、在 helper 崩溃/重启期间错过的通知以及仅原地更新且身份未变的通知不保证再次出现。helper 内存中最多保留 512 个已见身份，重启后以当时已有通知重新建基线。
- **隐私**：通知正文只经本机回环交给壁纸的既有事件管线；不写文件、不打印到终端（`--verbose` 也不打印正文）、不发外网。壁纸端的通知脱敏、黑名单与关键词打码照常生效。应用已关闭或 Windows 拒绝访问时不会尝试绕过权限。要停止读取，从托盘菜单退出后改用手动 `npm run companion`（不带 `--notifications`）；完整功能启动器始终启用通知，只想要部分功能时请使用 CLI 手动组合参数。完整启动器同时启用 `--local-events`；若两者都不想要，请使用手动命令。
- **调试与测试**：正常就绪时日志出现 `Windows notifications: live (new toasts only; existing ignored)`。`--notifications-test` 仅用于自动化测试：不请求 Windows 权限、不读取真实通知，只在启用该参数时把客户端的 `test-notification` 消息转成合成事件；普通使用不应带它。`notifications.ps1 -SelfTest` 只格式化固定文本 fixture，不调用 Windows API。

### 2.4 进程详情与结束进程（可选，默认关闭）

- **详情数据**：进程快照保留 Top 40（按 CPU 降序；v2.1.0 前为 28），每条包含 `pid`、`name`、`cpu`、`memPct`、`memMb`、`path`、`startedAt`。壁纸点击热进程列表中的任意一行会打开进程详情弹窗，显示 PID、排名、CPU、内存占用/占比、已运行时间、可执行路径（若可读）、启动时间与采样时间；支持复制 PID、信息或路径。`mask_account` 开启时 `path` 中的 `\Users\<账号>` 段在显示与复制时都会替换为 `\Users\•••`，关键词规则同样适用于路径。
- **启用方式**：`npm run companion -- --allow-process-control --token "my-secret"`，或双击 `03-启动完整功能伴侣.cmd`（它同时启用通知、本地事件、进程控制、网络诊断并尝试读取 CPU 温度）。该能力对桌面端来说**默认关闭**：手动 `npm run companion` 不启用进程控制；但完整功能启动器会显式开启，使用前请阅读本节与 §6 的安全说明。**共享 token 是强制前提**：没有 `--token` 时进程控制保持禁用且不通告能力。03 会通过 `companion/process-token.mjs` 读取/生成仓库根目录的 `.clt-process-token`（已被 git 忽略）；从托盘菜单 `Copy Shared Token` 复制后填入 Wallpaper Engine 右侧栏的 `companion_token`，只需填一次。若启动时 17890 被旧伴侣占用，托盘宿主会显示含旧进程 PID 的确认框（默认按钮为否）；只有确认后才会结束该已验证的伴侣进程，不会静默终止。管理员进程通常需要以管理员身份启动伴侣才能结束；03 以管理员启动，因此权限范围更大，若无需这种权限请改用手动命令。
- **协议**：客户端发送

  ```json
  { "protocol": "clt-hud", "v": 1, "type": "control", "action": "kill-process",
    "pid": 1234, "name": "example", "requestId": "proc-abc-1" }
  ```

  服务端以 `control-result` 回传 `{ requestId, action, ok, pid, name, reason? }`；`reason` 可能是 `disabled`、`forbidden-origin`、`protected`、`name-mismatch`、`not-found`、`access-denied`、`busy`、`bad-request`、`helper-error` 或 `kill-failed`。壁纸端只按请求 ID 匹配结果，不同步放宽权限。
- **服务端校验**：`--allow-process-control` 未开启、未提供非空 token 或 helper 缺失时拒绝并通告缺失；非空 token 时所有 WebSocket 握手都必须通过 `?token=` 校验（错误 token 以 1008 关闭，不发送数据）。连接时还会检查浏览器 `Origin`，只允许没有 Origin 的本机客户端、`Origin: null`（`file://` 页面）或回环开发来源（`localhost`/`127.0.0.1`/`[::1]`），其它网页来源不会收到 `process-controls` 能力，请求也会被拒绝。**Origin 检查只是附加层**：沙盒 iframe/远端页面也可能发送 `Origin: null`，真正阻止未授权远程网页的是强制 token。请求必须是 4–2147483647 的整数 PID、非空且 ≤80 字符的进程名、合法 `requestId`；拒绝伴侣自身 PID、空进程名、Windows 关键保护名以及并发队列过载。
- **helper 校验与执行**：`process-control.ps1` 是按 stdin 行接收 JSON 的独立 PowerShell helper，仅在首次有效请求时启动。它用 `Get-Process` 读取真实进程名，要求与客户端发送的名称（忽略 `.exe` 后缀与大小写）一致；再拒绝自身与保护名单；最后才调用 `Stop-Process -Force`。顺序错误、名称不匹配、目标不存在或权限不足均返回失败，不泄漏底层错误文本。`--dry-run-controls` 会把 helper 以 `-DryRun` 启动，完整执行同样的 PID/名称/保护校验，但不调用 `Stop-Process`。
- **保护名单**：System、Idle、Registry、Memory Compression、Secure System、smss、csrss、wininit、winlogon、services、lsass、lsaiso、lsm、MsMpEng、fontdrvhost，以及伴侣自身 PID；服务端与 helper 均检查，避免单一环节遗漏。
- **失败与反馈**：壁纸在结束前会打开二次确认面板，显示目标名称与 PID；取消不会发送请求。确认成功后面板关闭并显示 toast；失败则保留面板并显示本地化原因。若请求进行中连接中断，会清空等待状态并提示结果未知。模拟遥测、未连接或伴侣未启用开关时按钮禁用并说明原因。**强制结束不会保存数据，无法撤销。**
- **隐私与边界**：路径/启动时间/进程名仅在本机回环内传输；路径的账号段与关键词脱敏由壁纸端执行，复制使用同一脱敏结果。不采集命令行参数、环境变量、内存内容或进程树；只结束单个指定进程，不提供优先级、挂起、启动项修改或强制重启系统；不提供进程树结束。测试与 E2E 使用 `--dry-run-controls` 和一次性合成子进程验证，不针对你的真实应用执行结束。

### 2.5 网络链路监控与按需探测

- **实时监控**：`telemetry.ps1` 默认每 2 s 更新上下行速率/延迟，每 3 s 采样一次进程并聚合网络状态，每 6 s 刷新活动端口与 TCP 状态（Established/Listen/TimeWait/Other）、UDP 端点数量。`network` 对象同时提供适配器描述、IPv4/前缀、默认网关、DNS、协商速率与链路状态、累计字节/包/错误/丢弃、包速率、延迟最小/平均/最大、最近 16 次采样的丢包率与链路利用率估计。字段缺失或权限不足时为 `0`/`null`/空，不伪造。
- **壁纸端展示**：右侧「网络流量」面板显示速率、双通道 60 s 示波图、延迟/抖动/丢包/速率、链路/路由与展开按钮；点开「网络诊断与详情」后可见大尺寸示波器、KPI、链路信息、链路质量环、TCP 状态条、端口排行、累计/包速率/错误与探测工具。链路质量评分是基于延迟、抖动、丢包与链路状态的本地启发式（0–100），不是外部标准。`mask_account` 开启时会遮蔽本地 IPv4/网关/DNS；公网探测目标和 DNS 解析结果保持显式。
- **无线/多网卡**：只跟随当前默认 IPv4 路由接口；VPN/代理存在时网络模式仍按启发式显示，真实探测走 Windows 的默认路由。接口/网关变化会在 Refresh-Route 周期（每 20 拍）更新；可在日志或「网络诊断」里核对当前适配器。
- **探测启用**：`net-probes` 能力需要非空 `--token`、存在 `net-probe.ps1` 且非 `--once`；浏览器来源还需通过 Origin 检查。没有单独的探测开关：手动 `npm run companion` 不带 token 时不启用；`03-启动完整功能伴侣.cmd` 与 `npm run companion -- --token "..."` 会自动/手动启用（使用托管共享 token；按需探测仍只在点击按钮时发送）。客户端只能选五种固定 probe 枚举，目标由伴侣决定（网关或启动参数），不能注入地址/参数；一次仅一个请求处理中，再次请求返回 `busy`。
- **探测类型与默认目标**：
  - `ping-gateway`：向当前快照的默认网关发 4 次 ICMP（每次 1 s 超时），返回 sent/received/lossPct/minMs/avgMs/maxMs/jitterMs。
  - `ping-public`：向 `--probe-host`（默认 `223.5.5.5`）发 4 次 ICMP；`--probe-host` 也可设为自定义可解析主机。
  - `dns`：对 `--probe-dns`（默认 `example.com`）执行 A 记录查询，返回最多 4 个地址与耗时。
  - `tcp`：对 `--probe-dns:443` 发起 TCP 连接并返回连接耗时；不进行 TLS 握手或发送应用数据。
  - `http`：用 Windows 自带的开源 `curl.exe` 对 `--probe-url`（默认 `https://example.com/`）发一次 HTTP(S) GET，正文直接丢弃到 `NUL`，返回 HTTP 状态码与 DNS/连接/TLS/TTFB/总耗时；不跟随跳转、不保存正文、不忽略证书校验错误。系统缺少 curl 时返回 `unavailable`。
- **协议与超时**：壁纸发送 `{"protocol":"clt-hud","v":1,"type":"control","action":"net-probe","probe":"<枚举>","requestId":"..."}`；结果在 `control-result` 中返回 `probe`、`target`、成功结果对象或有限 `reason`。helper 默认带 12 s（Ping）/8 s（DNS/TCP）总超时，curl 8 s（连接 4 s）；超时返回 `timeout`。失败原因不含底层错误文本或页面内容。
- **隐私边界**：除用户点击按钮外，伴侣不会发起公网 Ping/DNS/TCP/HTTP 探测；没有抓包、DNS 缓存倾倒、页面抓取、端口扫描或防火墙/网络设置修改。`--dry-run-controls` 下所有探测返回固定合成数据、不产生任何外部网络请求，供 E2E 使用。

### 2.5.1 Rust v2.2 网络观测站扩展（Node legacy 不实现）

- **新增 control action**：`net-audit`、`net-quality`、`nexttrace-status`、`nexttrace-trace`。均需 `net-probes` 等价条件（非空 token + 可信 Origin），并共用 `net_probe_gate`；`--once` 不开放。`net-audit`/`net-quality` 在 `hello.capabilities` 中通告 `net-audit`，启动时检测到 NextTrace（或 `--dry-run-controls`）才通告 `nexttrace`。
- **审计外部端点**：固定为 `ipwho.is`（含用于解析器 IP 分类的 `ipwho.is/{ip}`）、`api.ip.sb/geoip`、`myip.ipip.net`，以及向系统 DNS 发送 `whoami.akamai.net` A 查询；不接受任意 URL。结果含出口 IP/ASN/组织/连接类型、本机适配器/路由源/DNS、环境变量代理、WinINET/PAC、DNS 出站与 ASN 比对。只在点击后执行，不落盘、不写日志；代理 URL 凭据替换为 `***@`。
- **线路质量**：`net-quality` 对网关、`--probe-host` 和可选自定义目标各做 10 次 ICMP（700 ms 超时），返回 sent/received/loss/min/avg/max/jitter/sourceIp；自定义目标经过域名/IP 校验，只做 ICMP，不做端口扫描。
- **NextTrace**：`--nexttrace-bin`（env `CLT_NEXTTRACE_BIN`）或启动时自动检测 PATH/常见安装目录；`nexttrace-status` 运行 `--version`；`nexttrace-trace` 以固定参数 `--json --no-color --no-rdns -M -m 24 -q 2 --timeout 800 -i 400` + 校验后的单个目标运行，默认附加 `--data-provider disable-geoip`，仅当用户显式勾选 GeoIP 才不附加。不自动下载/安装，不传 `--init`/WinDivert/TCP/UDP，不经过 shell；45 秒总超时。JSON 的 RTT 为纳秒，后端聚合每 TTL 的 sent/received/loss/min/avg/max/jitter 与可选 Geo。
- **测试钩子**：`--dry-run-controls` 下 `net-audit`/`net-quality`/NextTrace 返回 `dryRun:true` 的 DOC/TEST-NET 夹具，不发起外部 HTTP/DNS 或启动进程；生产 03 不传该参数。
- **Node legacy**：不实现上述新动作，也不通告新能力；HUD 的 EXIT/ROUTE 标签会锁定并提示需要 v2.2 Rust 后台。详细端点、限制与隐私边界见 [10 · 网络观测站](10-network-observatory.md)。

### 2.6 桌面 AI 助手语音（可选，仅 Windows；v1.7.0 语音升级，v1.8.0 可靠性增强）

- **启用条件**：`--assistant` 必须与 `--ai-bridge`、非空 `--token` 同时使用，且不能是 `--once`；`03-启动完整功能伴侣.cmd` 已自动带齐。仅带 `--assistant` 不会创建 Bridge 或语音 helper。旧伴侣进程不会热加载新代码，升级后必须先从旧伴侣托盘菜单退出，再重启 03，否则 17891 仍是旧控制台/旧状态。AI Bridge 启动时读取 `ai-config.json` 的 `assistant` 设置；v1.7.0 默认朗读音色为 `edge:zh-CN-XiaoxiaoNeural`（神经语音），默认 `sttEngine=local`（本机识别），默认回答语气 `warm`。`03` 会在启动前检查依赖并执行缺失安装，同时检查 17891 旧 CLT Bridge；旧伴侣进程不会热加载新代码，仍需重启。v1.8.0 起，一次语音回合在触发时固定音色、语气与已解析转写目标。
- **进程结构**：AI Bridge 启动一个隐藏的窗口外 PowerShell 5.1 进程 `ai/assistant-voice.ps1 -Mode hotkey -ParentPid <Bridge PID>`，注册全局热键 **`Ctrl+Alt+Space`** 与系统托盘图标（菜单 `Talk to AI (Ctrl+Alt+Space)`、`Quit CLT assistant voice`，双击图标也触发提问）。热键模式报告本机识别器/合成语音数量并注册热键，**不打开麦克风、不播放声音**；v1.7.0 起不再因本机没有识别器而拒绝启动（云端识别/Edge 神经朗读不依赖它）。按需子进程都为一次性：`listen` 做本机 `System.Speech` 听写；`record` 用 C# `winmm` 录成 PCM WAV（云端识别用）；默认神经朗读由 Bridge 内的 vendored MIT `msedge-tts` 合成临时 MP3，再由 `playaudio`（WPF `MediaPlayer`）播放；本机回退朗读用 `speak`。热键 helper 通过父 PID 看门狗在主进程异常退出时自行退出。Bridge 只解析 stdout 上的 JSON 行，不向 helper 传递 API Key 或共享 token。AI Bridge 启动时探测 `msedge-tts` 是否可加载，并在 `/api/assistant` 给出 `edgeTtsAvailable`；朗读开始/结束时附带实际引擎（Edge/本机）、是否回退与原因，Bridge 将其收敛为有限的 `lastSpeech` 状态。`selftest` 额外报告 `recorders`（本机录音设备数）和 v1.6.0 的识别器/语音数量（不打开麦克风、不发声）。
- **触发与阶段**：热键、托盘项或 HUD 顶栏 AI 按钮（经持 token 的 `clt-ai` WebSocket 发送 `assistant-command`）都会调用同一个 Bridge toggle：开始聆听（`listening`）→ 本机识别文本或云端转写文本到达后通过内部 `/api/chat` 进入 AI Bridge 既有 `thinking → answering` → 可选朗读 `speaking` → `done`。云端模式在录音结束后保持 `listening=true`、阶段切到 `thinking` 进行上传/转写（HUD 按钮保持 ON；控制台显示思考中）；期间 `/api/chat` 返回 409，第二次热键会中止上传并回到 `idle`。聆听中再次触发会取消并回到 `idle`；朗读中触发会打断朗读并开始下一次聆听；语音回合思考/回答中再次触发会取消该回合并回到 `idle`（不会误报为语音错误）；控制台浏览器对话正在生成时，HUD AI 按钮禁用，热键不会打断那条对话。连续触发不会并存两个采集子进程，新的触发会先结束旧的。
- **麦克风与采集边界**：采集子进程只在用户触发后打开默认音频输入设备。本机模式使用 Windows `System.Speech` 听写：7 s 初始静音、14 s babble、约 1.2/1.5 s 结束静音后只返回一句识别文本，正常结束/取消/静音超时/无麦克风或异常退出都会释放设备并退出；云端模式使用 `winmm` 录成 PCM WAV（优先 16 kHz 单声道 16-bit，失败时 44.1/48 kHz），约 6.5 s 未检测到语音、开始说话后约 1.1 s 静音或总长 14 s 自动结束。云端录音路径由 Bridge 在系统临时目录随机生成（`clt-assistant-<uuid>.wav`），只通过 `-OutFile` 传给 helper；helper 上报的其他路径不会被读取/上传/删除。读取前用 `lstat` 拒绝符号链接、非普通文件、空文件与超过 4 MiB 的文件，读取后再检查大小与 RIFF/WAVE 头；成功、失败、取消均删除。Bridge 启动时会清理系统临时目录中超过 24 小时且名称匹配 `clt-assistant-<uuid>.wav`/`clt-tts-*` 的本程序残留。**没有唤醒词、常驻监听或持久录音**；音频不经过浏览器、不写入日志；默认识别不上传音频，只有云端模式会在触发后上传这一句录音；浏览器语音识别仍可能使用浏览器厂商在线服务。
- **朗读音色与回答语气（v1.7.0）**：默认朗读使用 Microsoft Edge 在线神经语音「晓晓 · 温暖自然」；控制台「语音设置」可切换六种中文神经音色（晓晓/晓伊/云希/云健/云扬/云夏）或本机 Windows 离线音色，并选择回答语气（温暖亲切/自然随和/明快活泼/平静沉稳/专业利落）。神经朗读只发送准备朗读的回答正文（≤1,200 字符，已移除 Markdown/代码块/URL），不发送 system prompt、只读上下文、用户识别文本、浏览器历史、Key/token；**需要联网**，合成失败/服务不可用时自动回退本机 Windows SAPI 朗读，临时 MP3 在播放后删除。回答语气进入系统提示并微调 Edge 语速/音高；本机音色不受语调参数影响。文本不发送到其他第三方 TTS；神经合成由 `ai/vendor/msedge-tts`（MIT，Edge Read Aloud 客户端）完成。v1.8.0 起，合成失败后 2 分钟内自动语音回合直接回退本机，冷却结束自动重试神经；手动“试听当前音色”使用固定短句（会实际发声、神经试听会发送该短句）并可绕过冷却强制重试。
- **云端语音识别（v1.7.0 起；v1.11.0 增加 DeepSeek 官方 ASR，显式 opt-in）**：`sttEngine` 默认 `local`（Windows 本机识别，不上传音频）；在「语音设置 → 语音识别」选择「云端识别（更准，上传录音）」后，Bridge 才把触发后录好的临时 WAV 上传给转写厂商。`sttProvider=''` 表示在触发时解析并固定当时的当前对话厂商，也可另选一个已配置厂商。请求使用该厂商现有 API Key（或环境变量）与 Base URL，不接收客户端自带的音频/路径，也不在 Bridge 内另存密钥。两条云端路径：
  - **DeepSeek ASR**（v1.11.0，`sttKind=deepseek`）：向 `<baseUrl>/v1/tools/asr` POST `multipart/form-data`，官方默认 Base URL 为 `https://api.deepseek.com/v1`，因此实际请求 `https://api.deepseek.com/v1/tools/asr`。请求只有 `file`（`speech.wav`，`audio/wav`），**不发送 `model` 或 `language`**；服务自动识别语种，成功响应读取 `text`。自动复用当前或显式选择的 DeepSeek Key，不要求另配转写厂商；`sttModel` 的旧值（默认 `whisper-1`）保留但不发送。DeepSeek 接口文档限制为 8 MiB / 120 s，本程序更严格的录音上限仍是 4 MiB / 14 s。详见 DeepSeek 官方 [语音识别文档](https://api-docs.deepseek.com/zh-cn/guides/asr/)。
  - **OpenAI 兼容转写**：向 `<baseUrl>/audio/transcriptions` POST `multipart/form-data`，带 `file`、`model` 与可选 `language`；`sttModel` 默认 `whisper-1`（按厂商实际支持填写，如 `gpt-4o-transcribe`、`whisper-large-v3-turbo`、`FunAudioLLM/SenseVoiceSmall` 等），`sttLanguage` 为自动/中文/English。只有提供该端点的厂商才能使用，模型是否支持转写以厂商为准。
  触发时先验证厂商/凭据/Base URL，OpenAI 路径还要求模型非空，并把解析后的厂商、Key/Base URL、模型（如有）与语言固定在待处理回合中；不满足时 HUD 直接报错、麦克风不启动，录音期间切换当前厂商不会改变本次上传目标。上传超时 60 s；401/403 提示检查 Key/权限，404 提示端点/模型不存在，405 提示该厂商不支持当前接口，408/504 提示识别超时，413 提示录音过大，429 提示请求频繁或额度不足，503/5xx 提示稍后重试，400/422 提示格式或字段；错误经密钥脱敏并截断。识别失败不影响文本对话。
- **识别语言与错误**：本机识别优先 `CLT_ASSISTANT_CULTURE`（若设置，如 `zh-CN`），否则当前 Windows UI 语言，然后回退到 `zh-CN`、`en-*` 或第一个已安装识别器。OpenAI 兼容云端识别使用「语音设置」的 `sttLanguage`（`auto`/`zh`/`en`），可用中文提高普通话准确度；DeepSeek ASR 自动检测语种，忽略并禁用该选项，控制台同时禁用转写模型输入。命令 `powershell -NoProfile -ExecutionPolicy Bypass -File ai/assistant-voice.ps1 -Mode selftest` 列出识别器/语音数量与 `recorders`（录音设备数）（**不打开麦克风、不播放声音**）。v1.7.0 起热键 helper 没有本机识别器/合成语音也能启动并显示 HUD AI 按钮；本机识别会报 `no-recognizer`、本机朗读会报 `speech-failed`，控制台「语音设置」会分别提示本地能力缺失，云端识别与神经朗读不受此限制。采集子进程在打开设备/识别失败时会报 `no-microphone`/`no-recognizer`/`no-match`/`no-speech`/`audio-error` 等有限原因；HUD 与语音会话进入错误态，约 10 秒回到 idle；控制台状态区可见当前阶段。云端转写的 401/403/404/405/408/413/429/5xx/超时/空响应会在 HUD 中显示脱敏后的中文错误。
- **语音与上下文开关**：控制台 `DESKTOP VOICE` 区的「语音播报」（默认开）、「只读桌面状态」（默认 **关**）、展开式「语音设置」（朗读音色/回答语气/本机或云端识别/识别语言/转写厂商/转写模型）与「清空语音上下文」都通过带 token 的 `POST /api/assistant/settings` / `POST /api/assistant/reset` 管理并持久化到 `ai-config.json` 的 `assistant` 对象。设置立即保存并在下一回合生效；触发中的回合固定音色、语气与已解析转写目标（包括“当前厂商”对应的具体厂商）。文本聊天仍使用发送聊天请求时的当前模型。语音助手与浏览器控制台对话各自独立：桌面语音会话仅保存在 Bridge 内存，最多 12 条消息 / 24,000 字符，重启 Bridge 即清空；浏览器对话不读写这份历史。只读上下文是本机遥测的白名单投影，**不开启时**系统提示明确禁止声称能读取本机遥测；开启后的字段与排除项见 [08 §6.4](08-ai-bridge.md)。
- **隐私**：Bridge 内存只保留已识别文本/对话与会话记忆，不保存音频；临时 WAV 和 MP3 在回合结束后删除。是否把识别文本发往所选厂商取决于主动触发；默认本机识别不上传音频，只有显式选择云端识别才上传触发后的一句录音；默认神经朗读会把回答正文发给 Microsoft Edge 朗读服务（不发送提示词、上下文、用户识别文本、浏览器历史或音频），可在「语音设置」切回本机离线音色。试听会实际发声，神经试听会把固定短句发送给 Edge 服务；麦克风只在主动触发后打开，没有唤醒词、持续监听或后台录音。开启只读上下文后，随请求发送的仅限当前时间、OS/架构/核心线程/运行时间、CPU/GPU 负载温度、内存/磁盘/电池/进程数量与网络模式/链路状态/协商速率/上下行/延迟/抖动/丢包/TCP/UDP 计数；**不包含**主机名、IP、DNS、网关、适配器、账户、路径、进程名、CPU/GPU 型号、通知正文、剪贴板、屏幕或文件。Windows 语音识别/合成可能受语言包、桌面会话和网络限制；若系统/组织策略禁用，功能会报错而不会尝试绕过。
- **故障排查**：HUD 无 AI 按钮 → 确认完整启动器已启用 `--assistant`、不是旧进程、日志目录的 `companion.log` 出现 `desktop voice ready`；运行 selftest 看 `recorders`（录音设备）/`recognizers`（本机识别语言包）/`voices`（本机合成语音）。控制台「语音不可用」通常表示热键 helper 启动失败；helper 就绪但本机识别/本机朗读缺失时，「语音设置」说明会分别提示，不影响云端识别/神经朗读。按热键无反应 → 检查 `Ctrl+Alt+Space` 是否被其它程序占用；若提示托盘模式，可右键 AI 助手的托盘图标触发（`CLT Companion` 是另一个托盘图标）。中文识别准确度低 → 默认是 Windows 旧版 `System.Speech` 的固有限制；当前厂商为 DeepSeek 时改用「云端识别」并保持转写厂商为“当前厂商”，无需模型、无需另配 Key；使用其他厂商时须选择支持 `/audio/transcriptions` 的 OpenAI 兼容厂商并填写其转写模型。没有识别器时本机模式报 `no-recognizer`，改用云端或安装语言包。云端转写失败 → DeepSeek 检查 Base URL 是否为官方默认 `https://api.deepseek.com/v1`、Key 是否有语音识别权限；OpenAI 兼容路径检查转写模型名、识别语言与网络；401/403 多为凭据或权限，404/405 多为端点/模型不支持，408/504 为超时，413 为录音过大。没有朗读或仍机械 → 检查「语音设置 → 朗读音色」是否神经音色、`语音播报` 是否勾选、默认输出设备；默认神经朗读需要联网，失败会回退本机并写日志警告，且自动回合进入 2 分钟冷却；控制台“最近朗读”会显示是否回退与原因，`edgeTtsAvailable=false` 时请重新运行 03（自动补依赖）或执行 `npm install`；点击“试听当前音色”可强制重试。远程桌面/锁屏会话可能无法使用音频设备。运行时 verbose 只记录 `desktop voice ready`/错误码，不打印识别文本、朗读文本或音频。

### 2.7 本机真实事件源（v1.9.0，无需账号，可选）

- **启用与定位**：`--local-events` 同时启用真实遥测阈值告警与 Windows 事件日志桥，不需要账号、API Key 或网络连接；`03-启动完整功能伴侣.cmd` 会自动带上该参数，手动 `npm run companion` 默认关闭。`--local-events-test` 只用于自动化测试（通告 `security` 桶、接收合成 `test-local-event`），不启动事件日志 helper、不读取真实日志。
- **遥测阈值**：`localEvents.mjs` 的 `HealthEventMonitor` 只在快照 `source === "live"` 且指标为有限数值时累计连续采样；模拟快照直接忽略。CPU 负载 ≥90% 连续 3 拍触发（释放 75%、冷却 10 分钟）、CPU 温度 ≥88°C 连续 2 拍（释放 80°C、冷却 15 分钟）、内存占用 ≥92% 连续 3 拍（释放 85%、冷却 10 分钟）、磁盘已用 ≥95% 连续 2 拍（释放 92%、冷却 6 小时）。触发后锁存，只有回到释放阈值以下才重新布防；遥测间隔超过 60 秒或某指标缺失会重置该规则的采样计数与锁存。事件进入 `security` 桶，`app=CLT Monitor`，严重度为 warning（磁盘为 critical），标题和正文跟随系统区域设置显示中文或英文。触发标题例如 `CPU 持续高负载 · 95%`、`CPU 温度偏高 · 91°C`、`内存占用过高 · 94%`、`磁盘剩余空间不足 · 已用 96%`。
- **Windows 事件日志**：`eventlog.ps1` 启动时只查询各日志现有 Critical/Error 的最高 RecordId 作为基线，这些旧记录不会转换或发送。随后约每 1.6 秒查询 **System** 与 **Application** 日志中 Level 1(Critical)/2(Error) 的最新记录，只转发 RecordId 大于各自基线的条目；**不查询 Security 日志**。每次轮询每个日志最多读取最新 16 条错误级记录，合并后最多发送 16 条新事件；若短时间内产生更多错误，早于读取窗口的旧条目会被跳过（不会补发）。每项使用 `app=Windows Event Log`、`bucket=security`、`id=eventlog-<log>-<RecordId>`；Level 1 为 critical，Level 2 为 warning；标题取消息文本第一行（压缩空白后最多 220 字符，可能包含用户名/路径等本机细节），正文只保留提供程序、日志名和事件 ID。某个日志不可读或不存在只跳过该日志，另一个仍继续；两个都不可用则返回 `unavailable` 并停止重试。查询连续失败约 19 秒会以 `unavailable` 退出，伴侣记录“Windows event log unavailable”，本机健康告警继续；helper 意外崩溃时伴侣约 2.5 秒后自动重启。
- **与壁纸的衔接**：伴侣在 `hello.data.eventBuckets` 中加入 `security`，在 capabilities 中加入 `local-events`；只有事件日志 helper 明确就绪时才加入 `event-log` 并重新广播 `hello`。壁纸收到覆盖声明后清除 `EventStore` 中已有的 `origin=sim` 安全桶事件，并停止为该桶生成模拟事件；真实事件仍走黑名单 → 触发器 → 脱敏展示管线，来源显示为「宿主」。通知桥覆盖 `notification`，两者互不替代。IM、邮件、日历、剪贴板等未被覆盖的桶继续由 Simulator 提供并标注「模拟」，因此整体来源保持「混合」。不新增 WE 属性、持久化配置字段或事件桶类型。
- **隐私与边界**：遥测阈值只使用已经采集并发送给壁纸的 CPU/内存/磁盘读数；事件日志只来自本机 Windows 日志 API，读取的条目只送往本机回环壁纸，不写入日志文件、不联网、不建立账号连接。它不查看通知历史、IM/邮件/日历数据库、剪贴板或屏幕，也不读取 Security 审计日志。标题可能含本机路径、账户名等敏感文本，继续受壁纸端 `mask_notifications`、`mask_account`、黑名单和关键词打码约束；完整功能启动器默认启用此来源并请求一次 UAC，手动 `npm run companion` 不启用。真实阈值需要实际出现相应负载/占用才会触发；自动化只验证合成快照与消息通路，不会故意给本机制造高温或占满磁盘。
- **测试**：`powershell -NoProfile -ExecutionPolicy Bypass -File companion/eventlog.ps1 -SelfTest` 只输出合成 ready/events，不读取真实日志；单元测试用纯函数注入真实/模拟快照验证持续、锁存、冷却与间隔重置；主 E2E 以 `--local-events-test` 验证 `security` 覆盖、模拟清理、事件入库、显示与来源。真实 System/Application 错误日志与真实阈值告警按 [03 §9 第17步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 手动验收；托盘宿主按同节第16步验收。

## 3. 协议（`clt-hud` v1）

所有消息为 UTF-8 JSON 文本帧。服务端 → 客户端有：

```json
{ "protocol": "clt-hud", "v": 1, "type": "hello", "ts": 1798520000000,
"data": { "server": "clt-companion", "version": "2.1.0",
            "capabilities": ["host","metrics","processes","network","ports","activeWindow","latency","controls","notifications","local-events","event-log","process-controls","net-probes","ai-bridge"],
            "eventBuckets": ["notification","security"], "aiPort": 17891 } }
```

```json
{ "protocol": "clt-hud", "v": 1, "type": "snapshot", "ts": 1798520000000,
  "data": {
    "ts": 1798520000000, "source": "live",
    "host": { "hostname": "…", "os": "…", "arch": "AMD64", "uptimeSec": 353796, "cpuModel": "…",
              "cores": 8, "threads": 16, "totalMemBytes": 50370801664, "gpuModel": "…",
              "gpuMemBytes": 17095983104, "diskLabel": "C:", "account": "…", "ip": "…" },
    "metrics": { "cpuLoad": 29, "cpuCoreLoads": [12, 8, 44, 3, ... 最多 64 项], "cpuTemp": null, "cpuFreqGhz": null, "gpuLoad": 96, "gpuTemp": null,
                 "gpuVramUsedPct": 85.5, "memUsedPct": 89, "memUsedBytes": 44854919168,
                 "memTotalBytes": 50370801664, "diskUsedPct": 43.4, "diskUsedBytes": 866649067520,
                 "diskTotalBytes": 1999138451456, "diskReadBps": 61691, "diskWriteBps": 925375,
                 "netDownBps": 0, "netUpBps": 0, "netLatencyMs": 0, "netJitterMs": 0,
                 "batteryPct": null, "processCount": 319, "portCount": 232 },
    "processes": [ { "pid": 22316, "name": "StarCitizen", "cpu": 42.6, "memPct": 34.23, "memMb": 16443.5,
                     "path": "C:\\Program Files\\Example\\game.exe", "startedAt": 1798500000000 } ],
    "network": { "iface": "以太网 - Example Adapter", "mode": "direct",
                 "detail": "192.0.2.1", "adapter": "Example Ethernet Adapter",
                 "ipv4": "192.0.2.10", "prefixLength": 24, "gateway": "192.0.2.1",
                 "dns": ["192.0.2.53"], "linkSpeedMbps": 1000, "linkStatus": "Up",
                 "rxBytes": 247243506846, "txBytes": 60698594401, "rxPackets": 223128456, "txPackets": 133525821,
                 "rxPps": 1645, "txPps": 593, "rxErrors": 0, "txErrors": 0, "rxDropped": 0, "txDropped": 0,
                 "utilPct": 0.42, "lossPct": 0, "latencyMinMs": 0, "latencyAvgMs": 0, "latencyMaxMs": 0,
                 "latencyTarget": "192.0.2.1", "tcpConnections": 314, "tcpEstablished": 77, "tcpListen": 46,
                 "tcpTimeWait": 91, "tcpOther": 100, "udpEndpoints": 42,
                 "ports": [ { "port": 443, "proto": "TCP", "count": 7 } ] },
    "activeWindow": { "app": "StarCitizen", "title": "Star Citizen " }
  } }
```

```json
{ "protocol": "clt-hud", "v": 1, "type": "events", "ts": 1798520000000,
  "data": [ { "id": "win-f5a1c2d3e4-12345-1798520000000", "ts": 1798520000000,
              "bucket": "notification", "app": "Example App", "title": "示例标题",
              "body": "示例正文", "severity": "info" } ] }
```

进程结束请求的结果（仅对 `kill-process` 发送）：

```json
{ "protocol": "clt-hud", "v": 1, "type": "control-result", "ts": 1798520000000,
  "data": { "requestId": "proc-abc-1", "action": "kill-process", "ok": true,
            "pid": 1234, "name": "example" } }
```

网络探测的结果（`action="net-probe"`）：

```json
{ "protocol": "clt-hud", "v": 1, "type": "control-result", "ts": 1798520000000,
  "data": { "requestId": "net-abc-1", "action": "net-probe", "ok": true,
            "probe": "ping-gateway", "target": "192.0.2.1",
            "result": { "sent": 4, "received": 4, "lossPct": 0, "minMs": 0.8,
                        "avgMs": 1.5, "maxMs": 2.2, "jitterMs": 0.4 } } }
```

- `capabilities` 中的 `notifications` 表示通知桥当前可用，此时 `eventBuckets` 包含 `"notification"`。`local-events` 表示 `--local-events` 或测试模式已启用，此时 `eventBuckets` 包含 `"security"`；`event-log` 只在 `eventlog.ps1` 实际就绪后加入（它或早或晚于 `local-events` 出现）。默认（未指定相关参数）这些能力均不出现且 `eventBuckets=[]`。通知桥、事件日志 helper 或测试模式就绪/失效时，服务端会向已连接客户端**再次发送 `hello`**；客户端应按最新能力更新事件面板来源，并停止显示/清除被覆盖桶的旧模拟事件。壁纸端的 `CompanionClient` 已支持运行中更新。
- `capabilities` 中的 `ai-bridge` 仅在 AI Bridge 实际监听后出现，同时 `aiPort` 为实际端口（未启动时为 `0`）。AI Bridge 晚于主 WS 就绪或失败时也会再次广播 `hello`；壁纸的 AI 客户端据此启停，不猜测端口。AI 的 WebSocket 是另一个独立回环连接（协议 `clt-ai`，路径 `/ws`，同样要求 token），协议、阶段和隐私见 [08](08-ai-bridge.md)；遥测协议没有新增 AI 数据字段。
- `capabilities` 中的 `process-controls` 仅在同时使用 `--allow-process-control`、非空 token 且该连接的来源被允许时出现；每个连接的 `hello` 可能不同。`--dry-run-controls` 仍保留能力与完整校验/消息链路，但不真正结束进程。
- `capabilities` 中的 `net-probes` 需要非空 token、`net-probe.ps1` 且该连接的来源被允许；它无需 `--allow-process-control`。`result` 的字段随 probe 类型不同：Ping 为 sent/received/lossPct/minMs/avgMs/maxMs/jitterMs；DNS 为 addresses/durationMs；TCP 为 port/durationMs；HTTP 为 httpStatus/dnsMs/connectMs/tlsMs/ttfbMs/totalMs。
- 当前伴侣 `events` 可由可选通知桥（`notification`）、真实遥测健康告警与 Windows 事件日志（均为 `security`）产生；`--notifications-test` 与 `--local-events-test` 时可由对应测试消息触发合成事件。测试模式不会读取真实通知或真实日志。IM、邮件、日历、剪贴板不会产生事件。
- 单帧/单消息文本上限：解析侧 600 KB；快照内数组：进程 ≤40、端口 ≤16、事件单批 ≤32；事件字符串按 `protocol.ts` 截断。超界值被钳制或丢弃，不抛异常。
- 背压：服务端在 `ws.bufferedAmount ≥ 300 KB` 时跳过该客户端的后续快照发送（下一帧继续尝试），避免慢客户端拖垮内存。
- 心跳：服务端每 30 s 发 WebSocket ping，无 pong 的客户端被终止；`ping` 应用消息收到 `pong` 响应。

客户端 → 服务端：

```json
{ "protocol": "clt-hud", "v": 1, "type": "ping" }
{ "protocol": "clt-hud", "v": 1, "type": "control", "action": "next" }
{ "protocol": "clt-hud", "v": 1, "type": "control", "action": "kill-process",
  "pid": 1234, "name": "example", "requestId": "proc-abc-1" }
{ "protocol": "clt-hud", "v": 1, "type": "control", "action": "net-probe",
  "probe": "ping-gateway", "requestId": "net-abc-1" }
```

- 媒体 `control` 仅接受 `prev` / `next` / `playpause` / `voldown` / `mute` / `volup`；服务端不返回 ack，动作结果依赖系统播放器状态与按键处理。
- `control.action="kill-process"` 必须同时携带合法 `pid`、`name` 与 `requestId`；服务端先校验能力与来源，再校验参数/保护名单，排队后交给 `process-control.ps1` 再次核对当前进程名，最后回发 `control-result`。同名但 PID 不同的进程或已被复用的 PID 不会被误结束。
- `control.action="net-probe"` 的 `probe` 只能是 `ping-gateway` / `ping-public` / `dns` / `tcp` / `http`；服务端根据 probe 选择网关或启动参数目标，不读取客户端提供的地址。已被处理中的请求会返回 `busy`；结果以 `control-result` 返回，失败时 `reason` 可能为 `disabled`、`forbidden-origin`、`no-gateway`、`timeout`、`helper-error`、`unavailable`、`dns-failed`、`connect-failed` 或 `http-failed`。
- `capabilities` 中的 `controls` 仅在控制通道启用时出现。
- `--notifications-test` 额外接受 `{"protocol":"clt-hud","v":1,"type":"test-notification","app":"…","title":"…","body":"…"}`，只在测试模式生成一条合成通知事件；正常模式忽略此消息。
- `--local-events-test` 额外接受 `{"protocol":"clt-hud","v":1,"type":"test-local-event","app":"…","title":"…","body":"…","severity":"warning"}`，只在测试模式生成一条 `security` 桶合成事件；正常模式忽略此消息。服务端对真实转发同样只保留 `security` 桶，并截断文本、限制严重度枚举与单批数量。

## 4. 资源占用与低功耗

- 采样只有一个常驻 PowerShell 进程，`Get-CimInstance/.NET` 查询交错执行而非每项每拍运行：CPU+内存每拍；GPU+延迟每 2 拍；磁盘 IO+进程每 3 拍（进程路径/启动时间只对 Top 40 关联一次 `Get-Process`）；代理每 4 拍；端口每 6 拍；路由/系统盘每 20 拍。默认周期 2000 ms。管理员模式下另有每 4 拍一次的 AMD SDK 温度 CLI 调用。媒体控制启用时另有一个空闲的 PowerShell helper 等待 stdin 动作（不采样、不轮询）；`--no-controls` 可避免该进程。进程控制 helper 只在显式 `--allow-process-control` 且收到首个有效结束请求时启动，空闲等待 stdin；`--dry-run-controls` 下也走同一 helper 但带 `-DryRun`。网络探测不常驻：收到有效请求时才启动一次性 `net-probe.ps1` 或 `curl.exe`，完成后立即退出；`--dry-run-controls` 不启动子进程。显式 `--notifications` 时还会多一个通知 helper，约每秒查询一次 `UserNotificationListener`；启用 `--local-events` 时多一个事件日志 helper，约每 1.6 秒查询 System/Application，健康阈值评估在主 Node 进程内完成。完整功能入口另有一个隐藏的 PowerShell 托盘宿主与一个 Node 主进程；托盘菜单只管理状态与子进程，不参与采样。不需要这些可选来源时不要带相应参数。
- PowerShell 每拍查询本身有固有开销（本机实测一轮启动到首帧数秒，持续运行约为单核的一部分，取决于机器与 `--interval`）；这是一个**可选的本地监控伴侣**，不是零开销服务。对功耗敏感的场景可：把 `--interval` 调到 3000–5000、用 `--latency-host none` 关闭 ICMP、在不看遥测时直接退出伴侣（壁纸会自动回退模拟）。壁纸端自身暂停时（全屏应用/游戏）会关闭 WS，伴侣即使继续采样也不会向壁纸发送数据；可在游戏时一并停止伴侣以进一步省电。
- 伴侣启动初期首个快照可能需要数秒（首次 CIM 查询 + Add-Type 编译）；壁纸在握手后给首帧 5 s 宽限，若未到会暂时继续模拟，待首帧到达后自动接管。E2E 测试中伴侣进程退出后壁纸约 2 秒回退模拟（多次实测 1.8–2.4 s）。
- 可选的开机自启动（**仅在用户需要时**）：任务计划程序 → 创建基本任务 → 触发器“登录时” → 操作“启动程序”：
  - 程序：`C:\Program Files\nodejs\node.exe`
  - 参数：`"<仓库路径>\companion\server.mjs" --port 17890`
  - 起始于：`<仓库路径>`
  - 勾选“不管用户是否登录都要运行”非必需；隐藏窗口可用 `conhost.exe --headless` 或快捷方式“最小化”。上述直接启动 Node 的方式不启用通知、本地事件、进程控制、AI Bridge 或托盘。若希望使用完整功能托盘，可创建指向 `03-启动完整功能伴侣-托盘.vbs` 的启动快捷方式；每次启动仍会请求 UAC。本仓库不自动安装任何自启动项或服务。

## 5. 扩展事件适配器（可选）

`server.mjs` 已内置可选通知桥（`notifications.ps1`）、真实遥测阈值事件（`localEvents.mjs`）与 Windows 事件日志桥（`eventlog.ps1`）。若你要接入更多本地事件源（例如自己写给剪贴板或日历的桥）：

1. 在 `hello.data.eventBuckets` 中列出你实际能提供的桶（如 `["clipboard","calendar"]`）。壁纸端会停止 Simulator 对这些桶的新模拟事件，并清除 EventStore 中已有同桶 `origin=sim` 事件；真实/规则事件保留。若某个桶稍后才可用（或失效），重新发送更新的 `hello` 即可，客户端会按新范围调整。
2. 向已连接的客户端发送 `{"protocol":"clt-hud","v":1,"type":"events","ts":<ms>,"data":[HudEvent…]}`。事件字段：`id`（唯一字符串）、`ts`（毫秒时间戳）、`bucket`（合法桶，`reserve` 会被丢弃）、`app`、`title`、`body`、`severity`（info/notice/warning/critical，缺省或非法回退 `info`）、可选 `dueAt`（毫秒）。
3. 壁纸端 `sanitizeEvents()` 会对所有字段截断/钳制，并设置 `origin:"companion"`；这些事件随后仍走黑名单 → 触发器 → 环形缓冲 → 脱敏展示管线。`CompanionClient` 用墙上时间戳校验事件新旧；`hello` 与事件可在连接中途到达。**敏感数据应在进入本进程之前就按同样原则最小化**。

## 6. 安全与隐私

- 监听地址硬编码为 `127.0.0.1`，不接受局域网/公网连接；不需要开放防火墙端口（如果 Windows 弹出防火墙提示，可拒绝公网/专用网络入站）。
- 非空 token 可防止本机其它网页/用户误连；token 通过查询参数明文传输（仅本机回环），不写入日志。壁纸端属性 `companion_token` 存在 WE 项目设置里，请勿把含个人 token 的导出预设公开分享。
- 伴侣进程默认只在本机收集并输出 JSON，不上传遥测。默认唯一会产生的网络流量是网关 ICMP 延迟探测（`--latency-host` 可指定外部主机；`--latency-host none` 完全关闭）。另有**仅在用户点击且设置 token 时**触发的按需诊断：公网 Ping、DNS 解析、TCP 443、curl HTTP/TLS 探测（见 §2.5）；没有后台公网扫描或自动探测。**例外是显式启用的 AI Bridge**：带 `--ai-bridge` 时，若存在本机保存或环境变量提供的厂商 Key，启动/定时刷新会请求这些厂商的模型列表 API，聊天会请求所选厂商的对话 API；Ollama 仅访问本机。未配置任何 Key 时不会为云厂商发起请求（仍会尝试本机 Ollama 的 `/api/tags`）。详见 [08](08-ai-bridge.md)。
- 手动 `npm run companion` 默认不以管理员权限运行；只有你明确运行 03 完整功能启动器并批准 UAC 时，伴侣才以管理员令牌运行，以同时解锁 CPU 温度、通知、本地阈值/事件日志、进程控制、网络诊断与媒体控制。**托盘化不会降低权限**：完整模式下托盘宿主、Node 伴侣、AI Bridge 与语音 helper 仍共享同一个管理员令牌。两种模式都不安装驱动、不修改系统设置、不截屏、不读取键盘、不读取剪贴板或 IM。Windows 通知只在显式 `--notifications`（或 03 完整功能启动器）时读取，且只读启动后新到的 Toast 文本。本机阈值告警只在显式 `--local-events`（或完整启动器）时启用；事件日志只读新到的 System/Application Critical/Error，不读 Security 日志。管理员令牌下的进程结束权限更高，若不需要这些能力请使用手动命令。
- 媒体控制通道会向系统注入媒体/音量键；任何连上回环端口且通过 token（若启用）的客户端都能触发。启用 token 可要求本机客户端认证；不需要远程/其它程序控制时用 `--no-controls`。`media-control.ps1` 不读取键盘或屏幕，只注入白名单按键。
- 进程结束是比媒体键更高危的控制，因此**默认关闭**，并要求同时显式使用 `--allow-process-control` 与非空共享 token。**token 是强制认证层**：没有 token 时即使带 `--allow-process-control` 也不会启用；启用后所有客户端都必须带匹配的 `?token=` 才能连接。Origin 检查仍会执行：浏览器来源必须是 `null`（本地 `file://` 壁纸）或回环开发地址，`https://` 等远端网页来源会被拒绝；但沙盒 iframe/远端页面也可能发送 `Origin: null`，因此不能只依赖 Origin。即使启用，也只接受当前仍存在、名称与 PID 匹配、且不在保护名单中的单个进程；系统关键进程与伴侣自身永远拒绝。该调用是强制终止（`Stop-Process -Force`），未保存的数据会丢失，且不能撤销；无法以当前权限结束的进程会返回 `access-denied`，不会绕过系统权限或要求提权。`.clt-process-token` 由 03 完整功能启动器读取/生成，包含可直接连接本机伴侣的凭据，请勿提交、公开或发给不可信的人；在 Wallpaper Engine 侧栏的 `companion_token` 中填写同一值，可从托盘菜单 `Copy Shared Token` 复制。完整功能启动器会弹窗确认是否停止已占端口的旧伴侣，确认后仅终止经校验的 Node 伴侣进程，再以全功能启动。复制 token 后请确认剪贴板不被录屏或其它程序读取。
- 进程详情包含可执行路径与启动时间；路径可能暴露 Windows 用户名/本机安装位置。它们只通过回环发送给本机壁纸；壁纸端在 `mask_account` 开启时脱敏 `\Users\<账号>` 段，并把关键词规则应用到路径显示与复制。关闭 `mask_account` 前请确认没有截图/投屏或不可信访问者。模拟预览不生成真实路径或启动时间。
- 网络遥测包含适配器描述、本地 IPv4/前缀、默认网关、DNS 服务器、协商速率/链路状态、累计字节/包、错误/丢弃、包速率、丢包、延迟范围、TCP 状态与 UDP 端点计数。它们只经回环发送；壁纸端在 `mask_account` 开启时遮蔽本地 IPv4/网关/DNS，公网目标/解析结果保持公开。链路质量评分是本地启发式展示，不代表运营商 SLA。
- 按需网络探测需要非空 token 且只在已连接、来源受信任的客户端上解锁；客户端只能选固定 probe 枚举，不能指定地址/端口/命令。探测超时后强制结束子进程；HTTP 探测只丢弃正文、不跟随重定向、不保存页面；不抓包、不读取其他应用的连接内容。公网探测目标默认 `223.5.5.5` 与 `example.com`/`https://example.com/`，可通过 `--probe-host`/`--probe-dns`/`--probe-url` 替换。
- 托盘宿主的日志目录 `%LOCALAPPDATA%\CLT-ORBITAL\logs\` 包含启动诊断、错误与 AI 端点等本机信息，不记录共享 token；每次启动按流轮转，保留最近 5 份旧日志。托盘菜单会列出状态、AI 控制台、复制 token、日志目录、重启与退出，双击图标打开控制台。`03-启动完整功能伴侣.cmd` 的批处理会极短闪一下，`03-启动完整功能伴侣-托盘.vbs` 不闪；两者最终都启动同一个带 `-Tray` 的隐藏 PowerShell 宿主。启动失败时，先检查该日志目录与 Node.js 是否在 PATH 中。
- 通知桥（`notifications.ps1`）不保存正文、不写日志文件、不在控制台打印正文、不联网；启动时已有 Toast 仅取身份用于基线，不读取标题/正文。它使用 Windows 授予当前用户的 `UserNotificationListener` 权限；若权限被拒或 helper 异常，事件面板继续使用模拟通知。通知正文可能包含一次性验证码、姓名、地址等敏感信息：启用前请确认本机访问者可信，并让壁纸保持通知脱敏/黑名单/关键词打码规则。
- 本机事件源（`localEvents.mjs`、`eventlog.ps1`）不需要账号或网络，不保存历史；事件日志 helper 只读取启动后新到的 System/Application Critical/Error 记录，不读 Security 日志。健康告警只使用已有真实遥测，不会为测试而制造负载。事件标题取事件消息第一行，可能含本机用户名、路径或服务名；正文只含提供程序、日志名与事件 ID。事件不写入日志文件，只经回环送入壁纸，继续受通知脱敏、账号/路径掩码、黑名单和关键词规则约束。若组织策略禁止读取事件日志，helper 会报告不可用，其它功能不受影响。
- 壁纸端展示时的脱敏/黑名单独立于伴侣生效；即使伴侣传来原文，隐藏/脱敏规则仍会应用。
- AI 厂商 Key 只存在本机用户目录（明文 JSON，或环境变量）；AI Bridge 不把 Key 放入 `clt-hud` 消息或 `clt-ai` 状态帧。控制台/API 需要同一共享 token；聊天文本与主动触发后的桌面语音识别文本会发送给你在控制台选择的厂商。桌面语音的麦克风只在热键/托盘/HUD 按钮触发后由一次性子进程打开，不常驻监听、不持久保存音频；**默认本机识别不上传音频**，只有显式选择云端识别才将触发后的一句临时 WAV 上传给所选转写厂商：DeepSeek 官方 `/v1/tools/asr`，或支持 `/audio/transcriptions` 的 OpenAI 兼容厂商（复用其已有 Key，识别后删除）；**默认朗读通过 Microsoft Edge 在线神经语音合成，发送回答正文**（最多 1,200 字符，不含提示词、上下文、用户识别文本或浏览器历史），失败回退本机 SAPI，可切回本机离线音色；临时 WAV/MP3 播放/识别后删除。默认不附带遥测/通知/剪贴板/屏幕/文件内容；只有显式开启「只读桌面状态」后才附带 §2.6 所述白名单读数。浏览器语音识别可能使用浏览器厂商的在线服务，详见 [08](08-ai-bridge.md)。

## 7. 故障排查

| 现象 | 排查 |
|---|---|
| 顶栏一直「伴侣未连接 / 等待重连」 | 伴侣是否在运行？端口是否与 `companion_port` 一致？`netsh interface portproxy show all` 无关；确认 `ws://127.0.0.1:<port>` 可连。完整模式先看托盘 `CLT Companion` 是否显示 running；再看 `%LOCALAPPDATA%\CLT-ORBITAL\logs\companion.err.log` 是否有 `EADDRINUSE` 或配置错误。 |
| 双击 03 后没有托盘图标 | 先在 UAC 弹窗中允许；若取消授权，不会启动。确认系统托盘的隐藏图标面板里有 `CLT Companion`。若已有托盘宿主在运行，新的启动会由单实例互斥量静默退出，请用现有托盘菜单。Node.js 不在 PATH 时托盘会显示错误框；依赖缺失时先显示安装提示，`npm install` 期间还没有托盘图标。仍失败时检查 `companion.err.log`。 |
| 连接后仍显示「模拟宿主」 | 伴侣尚未完成首个快照（启动需要几秒）；等待数秒。若长时间无 `telemetry live` 日志，运行 `npm run companion:once` 看 PowerShell 报错；检查执行策略是否阻止 `-ExecutionPolicy Bypass`（极少数受组策略限制）。 |
| token 错误 | 伴侣只在 `--verbose` 时打印 `rejected client: bad token`；确保 WE 侧栏 `companion_token` 与 `--token` 完全一致（区分大小写、无多余空格）。 |
| 打不开 AI 控制台或 AI 状态不出现 | 只有带 `--ai-bridge` 且 `--token` 非空时才启动；日志应出现 `AI Bridge: http://127.0.0.1:<port>/`。端口被占用时换 `--ai-port`/`CLT_AI_PORT`；AI 失败不影响遥测。HUD 的状态连接、厂商 Key 与故障排查见 [08](08-ai-bridge.md)。 |
| HUD 没有 AI 按钮 / 桌面助手显示「语音不可用」 | 桌面语音需要 `--ai-bridge --assistant --token` 且非 `--once`，`03` 会自动带上；旧伴侣进程必须重启。查看日志是否有 `desktop voice ready`，运行 `powershell -NoProfile -ExecutionPolicy Bypass -File ai/assistant-voice.ps1 -Mode selftest` 检查 `recorders`（录音设备）/`recognizers`（本机识别语言包）/`voices`（本机合成语音）。v1.7.0 热键 helper 不再要求本机识别器才能启动；没有本机识别器时本地识别不可用（可装语言包或改云端），但 HUD AI 按钮仍可能出现。`语音不可用` 通常表示热键 helper 启动失败；`desktop-voice` 能力只在 helper ready 后出现。 |
| 按 `Ctrl+Alt+Space` 没反应，或语音识别失败 | 先看控制台 `DESKTOP VOICE` 状态与「语音设置」提示：热键被其它应用占用时改右键 AI 助手的托盘图标或 HUD AI 按钮；语音 helper 只在触发后打开默认麦克风。本机 `no-microphone`/`audio-error` 检查默认输入设备与 Windows 麦克风隐私权限；`no-match`/`no-speech` 表示没有听清，可重试；`helper-failed`/`helper-missing` 检查 `ai/assistant-voice.ps1` 与 PowerShell 5.1。中文准确度低时改用云端识别：当前厂商为 DeepSeek 时保持“当前厂商”，自动检测语种且无需模型；其他 OpenAI 兼容厂商需检查转写模型/语言/Key。云端错误 401/403 多为凭据或权限，404/405 多为端点或模型不支持，DeepSeek 还要确认 Base URL 为 `https://api.deepseek.com/v1` 且 Key 有 ASR 权限。朗读无声音时检查「语音播报」是否开启、默认输出设备与神经语音网络；失败会回退本机并在伴侣日志记录警告。 |
| 升级后朗读仍像机械音 / 无法试听 / 17891 被旧进程占用 | 新版 03 会在启动前检查直接运行时依赖，缺包或版本过期时自动执行 `npm install`；若旧 CLT AI Bridge 占用 17891，会询问后停止，非 CLT 进程不会被结束。控制台「语音设置」会显示 `edgeTtsAvailable` 与“最近朗读”的回退原因；点击“试听当前音色”会实际发声，并强制重试神经语音（绕过冷却），可用来区分依赖/网络问题和系统输出设备问题。 |
| 托盘菜单打不开控制台、复制不了 token 或日志目录 | `Open AI Console` 只在 Node 主进程仍运行时可用；若状态显示 stopped，选 `Restart Companion` 并看日志。`Copy Shared Token` 使用系统剪贴板，远程/受限桌面可能拒绝；可重试或在受控本机打开 `.clt-process-token` 复制，但不要发到聊天或截图。`Open Logs Folder` 打开 `%LOCALAPPDATA%\CLT-ORBITAL\logs\`；若目录不存在，说明宿主尚未成功完成初始化。 |
| 温度显示 `--` | 先看核心区是否显示 `THERMAL // --`（说明界面在正常显示占位）。AMD Ryzen 上普通权限读不到 ACPI 热区属于正常；从旧伴侣托盘菜单退出后用 `03-启动完整功能伴侣.cmd` 重启并在 UAC 中允许。仍为 `--` 时检查是否安装了 AMD Ryzen Master SDK、CPU 是否为受支持的 Ryzen；CPU 频率/GPU 温度即使管理员模式也仍为 `--`。 |
| 媒体按钮灰色不可点 | 伴侣未连接、版本不支持 `controls`，或启动时用了 `--no-controls`。确认顶栏显示「宿主已连接」，并使用本仓库最新伴侣。浏览器预览/Studio 没有本地伴侣时按钮按设计禁用。 |
| 媒体按钮可点但播放器无反应 | 媒体键会作用于 Windows 当前活动媒体会话；确认播放器支持系统媒体键、Desktop 未锁屏，远程桌面/独占应用中可能被忽略。音量键控制系统默认输出设备。 |
| 进程详情弹窗「结束进程」按钮灰色 | 模拟遥测、伴侣未连接或连接未稳定时按设计禁用；若已实时连接，确认伴侣同时带 `--allow-process-control` 和正确的 `--token`（`03-启动完整功能伴侣.cmd` 会自动生成，可从托盘菜单 `Copy Shared Token` 复制），且 WE 侧栏 `companion_token` 填的是同一个值。查看伴侣日志目录的 `companion.log` 应为 `process controls: enabled`；若为 `disabled (requires --token and process-control helper)`，说明缺少 token 或 helper；若为 `off (opt-in with --allow-process-control --token)`，说明手动启动时没带参数。若已填 token 但仍连不上，顶部会显示未连接/重连，而不是仅灰掉结束按钮。如果页面不是本地 `file://` 或回环开发地址，来源会被拒绝且不提供能力。 |
| 结束进程失败 | 弹窗会显示原因：`protected` 表示 Windows 关键进程/伴侣自身受保护；`access-denied` 表示当前伴侣权限不足（管理员进程通常需要以管理员身份启动伴侣）；`not-found`/`name-mismatch` 表示进程已退出或 PID 已变化，重新采样后再试；`disabled` 表示伴侣未带 `--allow-process-control` 或缺少 token；`forbidden-origin` 表示当前页面来源不被允许；`busy` 表示正有另一个结束请求处理中。强制结束不会保存数据，请只在确认目标后执行。 |
| 网络诊断弹窗里的探测按钮灰色 | 需要已连接的**最新版**伴侣并提供共享 token（`03-启动完整功能伴侣.cmd` 或手动 `--token "..."`）；模拟遥测/浏览器无伴侣时按设计禁用。查看伴侣开头日志应出现 `network probes: on-demand · token required`；若为 `off (requires --token)`，需要设置 token；若为 `off (helper missing)`，确认 `companion/net-probe.ps1` 存在。设置 token 后 WE 侧栏 `companion_token` 也要填相同值。 |
| 网络探测失败 | 弹窗结果会显示有限原因：`no-gateway` 表示当前没有默认网关；`timeout` 表示探测超时；`unavailable` 表示系统缺少 `curl.exe`（HTTP 探测）或 helper 缺失；`dns-failed`/`connect-failed`/`http-failed` 表示目标不可达、DNS 失败或请求失败；`disabled` 表示没有 token；`forbidden-origin` 表示页面来源不被允许；`busy` 表示已有探测在运行。可先用「Ping 网关」确认本地连通性，再用「Ping 公网」「DNS 解析」「TCP 443」「HTTP 探测」逐项定位。 |
| 信号流仍显示「模拟」/没有真实通知 | 手动 `npm run companion` 默认关闭通知读取。改用 `03-启动完整功能伴侣.cmd` 或手动 `--notifications` 重启伴侣；确认日志出现 `Windows notifications: live`。若出现 `notifications unavailable (access-denied/access-unspecified)`，需要在 Windows 中允许该程序访问通知后重启伴侣；若管理员模式下通知始终不可用而你又不需要 CPU 温度，可改用手动 `npm run companion -- --notifications --token "..."`。`winrt-unavailable` 表示当前系统/会话不支持该 WinRT 接口，此时继续使用模拟通知。 |
| 安全桶没有真实本地事件 / 仍显示模拟 | 真实本地事件需要 `--local-events` 或完整功能启动器，手动 `npm run companion` 默认不启用。查看日志应出现 `local events: telemetry health alerts on` 与 `Windows event log: live`（若策略拒绝日志读取，只会缺少事件日志，健康告警继续）。启用后壁纸需重新收到对方的 `hello` 才会清除模拟安全事件；已连接的用户等待重连或刷新即可。事件日志**只转发启动后新到的** System/Application Critical/Error，不重放旧记录；需要实际发生严重/错误事件才会出现。CPU/内存/磁盘阈值需要连续 2–3 个真实采样达到阈值，温度还需要可用的 CPU 温度来源；CPU 采样前后抖动属正常。若整体信号流仍显示「混合」，这是预期：通知与安全之外的桶仍由模拟器提供。 |
| 日志显示 `Windows event log unavailable` | 该 Windows 会话/策略无法读取 System 或 Application 日志。伴侣会停止重试事件日志，但真实遥测与健康告警继续；它不会读取 Security 日志作为替代。可在“事件查看器 → Windows 日志”确认两个日志是否启用且当前用户可读；完整模式已请求管理员权限。修复后从托盘 `Restart Companion`。 |
| 开启通知后触发 Toast 但无新卡片 | 只有**启动后新出现**且仍在操作中心里的 Toast 会被转发；启动前已有的通知被忽略，已经关闭/清除或只原地更新的通知不保证出现。另确认壁纸端的 `maskNotifications`/黑名单/关键词规则没有将其隐藏或过滤；控制台不应出现通知正文。 |
| 延迟显示 0 ms 或 `--` | 默认探测局域网网关；0 ms 表示低于 1 ms；`--` 表示网关不可达/ICMP 被禁。可设置 `--latency-host 1.1.1.1`（会产生外网 ping）。 |
| 网络速率一直为 0 | 默认路由/接口变化后最多 20 拍（约 40 s）刷新；或该接口没有 IPv4。重启伴侣可立即重建。 |
| 进程名带 `#1` 后缀 | 采集时已去除 `#\d+` 尾部；同名进程会合并显示为多个条目（按 pid 区分）。 |
| CPU 占用偏高 | 增大 `--interval` 到 3000–5000，关闭延迟探测，或不使用伴侣（退出后壁纸自动回退模拟）。 |

## 8. 最小自测

```powershell
npm run companion:once           # 应输出一帧包含 host/metrics/processes/network 的 JSON
npm run companion -- --verbose   # 另开终端观察连接；在 Studio 或 WE 属性开启 companion 后应出现 client connected
npm run companion -- --notifications --verbose  # 可选：另触发一条新的 Windows Toast，日志应出现 Windows notifications: live（日志不打印正文）
npm run companion -- --port 17990 --local-events --dry-run-controls --verbose  # 可选：真实阈值与新到 System/Application Critical/Error；日志出现 local events 与 Windows event log: live
npm run companion -- --allow-process-control --dry-run-controls --token "test-secret" --verbose  # 测试：校验 token/来源/PID+名称但不真正结束进程
npm run companion -- --dry-run-controls --token "test-secret" --verbose  # 测试：网络诊断返回合成结果，不发起任何探测
powershell -NoProfile -ExecutionPolicy Bypass -File companion/net-probe.ps1 -Action ping -Target 127.0.0.1 -Count 2  # 仅本机回环 ICMP
powershell -NoProfile -ExecutionPolicy Bypass -File companion/notifications.ps1 -SelfTest  # 只测格式/清理，不读取真实通知
powershell -NoProfile -ExecutionPolicy Bypass -File companion/eventlog.ps1 -SelfTest  # 只输出合成 ready/events，不读取事件日志
powershell -NoProfile -ExecutionPolicy Bypass -File ai/assistant-voice.ps1 -Mode selftest  # 只列出 Windows 识别器/合成语音/录音设备数量；不打开麦克风、不发声
# 在“以管理员身份运行”的终端再执行 npm run companion:once：AMD Ryzen 的 cpuTemp 应出现摄氏度数值
npm run verify                   # 主 E2E 包含通知与本地安全事件通道、token 鉴权、实时接管、网络探测 dry-run、暂停断连、恢复重连、杀进程回退；AI 测试使用独立 mock 厂商和临时数据目录
```
