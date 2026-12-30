# 隐私与数据边界

本仓库是一个**本地程序**，不包含遥测上传、统计分析、账号系统、广告、崩溃报告或自动更新。这里的“数据”只在本机生成，并通过回环 WebSocket 发送给本机客户端。

## 1. 采集哪些数据

伴侣会读取并通过 `ws://127.0.0.1:<port>` 提供：

- 主机信息：计算机名、操作系统版本、架构、运行时间、CPU/GPU 型号、核心/线程数、内存总量、显卡显存总量、系统盘符、当前 Windows 用户名、默认路由接口的局域网 IP。
- 指标：CPU 负载；内存使用量/百分比；系统盘使用量/百分比与磁盘读写速率；网络接口吞吐量；到指定目标（默认是默认网关）的 ICMP 延迟/抖动；GPU 负载与显存占用；电池电量；端口数量；进程数量。
- 网络链路：当前默认路由接口的描述、IPv4/前缀、默认网关、DNS 服务器、协商速率与链路状态；累计收发字节/包、错误/丢弃、包速率、延迟最小/平均/最大、最近 16 次延迟采样的丢包率、链路利用率估计、TCP 连接状态计数与 UDP 端点数量。仅由伴侣读取并通过回环发送给本机客户端；展示脱敏由兼容壁纸处理。
- 进程列表：进程名、PID、CPU 占用、内存占用、可执行文件路径、启动时间（按 CPU 排序后的 Top 28；路径/启动时间对受保护进程可能为空）。
- 前台窗口：前台应用进程名与窗口标题。
- 网络：默认路由接口名/描述、模式启发式（direct/offline/proxy/vpn）、默认网关或代理描述、按端口聚合的活动 TCP/UDP 端口计数。
- CPU 温度（可选）：普通权限下尝试 ACPI 热区；管理员模式下尝试本机已安装、AMD 签名的 Ryzen Master SDK CLI。
- Windows Toast 通知（仅显式 `--notifications`，默认关闭）：**启动后新出现**且仍在操作中心的 Toast 的应用显示名、标题、正文文本、创建时间、通知 ID。图片、按钮和输入框等非文本内容不提取；启动时已有通知只读取应用 ID/通知 ID/创建时间作为去重基线，不读取标题或正文。

**前台窗口标题、进程名/路径和局域网 IP 可能包含个人或组织敏感信息。** 它们仅发送给本机回环客户端；兼容壁纸负责脱敏/隐藏。本程序自身不做展示脱敏。

## 2. 不采集哪些数据

- 默认不读取系统通知；仅在显式 `--notifications` 时读取启动后新到的 Toast 文本，且始终不读取 IM 消息、邮件内容、日历、剪贴板或输入法内容。
- 不监听或记录键盘、鼠标、摄像头或麦克风。
- 媒体控制 helper 仅在收到白名单 `control` 指令时注入系统媒体键/音量键；它不读取按键内容、屏幕或音频。
- 按需网络探测默认不运行，仅在用户点击兼容壁纸的探测按钮且伴侣设置了非空 token 时，对固定枚举的目标发起一次 Ping/DNS/TCP/HTTP 探测；不后台自动重复。
- 进程结束默认关闭。仅在显式 `--allow-process-control` 且存在非空 token 时，才接受通过认证与来源检查的 `kill-process` 请求，且只结束名称/PID 与当前进程一致的非保护单个进程；不结束进程树，不修改优先级/启动项，不读取命令行参数或环境变量。
- 不截屏、不录屏、不读取文件内容、不扫描浏览器历史。
- 不读取 Steam 账号、产品密钥、密码或 token 文件。
- 不发送数据到任何外部服务器；不下载远程内容。
- 不自动检查更新。

## 3. 网络行为

- WebSocket 服务只绑定 `127.0.0.1`，不监听局域网/公网接口；不需要在防火墙开放入站端口。
- 可选的 ICMP 延迟探测默认只访问本机默认网关。通过 `--latency-host` 指定域名/公网地址时，会向该目标发送 ICMP echo；通过 `--latency-host none` 可完全关闭。
- Node 依赖安装（`npm install`）会从 npm registry 下载 `ws`；这是用户显式执行的包管理操作，不是伴侣运行期间的遥测上传。
- 没有 DNS 查询、NTP、CDN、崩溃上报或“退出时统计”等隐藏网络请求。Windows CIM/WMI 查询和 PowerShell 均在本机执行。
- 例外是用户点击触发的网络诊断：向默认网关/`--latency-host` 发 ICMP、向 `--probe-host`（默认 `223.5.5.5`）发 4 次 ICMP、向 `--probe-dns`（默认 `example.com`）发 DNS A 记录查询或 TCP 443 连接、用 curl 向 `--probe-url`（默认 `https://example.com/`）发一次 HTTP(S) GET。仅设置 token 且手动点击时才发送。

## 4. 数据存储与临时文件

- 伴侣不保存遥测历史、不写数据库、不写日志文件（除非用户自行重定向终端输出）。
- 不写注册表、不安装 Windows 服务、不创建开机启动项或计划任务。
- 普通运行时只写 Node 依赖目录。
- 通知桥不保存通知正文、不写通知历史；通知 helper 的内存中最多保留 512 个已见通知身份用于去重，进程退出即清空。
- 完整功能启动器 `start-companion.cmd` 会在仓库根目录读取/生成 `.clt-process-token`（随机 token，供兼容壁纸与伴侣认证匹配）；该文件已被 `.gitignore` 忽略。不要提交、公开或分享它。只使用手动基础 `npm start` 且未指定 `--token` 时不会创建该文件。
- 管理员温度模式调用 AMD CLI 时，会在当前用户的临时目录创建两个临时文件用于捕获 CLI 的 stdout/stderr，读取后立即删除；不会保留传感器历史。
- 本项目不会自动修改 AMD SDK、驱动或 Windows 电源/游戏/隐私设置。

## 5. 可选 token

- 当使用 `--token` 时，客户端 URL 需要附带 `?token=...`。token 只通过本机回环连接传输，默认不打印。
- token 并不加密数据；它只用于拒绝没有 token 的本机 WebSocket 客户端。不要把含 token 的 URL、日志或配置发到公开 Issue。
- 不需要 token 时，任何能连接本机回环端口的本机进程都可以读取同伴侣相同的数据；请理解这一点。

## 6. 媒体控制

- 控制通道只影响 Windows 的系统媒体键/音量键，且只在已连接客户端发送 `control` 消息时触发；不会持续注入输入。
- `media-control.ps1` 是隐藏的常驻 PowerShell helper，等待六种白名单动作；不读取任何输入设备、不截屏、不需要管理员权限或驱动。
- 音量键改变系统默认输出设备的音量（步进由 Windows 决定），静音键切换系统静音；这是用户点击壁纸按钮后的预期效果。
- `--no-controls` 完全关闭控制通道和 helper；`--dry-run-controls` 仅用于测试，不注入任何键。
- 其他本机客户端如果能够连接回环端口（且知道 token），也可以触发这些控制动作；启用 token 或 `--no-controls` 可限制这种能力。

## 7. 可选进程结束

- 进程结束是显式 opt-in：必须同时使用 `--allow-process-control` 与非空 `--token`。唯一推荐启动器 `start-companion.cmd` 会以管理员权限一次开启完整功能，并自动读取/生成 `.clt-process-token` 后打印 token；把相同值填入兼容壁纸的 `companion_token`。
- 非空 token 时所有 WebSocket 客户端都必须通过 `?token=` 校验。服务端另外检查浏览器 `Origin`，只允许本地壁纸（通常 `Origin: null`）或无 Origin 的本机客户端、回环开发地址；但 `file://` 与沙盒 iframe 都可能发送 `null`，因此 token 才是强制认证层。
- `process-control.ps1` 是独立 PowerShell helper，仅在收到首个有效结束请求时启动。服务端与 helper 会拒绝伴侣自身、Windows 关键保护名（System、Idle、Registry、Memory Compression、Secure System、smss、csrss、wininit、winlogon、services、lsass、lsaiso、lsm、MsMpEng、fontdrvhost）、名称与 PID 不匹配的目标及权限不足的目标。
- 成功时调用 `Stop-Process -Force`，**不会保存目标进程的数据，不可撤销**。不结束进程树；不提供挂起、优先级或启动项修改；不采集命令行参数、环境变量或进程内存。管理员进程通常需要以管理员身份启动伴侣，程序不会绕过 Windows 权限。
- 结果只通过本机回环以 `control-result` 返回请求 ID、PID、名称、成功标志和有限的失败原因；不把底层异常文本、路径或 token 写入日志。
- `--dry-run-controls` 使用 helper 的 `-DryRun` 执行完整身份/保护校验，但不真正结束进程；公开测试只对自己创建的一次性 Node 子进程执行 dry-run，不会结束真实应用。
- 手动 `npm start` 默认不会通告 `process-controls`，也无法执行结束请求；如需彻底关闭相关能力，不要传入 `--allow-process-control` 并使用基础 `npm start`（`start-companion.cmd` 是完整功能入口，会显式开启）。兼容壁纸应在结束前向用户显示明确的二次确认。

## 8. 按需网络诊断

- 实时网络遥测不产生公网流量（连续延迟探测默认只到默认网关；可用 `--latency-host none` 完全关闭）。
- 按需探测（`net-probes`）需要非空 `--token`；兼容壁纸侧用相同 token 连接，用户点击五个按钮之一才发起。客户端只能传 `ping-gateway`、`ping-public`、`dns`、`tcp`、`http` 枚举；服务端决定目标，不能由客户端指定任意地址/端口或命令。
- 默认目标：网关（`ping-gateway`）、`223.5.5.5`（`ping-public`）、`example.com`（`dns` 与 `tcp:443`）、`https://example.com/`（`http`）。可用 `--probe-host`、`--probe-dns`、`--probe-url` 覆盖；HTTP/TLS 使用 Windows 自带开源 `curl.exe`，找不到时返回 `unavailable`。
- 探测一次只处理一个，带超时，失败只返回有限的 reason（如 `timeout`、`dns-failed`、`connect-failed`、`http-failed`），不返回底层异常文本。`--dry-run-controls` 返回固定合成结果、不产生网络流量。
- HTTP 探测只发一次 GET，响应正文直接丢弃到 `NUL`（不保存、不解析 HTML），不跟随重定向，不忽略证书校验错误。探测不抓包、不扫描端口、不读取其他进程流量、不修改防火墙/代理/路由/网络设置，也不读取 DNS 缓存或浏览历史。
- 本地 `.clt-process-token` 同样能解锁网络探测能力，请勿公开。要禁用探测，不传 `--token` 即可（进程控制也同时不可用）；仅要禁用进程结束而保留探测时，运行 `npm start -- --token "<secret>"` 且不要带 `--allow-process-control`。

## 9. 可选 Windows 通知

- 通知桥仅在显式 `--notifications` 启动参数下运行；手动 `npm start` 和兼容壁纸本身都不会读取通知，而推荐入口 `start-companion.cmd` 会自动带上该参数，因此双击前请确认你接受启动后新到 Toast 文本经本机回环显示。
- `notifications.ps1` 调用 Windows 的 `UserNotificationListener`（Toast 类型），普通权限即可请求；它不绕过 Windows 权限、不直接读取通知数据库，也不使用 UI Automation/截图。
- 启动时先查询/请求通知访问，再读取当前通知身份作为基线；**不读取已有通知的标题或正文**。只有该进程运行期间新出现的 Toast 才会被转换并发送。
- 通知事件仅通过 `ws://127.0.0.1` 发给已连接的本机客户端（启用 token 时同样需要 token）。不发送到任何外部服务器、不写入文件、默认不打印到终端；`--verbose` 也不打印通知正文。
- 通知正文可能包含验证码、姓名、地址、健康信息等敏感内容。该功能默认关闭；启用前请确认本机访问者可信，并由兼容客户端执行脱敏、黑名单和关键词过滤。若要停止读取，退出伴侣或改用不带 `--notifications` 的启动方式。
- 通知桥不可用（权限被拒、系统/版本不支持、helper 异常）时只记录非内容型原因，遥测、媒体控制和普通模拟事件流继续工作。
- `--notifications-test` 是自动化测试开关：它不访问 Windows 通知，不读取真实内容，只把带 token 的测试客户端发来的合成消息转为事件；正常使用请勿启用。

## 10. 管理员模式

只有用户显式运行管理员启动脚本/在管理员终端运行 `npm start` 时，伴侣才持有管理员令牌。管理员令牌用于调用本机 AMD Ryzen Master SDK CLI 以读取 CPU 温度，也意味着 Node 进程和采样脚本处于提升后的权限环境。请：

- 只在需要 AMD Ryzen CPU 温度时使用管理员模式；
- 管理员令牌也会提高进程结束权限：以管理员身份启动伴侣后，它可以结束当前用户令牌下能够结束的更多非保护进程；请只在需要时使用管理员模式，并确认目标后再确认结束。
- 只从你信任的本仓库副本运行管理员快捷方式；
- 确保 AMD SDK CLI 由 AMD/主板厂商安装且具有有效的 AMD 签名（程序会校验 Authenticode 签名）。

本程序不安装内核驱动；它只调用已经安装的 AMD 签名 CLI。AMD SDK/驱动的许可与更新由 AMD 及其分发方负责。

## 11. 仓库与开发者隐私

- 本仓库不包含开发者真实姓名、个人邮箱、Windows 用户名、计算机名、局域网 IP、Steam ID、token、截图或本机绝对路径。
- Git 提交使用 GitHub noreply 身份，不使用本机全局 `git config` 中的姓名/邮箱。
- 测试和示例只使用合成数据（例如占位主机名、示例数值、AMD CLI 输出样例），不采集真实温度、真实通知内容或本机指纹；媒体控制测试只使用 `-DryRun`，不会按下真实按键；通知测试只使用 `-SelfTest` 的固定文本 fixture，不调用 Windows 通知 API；进程测试只对测试创建的一次性子进程执行 `-DryRun`，不结束真实应用；网络探测测试只对 `127.0.0.1` 发两次本地 Ping，不访问公网。`.clt-process-token` 不纳入版本控制。
- 提交 Issue/截图前请先移除自己的主机名、账号名、IP、窗口标题、进程名、token 和其他个人信息。

## 12. 范围外

兼容壁纸可能自行实现脱敏、过滤或存储（例如浏览器的 `localStorage`）。那些行为由壁纸端负责，不在本仓库的控制范围内。本程序只负责在本机回环 WebSocket 上提供数据。
