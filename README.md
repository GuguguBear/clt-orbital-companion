# CLT // ORBITAL — Local Companion

> 本地优先的 Windows 遥测伴侣。它通过回环 WebSocket 把真实系统指标提供给 **CLT // ORBITAL Live HUD**（Wallpaper Engine Web 壁纸）或任何兼容 `clt-hud v1` 的客户端；可选媒体控制、显式开启且受保护的进程结束、按需网络诊断，以及可选的 Windows Toast 通知桥。  
> 本仓库只包含伴侣组件；壁纸本体不在此仓库中。

A local-only Windows telemetry companion for the **CLT // ORBITAL Live HUD** Wallpaper Engine web wallpaper and compatible `clt-hud v1` WebSocket clients.

## 特性

- **真实本机遥测**：CPU 负载、GPU 负载/显存占用、内存、系统盘容量与磁盘 IO、网络速率、延迟/抖动与最近 16 次丢包窗口、适配器/IPv4/网关/DNS/协商速率、累计流量与包速率、TCP 状态与 UDP 端点、活动端口、Top 进程、前台窗口、电池。
- **可选真实 CPU 温度**：普通权限下尝试 ACPI 热区；AMD Ryzen ＋已安装的 AMD Ryzen Master SDK 可通过管理员模式读取封装温度。
- **媒体播放控制**：兼容壁纸的媒体面板可通过伴侣发送上一首、播放/暂停、下一首、音量−、静音、音量+（无需管理员权限）。
- **进程详情与可选结束进程**：快照中的 Top 进程附带可执行路径与启动时间；兼容壁纸可显示进程详情并复制信息。只有在启动时显式加上 `--allow-process-control` **且**提供非空共享 token 后，才接受经过来源检查的结束请求；默认关闭，强制结束前仍由兼容壁纸要求用户二次确认。
- **按需网络诊断**：提供非空 token 时，兼容壁纸可显示网络诊断面板，并按用户点击执行网关 Ping、公网 Ping、DNS 解析、TCP 443 与基于系统开源 `curl` 的 HTTP/TLS 探测。目标由启动参数决定，客户端不能注入地址；后台不会自动发起公网探测。
- **可选 Windows 系统通知**：使用 `--notifications` 显式开启后，通过 Windows 通知监听把启动后新到的 Toast 文本送入兼容壁纸的信号流；默认关闭，启动前已有通知不读取。
- **回环 only**：只监听 `127.0.0.1:17890`，不开放局域网或公网；无云端、无账号、无遥测上传、无自动更新。
- **可选 token**：需要通过壁纸传入共享 token 时使用 `?token=…`；没有 token 时仅接受本机连接。
- **明确边界**：系统通知默认不读取，仅在 `--notifications` 时读取新到的 Toast；进程结束默认关闭，仅在 `--allow-process-control` 与 token 同时存在时生效；网络探测仅在 token 存在且用户点击时执行；始终不读取 IM、邮件、日历、剪贴板、键盘输入或屏幕内容；不安装服务或驱动。只有收到白名单控制指令时才发送系统媒体键/音量键、结束指定非保护进程或执行一次网络探测。

## 要求

- Windows 10/11。
- [Node.js](https://nodejs.org/) ≥ 20（实测 Node.js 26）。
- Windows PowerShell 5.1（Windows 内置）。
- 使用 `--notifications` 时，还需要当前 Windows 环境允许 `UserNotificationListener`（Toast）访问；不可用时伴侣会记录原因并继续以无通知模式运行。
- 推荐入口是根目录唯一的 [`start-companion.cmd`](start-companion.cmd)：它会请求一次 UAC，以管理员权限一次启用全部功能（遥测、CPU 温度尝试、通知、媒体控制、受保护的进程结束、网络诊断），并自动生成/复用 `.clt-process-token` 后在窗口打印。也可手动传 `--token`，并在兼容壁纸的 `companion_token` 中填入相同值。
- 使用 HTTP/TLS 探测时，需要 Windows 10/11 自带的 `curl.exe`（通常位于 `%SystemRoot%\System32\curl.exe`）；缺失时只用其他探测，HTTP 单项会返回 `unavailable`。
- 只有需要 **AMD Ryzen CPU 温度** 时才需要：本机已安装的 AMD Ryzen Master SDK（由 AMD 或主板厂商软件提供；本仓库不分发）。

## 快速开始

1. 下载本仓库（GitHub 页面 **Code → Download ZIP** 或 `git clone`）。
2. 在解压后的目录打开终端，安装唯一依赖：

   ```powershell
   npm install
   ```

3. **推荐：双击 [`start-companion.cmd`](start-companion.cmd) 并在 UAC 中允许**。它会以管理员权限启动同一个伴侣，一次启用当前全部能力：真实遥测、CPU 温度读取尝试、Windows 通知、媒体/音量控制、受保护的进程结束与按需网络诊断；自动生成/复用 `.clt-process-token` 并在窗口打印。保持该窗口打开。若旧伴侣占用 17890，窗口会显示 PID 并先询问 `[Y/N]`，确认后才停止旧进程。

   只想用基础遥测、不要管理员权限、通知、进程控制或网络探测时，可改用：

   ```powershell
   npm start
   ```

4. 在兼容壁纸中启用“连接本地伴侣”。默认连接地址为：

   ```text
   ws://127.0.0.1:17890
   ```

   连接成功后，兼容壁纸媒体面板的上一首、播放/暂停、下一首、音量−、静音、音量+ 会自动启用；未连接伴侣时按钮保持禁用。

5. （可选）把 `start-companion.cmd` 窗口打印的共享 token 填入兼容壁纸的 `companion_token`。它会解锁受保护的进程结束与按需网络诊断（探测仍只在你点击按钮时发送）；未填 token 时这些按钮保持禁用。实时链路数据与进程详情无需 token 即可查看。

6. 需要细粒度/非管理员手动组合时：关闭窗口，改为：

   ```powershell
   npm start -- --allow-process-control --token "use-a-long-random-token"
   ```

   或通过上述 `start-companion.cmd` 一次启用全部功能。手动指定 token 时，把同一 token 填入兼容壁纸的 `companion_token` 设置。**没有匹配 token 时进程控制不会启用。** 该 token 同时解锁按需网络诊断（`net-probes`）；只想要网络诊断而不允许结束进程时，可运行 `npm start -- --token "<same token>"`，不要带 `--allow-process-control`。进程结束前，兼容壁纸应要求用户确认；强制结束不会保存目标进程的数据。若要同时启用通知，运行：

   ```powershell
   node companion/server.mjs --allow-process-control --notifications --token "the-token"
   ```

7. 只用基础模式并手动启用真实 Windows 通知：

   ```powershell
   npm start -- --notifications
   ```

   日志出现 `Windows notifications: live` 后，兼容壁纸会收到启动后新到的 Toast 通知；启动前已有的通知不会重放。需要 Windows 已允许通知访问；如果日志提示不可用，通知保持模拟，其他遥测不受影响。

8. 完整功能也可从终端启动（与双击 `start-companion.cmd` 等价，会请求 UAC）：

   ```powershell
   npm run companion:full
   ```

   如只想在管理员终端里运行基础模式，执行 `npm start`；此时不会自动启用通知、受保护进程结束或网络探测。推荐入口 `start-companion.cmd` 已包含 UAC 与全部能力，无需再单独启动第二份伴侣。

> `start-companion.cmd`（以及等价的 `npm run companion:full`）会同时开启全部能力并以管理员令牌运行；若你不需要这种权限范围，请使用手动命令只开启所需功能。通知在管理员会话下可能被 Windows 拒绝；此时日志会显示原因，遥测和其余能力继续工作。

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
| `--dry-run-controls` | false | 仅测试用：媒体动作只记日志不注入键；进程结束走 helper 的 `-DryRun` 做身份/保护校验，但不真正结束进程；网络探测返回固定合成结果，不触网。 |
| `--allow-process-control` | false | 显式允许结束非保护进程（**必须同时提供非空 `--token`**）；满足条件时才能在已连接、来源允许的客户端上通告 `process-controls`。默认关闭。 |
| `--probe-host <host>` | `223.5.5.5` | 按需「公网 Ping」的 ICMP 目标（`CLT_NET_PROBE_HOST`）；仅设置 token 且用户点击时发送。 |
| `--probe-dns <host>` | `example.com` | 按需 DNS A 记录与 TCP 443 探测的目标（`CLT_NET_PROBE_DNS`）。 |
| `--probe-url <url>` | `https://example.com/` | 按需 HTTP/TLS 探测 URL（`CLT_NET_PROBE_URL`），由 Windows 自带开源 `curl` 请求。 |
| `--notifications` | false | 显式启用 Windows Toast 通知桥：只转发启动后新到的 Toast（应用名、标题、正文）；启动前已有通知仅用于身份去重，不读取正文。默认关闭。 |
| `--notifications-test` | false | 仅测试用：不通告/读取真实 Windows 通知，只在客户端发送 `test-notification` 时生成合成通知事件。普通使用不要带此参数。 |
| `--verbose` | false | 输出连接/断开与 helper 诊断信息。 |
| `--help` | — | 显示帮助。 |

```powershell
npm start -- --port 17890 --interval 3000 --latency-host none --verbose
npm start -- --token "use-a-long-random-token"
npm start -- --notifications
npm start -- --allow-process-control --token "use-a-long-random-token"
npm start -- --token "use-a-long-random-token" --probe-host 223.5.5.5 --probe-dns example.com --probe-url https://example.com/
node companion/server.mjs --help
```

默认的连续延迟探针指向本机默认网关，不会访问公网。把 `--latency-host` 设为你指定的外网地址会产生相应 ICMP 流量；不需要时请使用 `none`。`--probe-*` 目标只用于用户在兼容壁纸中点击的按需诊断，不会自动运行。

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

## 进程详情与结束进程（可选，默认关闭）

- **详情数据**：快照的 `processes[]` 每条包含 `pid`、`name`、`cpu`、`memPct`、`memMb`、`path`、`startedAt`（最多 Top 28，由 CPU 降序）。受保护进程的 `path` 可能为空、`startedAt` 可能为 `null`。路径可能包含本机用户名或安装位置，兼容壁纸应在展示/复制前按自身隐私设置脱敏；本程序不做展示脱敏。
- **启用条件**：必须同时满足 `--allow-process-control`、**非空 `--token`**、`process-control.ps1` 存在且未使用 `--once`。手动 `npm start` 默认不允许结束进程；`start-companion.cmd` 会以管理员权限启用完整功能，并生成/打印本地 token。若只需部分能力，请手动用 `npm start -- --allow-process-control --token "..."` 组合参数。
- **认证与来源**：token 是强制认证层。没有 token 时即使带 `--allow-process-control` 也不会通告 `process-controls`；启用后所有客户端都必须使用匹配的 `?token=` 连接。服务端还会检查浏览器 `Origin`，只允许 `file://`（通常为 `Origin: null`）、`null` 或回环开发地址；但沙盒 iframe 也可能发送 `null`，所以不能只依赖 Origin。**不要公开 `.clt-process-token` 或 `--token`。**
- **请求与结果**：客户端发送 `{"protocol":"clt-hud","v":1,"type":"control","action":"kill-process","pid":1234,"name":"example","requestId":"proc-abc-1"}`；服务端以 `control-result` 返回 `{ requestId, action, ok, pid, name, reason? }`，`reason` 可能是 `disabled`、`forbidden-origin`、`protected`、`name-mismatch`、`not-found`、`access-denied`、`busy`、`bad-request`、`helper-error` 或 `kill-failed`。
- **保护与执行**：服务端校验 PID 为 4–2147483647 的整数、名称非空且 ≤80 字符、`requestId` 合法；拒绝伴侣自身、Windows 关键保护名（System、Idle、Registry、Memory Compression、Secure System、smss、csrss、wininit、winlogon、services、lsass、lsaiso、lsm、MsMpEng、fontdrvhost）与队列过载。首次有效请求才启动 `process-control.ps1`；helper 再次用 `Get-Process` 读取真实进程名，要求与请求名称（忽略 `.exe` 与大小写）一致，再检查自身与保护名单，最后才调用 `Stop-Process -Force`。错误原因不包含底层敏感文本。`--dry-run-controls` 用 `-DryRun` 走同样的校验但不结束进程。
- **能力边界**：只结束单个指定进程，不结束进程树，不修改优先级/挂起/启动项，不读取命令行参数或环境变量，不绕过 Windows 权限。管理员进程通常需要以管理员身份启动伴侣。强制结束不保存数据且不可撤销。兼容壁纸必须在请求前向用户显示明确的二次确认，且仅在实时连接、能力可用、目标仍在最新样本中时允许操作。
- **测试**：`npm test` 中的进程测试只对测试自己创建的一次性 Node 子进程调用 `-DryRun`，不会结束真实应用。

## 网络链路监控与按需诊断

- **实时链路数据**：`network` 对象包含适配器描述、IPv4/前缀、默认网关、DNS 服务器、协商速率/链路状态、上下行速率、延迟/抖动/最近 16 次丢包、延迟最小/平均/最大、累计字节/包、包速率、错误/丢弃、TCP 连接状态（Established/Listen/TimeWait/Other）与 UDP 端点数量，以及按本地端口聚合的 Top 8 端口。这些值只经本机回环发送；兼容壁纸负责展示和脱敏（例如把本地 IPv4、网关、DNS 在隐私模式下遮蔽）。
- **按需探测能力**：需要非空 `--token`、存在 `net-probe.ps1`，客户端来源通过 Origin 检查后，`hello.capabilities` 才包含 `net-probes`。没有单独开关；`start-companion.cmd` 生成的 token 或任意手动 `--token` 都会解锁它，而基础 `npm start` 默认没有 token。客户端只能发送固定的 probe 枚举；服务端不读取客户端提供的地址或命令。
- **探测类型与目标**：
  - `ping-gateway`：向当前默认网关发送 4 次 ICMP（每次 1 s 超时）。
  - `ping-public`：向 `--probe-host`（默认 `223.5.5.5`）发送 4 次 ICMP。
  - `dns`：对 `--probe-dns`（默认 `example.com`）执行 A 记录查询，返回最多 4 个地址与耗时。
  - `tcp`：连接 `--probe-dns:443` 并返回 TCP 连接耗时，不进行 TLS 握手。
  - `http`：用 Windows 自带开源 `curl.exe` 对 `--probe-url`（默认 `https://example.com/`）发一次 HTTP(S) GET，正文丢弃到 `NUL`，返回状态码与 DNS/连接/TLS/TTFB/总耗时；不跟随重定向、不保存页面。
- **协议**：客户端发送 `{"protocol":"clt-hud","v":1,"type":"control","action":"net-probe","probe":"ping-gateway","requestId":"net-abc-1"}`；服务端以 `type:"control-result"` 返回 `probe`、`target`、`ok` 以及 `result`（Ping 的 sent/received/lossPct/minMs/avgMs/maxMs/jitterMs，DNS 的 addresses/durationMs，TCP 的 port/durationMs，HTTP 的 httpStatus/dnsMs/connectMs/tlsMs/ttfbMs/totalMs）或有限的 `reason`（`disabled`、`forbidden-origin`、`no-gateway`、`timeout`、`helper-error`、`unavailable`、`dns-failed`、`connect-failed`、`http-failed`、`busy`）。
- **边界**：探测仅在用户点击时执行，一次只处理一个，带超时；没有后台公网扫描、抓包、端口扫描、页面内容保存或网络设置修改。`--dry-run-controls` 下返回固定合成结果且不发起任何探测，供自动化测试使用。

## Windows 系统通知（可选）

Windows 通知读取是**显式 opt-in**；默认 `npm start` 不读取通知，推荐入口 `start-companion.cmd` 会显式开启它。

- 启用：推荐双击 `start-companion.cmd`；或手动运行 `npm start -- --notifications`。该功能使用 Windows 的 `UserNotificationListener`（Toast 类型），普通权限即可查询/请求系统授权。若在管理员会话下 Windows 拒绝通知访问，关闭后改用手动 `--notifications` 启动（此时 CPU 温度可能为 `--`）。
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
- 进程列表发送进程名、PID、CPU、内存、可执行路径与启动时间到本机回环客户端；兼容壁纸负责脱敏。进程结束默认关闭，必须同时使用 `--allow-process-control` 与非空 token；所有结束请求还要通过来源、保护名单与实时进程名/PID 校验。
- 网络数据包含适配器、本地地址/网关/DNS、累计流量、丢包与连接状态，仅发往本机回环客户端；按需探测仅在设置 token 且用户点击时发送少量 ICMP/DNS/TCP/HTTP 流量，目标由伴侣启动参数决定；不抓包、不读取页面内容、不修改防火墙或网络设置。
- 本地 token 文件 `.clt-process-token` 仅用于让兼容壁纸与伴侣匹配认证，等价于访问本机回环伴侣的凭据；不要提交或分享。`.gitignore` 已忽略该文件。
- 不写入遥测历史；不安装服务/驱动/开机启动项。
- 通知 helper 不保存通知正文；内存中最多保留 512 个已见通知身份用于去重，退出即清空。窗口/通知文本会发送到本机回环客户端，请使用兼容壁纸的脱敏/隐私模式。
- **窗口标题和应用名可能包含敏感信息**，它们会发送到本机回环客户端。请使用兼容壁纸的脱敏/隐私模式；不要把含本机信息的 `npm run once` 输出发到公开 Issue。
- 可选 token 通过回环 URL 查询参数传递，默认不写入日志。不需要 token 时请勿在不可信的本机环境中开放其他端口转发。
- 完整的采集清单、管理员模式风险和仓库隐私约定见 [`PRIVACY.md`](PRIVACY.md)。

## 客户端协议

WebSocket 消息为 UTF-8 JSON，协议名 `clt-hud`、版本 `1`。服务端会在连接时发送 `hello` 与最近一次 `snapshot`，默认每 2000 ms 推送一次快照；支持 `ping`/`pong` 和白名单 `control` 动作。控制能力通过 `hello.data.capabilities` 中的 `controls` 通告；`process-controls` 仅在 `--allow-process-control` 与非空 token 同时启用、且当前连接来源允许时通告；`net-probes` 需要非空 token 且当前连接来源允许（无需结束进程的开关）；进程结束与网络探测结果均用 `control-result` 回传。通知桥就绪后会重新发送携带 `notifications` 能力与 `eventBuckets:["notification"]` 的 `hello`，并通过 `events` 消息推送通知事件。字段、示例与限制见 [`PROTOCOL.md`](PROTOCOL.md)。

本仓库只实现采集端。壁纸端应自行执行字段钳制、HTML 转义以及隐私脱敏——伴侣传来的文本不等于可以直接信任的 HTML。

## 测试

```powershell
npm test
```

测试仅在 Windows 上运行：通过 Windows PowerShell 解析 AMD CLI 输出样例并检查使用 `GetPMTableData`；以 `-DryRun` 检查媒体控制 helper 的六动作白名单；以 `-SelfTest` 检查通知 helper 的事件形状、文本清理与长度边界；对测试自己创建的一次性 Node 子进程执行进程控制 helper 的 `-DryRun`，验证名称匹配与保护名单且不会结束目标；对 `127.0.0.1` 执行网络探测 helper 的两次本地 Ping，验证返回字段有界。测试不会启动 AMD CLI、不会触发 UAC、不会读取真实温度、不会读取真实通知，也不会注入任何媒体/音量键、结束真实应用或发起公网网络探测。

## 目录结构

```text
.
├─ companion/
│  ├─ server.mjs          WebSocket 服务、token、心跳/背压
│  ├─ telemetry.ps1       常驻 PowerShell 采样器
│  ├─ amd-temp.ps1        可选的 AMD Ryzen Master SDK 温度桥
│  ├─ media-control.ps1   媒体/音量键控制 helper
│  ├─ process-control.ps1 可选的进程结束 helper（--allow-process-control + token）
│  ├─ process-token.mjs   读取/生成 .clt-process-token 并打印
│  ├─ net-probe.ps1       可选的按需 Ping/DNS/TCP 探测 helper
│  ├─ notifications.ps1   可选的 Windows Toast 通知桥（--notifications）
│  └─ start-elevated.ps1  UAC 启动器
├─ tests/
│  ├─ amd-temp.test.mjs   温度输出解析测试
│  ├─ media-control.test.mjs 媒体控制白名单 dry-run 测试
│  ├─ notifications.test.mjs 通知 helper 自测
│  ├─ process-control.test.mjs 进程控制 helper dry-run 测试
│  └─ net-probe.test.mjs  网络探测 helper 回环 Ping 测试
├─ start-companion.cmd    唯一推荐启动器：UAC 完整功能（通知/进程/网络/媒体/温度尝试）并打印 token
├─ package.json
├─ PRIVACY.md
├─ PROTOCOL.md
└─ LICENSE
```

## English quick start

1. Install Node.js 20+ on Windows 10/11.
2. Download this repository and run `npm install`.
3. Recommended: double-click `start-companion.cmd` and approve the UAC prompt. It runs the same companion as administrator and enables every current capability in one launch: live telemetry, CPU-temperature attempt, new Windows toast notifications, media/volume controls, protected process termination and on-demand network diagnostics. It creates/reuses `.clt-process-token` and prints the shared token; keep the window open. If an older companion already owns port 17890, it shows the PID and asks `[Y/N]` before stopping only the verified companion process. For basic permissions only (no notifications, process control or network probes; CPU temperature may show `--`), run `npm start` instead.
4. Enable the local companion in a compatible wallpaper; the default endpoint is `ws://127.0.0.1:17890`.
5. Enter the shared token printed by `start-companion.cmd` into the compatible wallpaper's `companion_token` setting. It unlocks protected process termination and on-demand network probes (still click-only). Real-time network inspections and process details work without a token.
6. For granular/non-admin control, run the companion manually with only the needed flags, for example `npm start -- --notifications`, `npm start -- --token "<secret>"` (probes only), or `npm start -- --allow-process-control --token "<secret>"` (process termination plus probes; requires a matching token). Notifications already present at startup are ignored; access must be allowed by Windows. If notifications are unavailable, telemetry continues and that event bucket stays simulated. Termination requests also require the correct local origin, a name/PID match and protection checks; probes use fixed enumerations and never accept arbitrary addresses from the browser.
7. CPU temperature on AMD Ryzen is attempted by `start-companion.cmd` / `npm run companion:full`; those launchers must run elevated. Basic `npm start` may show `--` for temperature. GPU temperature and CPU frequency are not collected.

When connected, compatible wallpapers can use the companion to send previous/next, play/pause, volume down/up and mute actions as Windows media/volume keys. Use `--no-controls` to disable this channel completely. Process termination is off by default and requires explicit `--allow-process-control` plus a matching shared token; it force-stops one name/PID-verified non-protected process at a time and is irreversible. Network monitoring is available in real time; on-demand gateway/public Ping, DNS, TCP and curl-based HTTP/TLS probes require a non-empty token, use fixed target settings, and run only when clicked. Notifications are off by default; with explicit `--notifications`, only newly arriving Windows toast notifications are read after startup. Messages, mail, calendar and clipboard are never read. The companion binds to `127.0.0.1` only. See [PRIVACY.md](PRIVACY.md) and [PROTOCOL.md](PROTOCOL.md).

## 许可与声明

- 代码采用 MIT License，见 [`LICENSE`](LICENSE)。
- 依赖 [`ws`](https://github.com/websockets/ws)（MIT）。本仓库不分发 AMD SDK、Wallpaper Engine 或 Windows 组件。
- 本项目与 Valve、Wallpaper Engine、AMD、Microsoft 无隶属或官方背书关系；相关名称仅用于说明兼容性。
- CPU 温度读取依赖用户自行安装的 AMD Ryzen Master SDK。请遵守你与本机软件相关的许可条款。
