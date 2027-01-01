# CLT // ORBITAL — 原生 Rust 后台

`clt-backend` 是 v2.0.0 起的**默认本地后台**，当前版本 **v2.6.0**。它用单一可执行文件替换原来的 Node companion、Node AI Bridge、PowerShell 启动器与语音 helper；Wallpaper Engine 前端、Preset Studio、AI 控制台网页、`clt-hud`/`clt-ai` 协议与本地配置格式保持兼容。v2.1.0 为 64 路全实时矩阵新增 `metrics.cpuCoreLoads`（逐逻辑处理器负载）并把 Top 进程从 28 行扩到 40 行；v2.2.0 新增点击触发的出口/代理/DNS 审计、线路质量采样与可选用户自装 NextTrace 的 JSON 路径追踪（不下载、不捆绑、仅 ICMP）；v2.3.0 为 Web 前端新增原创 SHIPBOARD 舰载终端主题（OXIDE/HARBOUR/DRIFT 三舰系，HUD/Studio/AI 控制台），Rust 主体无行为变化，但需以 2.3.0 的 release 与新的 `project.json`/静态资源匹配。v2.4.0 为桌面伴侣新增原创品牌图标、`--tray` 控制台隐藏与原生 Companion Center。**v2.5.0 改为真正的单进程**：托盘/Companion Center 主线程与本地服务线程（独立 Tokio runtime）都在同一个 `clt-backend.exe` 内，重启服务保持同一 PID、不再启动子进程；AI 语音不再注册独立托盘图标，`Ctrl+Alt+Space` 与 HUD AI 按钮保留。**v2.6.0 把正式入口改为独立 GUI 可执行文件**：release 使用 Windows GUI 子系统，直接双击已安装 exe 或桌面 `CLT ORBITAL` 快捷方式即可（无参数等价于 `--tray`），自动请求 UAC；安装器写入项目根 `project-root.txt` 并创建快捷方式；`03` 脚本仅保留兼容；CLI 参数仍可在终端/管道中使用。设计与隐私边界见 [docs/12](../docs/12-companion-ui.md)。

运行时不需要 Node.js、PowerShell、WinForms、Python 或外部语音子进程，也不再启动第二个 `clt-backend.exe`。Node/PowerShell 源仍保留在仓库中，可手动启动作为回退或对照。

## 安装与启动

```powershell
npm run rust:build      # cargo build --release --bin clt-backend（GUI 子系统）
npm run rust:install    # 复制 release、写入 project-root.txt 提示、创建桌面 CLT ORBITAL 快捷方式
npm run rust:run -- --once
```

- **正式入口**：直接双击 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`，或双击桌面的 **`CLT ORBITAL`** 快捷方式。release 是 Windows GUI 子系统（PE subsystem 2），双击不会闪控制台；不带参数即完整 Companion：请求一次 UAC、单实例检查、显示 Companion Center、注册唯一一枚品牌托盘图标并启动同进程本地服务（等价于 `--tray`）。关闭窗口只隐藏，单击/双击托盘图标或右键 `Open Companion Center` 可再次打开。v2.5.0 起 UI 主线程与本地服务在同一个进程中；`重启服务` 在同一 PID 内重建服务线程，不再有 `--parent-pid` 后台子进程。
- **`03` 只保留兼容**：`03-启动完整功能伴侣.cmd` / `03-启动完整功能伴侣-托盘.vbs` 仍通过 `wscript` 无窗口调用同一个已安装 exe 的 `--tray`；功能不变，但不再是推荐入口。
- **安装器的定位提示与快捷方式**：`scripts/install-rust.mjs` 把 release 复制到 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`，写入 UTF-8 项目根提示 `…\CLT-ORBITAL\bin\project-root.txt` 与 `…\CLT-ORBITAL\project-root.txt`，用 `WScript.Shell` 在用户桌面创建 `CLT ORBITAL.lnk`（目标 = 已安装 exe、工作目录 = 项目根、图标 = exe、说明 `CLT // ORBITAL Companion`）。`CLT_SKIP_SHORTCUT=1` 跳过快捷方式，`CLT_SHORTCUT_DIR` 覆盖桌面目录（测试用）。移动项目后重新运行 `npm run rust:install` 刷新提示。
- **项目根解析顺序**（`launcher.rs`，每个候选都必须同时含 `ai/admin.html` 与 `ai/admin.js`）：`CLT_PROJECT_ROOT` 环境变量 → 当前工作目录 → exe 所在目录 → exe 同目录 `project-root.txt` → exe 父目录向上最多 5 层 → `%LOCALAPPDATA%\CLT-ORBITAL\project-root.txt`。全部失败时报错并提示从项目目录启动或重新安装。
- **CLI 与终端**：`--version`、`--help`、`--once`、手动服务模式仍按原 CLI 工作。release GUI 构建在非托盘调用时会附着父控制台（`AttachConsole(ATTACH_PARENT_PROCESS)`），但已有有效管道/重定向句柄（Node、测试框架、`|`）保持不变。PowerShell 对 GUI 程序的命令替换 `$(& exe --version)` 不会自动等待，请在脚本中使用 `& exe --version | Out-String`、`Start-Process -Wait -RedirectStandardOutput`、`npm run rust:run -- --version` 或 Node/Python 的管道 API。直接运行无参数的已安装 exe 是完整 GUI 入口，不是只读 CLI；手动服务模式请带服务参数（不要带 `--tray`）。
- 构建图标资源需要 Windows SDK 的 `rc.exe`：`build.rs` 用 `winresource` 把 [`assets/clt-orbital.ico`](clt-backend/assets/clt-orbital.ico)（16–256 px 九种尺寸）嵌入为 EXE 图标资源（ID 1）并写入版本信息；`launcher.rs` 同时用它作为托盘/窗口图标。
- 为什么安装到用户目录：若项目/构建产物位于带 Low Integrity 标签的目录（例如某些工具沙箱中的工作区），Windows 会把由该文件启动的进程降到 Low Integrity，`Shell_NotifyIcon`、UIPI 相关功能会失败。复制到未标记用户目录后是可正常工作的 Medium/High Integrity 进程。`rust:install` 会检查异常标签；不要直接用工作区里的 debug 构建当正式桌面入口。
- 升级自旧版时，先退出正在运行的旧 `CLT Companion` 托盘，再双击新版 exe/快捷方式（或兼容的 03）。旧 Node 托盘与 Rust 启动器共用 `Local\CLT-ORBITAL-CompanionTray` 单实例互斥量；旧托盘存在时新启动实例会按设计直接退出，不会自动杀掉或热替换旧进程。
- 首次运行会继续读取现有 `.clt-process-token`；不会改写已有 AI Key、模型缓存或语音设置。

## 命令与模式

```powershell
# 无参数 / 双击：完整 Companion（托盘 + Companion Center + 同进程服务）
%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe

# 显式 --tray（03/VBS/UAC 交接使用；与控制台/服务参数互斥）
clt-backend.exe --tray

# 遥测快照、帮助与版本（终端/管道/重定向可读）
cargo run --manifest-path rust/Cargo.toml -- --once
cargo run --manifest-path rust/Cargo.toml -- --version
clt-backend.exe --help | Out-String

# 手动原生后台（对照用；动态端口，不占默认 17890）
cargo run --manifest-path rust/Cargo.toml -- --port 17990 --ai-port 17991 --token dev-only --interval 2000

# 手动/legacy 方式启动后台的参数示例（token 通过文件读取，不在命令行中）；
# v2.5.0+ 的 --tray 在同进程内复用同等配置，不会传 --parent-pid
clt-backend.exe --port 17890 --ai-port 17891 --token-file .clt-process-token --ensure-token `
  --notifications --local-events --allow-process-control --ai-bridge --assistant --parent-pid <launcher-pid>

# 可选：显式指定用户自行安装的 NextTrace（不随项目分发）
clt-backend.exe --port 17890 --token <shared-token> --nexttrace-bin "C:\Tools\nexttrace.exe"
```

`--tray` 是完整 GUI 入口的显式形式，不能和服务参数/显式 token 同用；它内部启动服务线程，不再创建子进程。无参数启动等价于 `--tray`。端口也可由 `CLT_COMPANION_PORT`/`CLT_AI_PORT` 提供；其余 CLI/env 与旧 companion 对齐，见 `src/cli.rs --help`。正常日志写入 `%LOCALAPPDATA%\CLT-ORBITAL\logs\`（`CLT_LOG_DIR` 可在测试中覆盖），宿主每次启动轮转，每个流保留最近 5 份；同一次运行内的服务重启追加到当前日志。

## 模块

| 模块 | 职责 |
|---|---|
| `main.rs` | v2.6.0 启动分流：release GUI 子系统、无参数注入 `--tray`、CLI 的 `AttachConsole` 兼容、`--once` 与服务模式入口 |
| `server.rs` / `protocol.rs` / `origin.rs` / `token.rs` | 回环-only axum WebSocket，`clt-hud` v1 hello/snapshot/events/control-result/pong；token 常量时间校验；Origin 过滤能力；动态通知/事件日志能力 |
| `telemetry.rs` / `win_net.rs` / `win_perf.rs` / `amd_temp.rs` | 原生主机/CPU/内存/磁盘/GPU/进程/前台窗口/电池/网络接口/TCP-UDP/端口/延迟；每逻辑处理器 `cpuCoreLoads`（最多 64）与 Top 40 进程；PDH 显存与磁盘 IO；可选 AMD Ryzen Master 签名 CLI CPU 温度（管理员时后台刷新） |
| `net_audit.rs` / `nexttrace.rs` | v2.2.0：出口 IP 多源审计（固定 ipwho.is / ip.sb / ipip.net）、本机代理/全量适配器/路由源/DNS 出站、10 次线路质量采样；可选用户自装 NextTrace 的固定参数 JSON 路径追踪（不自动下载、不捆绑、默认禁用 GeoIP、仅 ICMP）；`--dry-run-controls` 只返回标记的测试夹具 |
| `process_control.rs` / `media.rs` / `net_probe.rs` | 受保护进程结束、媒体键队列、五类按需网络诊断（均支持 dry-run） |
| `local_events.rs` / `eventlog.rs` / `toast.rs` | 真实遥测持续阈值告警（中英文规则/锁存/冷却/间隙重置）、Win32 Event Log 新 System/Application Critical+Error 读取、WinRT `UserNotificationListener` 新 Toast 读取（启动时已有内容只作基线） |
| `ai_providers.rs` / `ai_bridge.rs` + `ai_bridge/*.rs` | 24 家厂商注册与四类流式协议、AI 配置/模型缓存、控制台静态资源与严格 CSP、`/api/*`、`/ws`、NDJSON 流式对话、单流互斥、assistant 设置/上下文/STT 上传/试听/会话状态机 |
| `assistant.rs` / `voice.rs` + `voice/*.rs` | 助手纯函数；全局热键窗口线程（默认伴侣用 `start_embedded()` 不注册独立语音托盘）；WinMM WAV 采集；SAPI COM 本机识别/合成；Edge Read Aloud WebSocket（Sec-MS-GEC v2）与离线回退；取消/冷却/临时文件清理 |
| `voice_adapter.rs` | 把语音运行时的强类型事件映射到 AI Bridge 的 `VoiceRuntime` 接口 |
| `service.rs` | v2.5.0 单进程服务：`ServiceHandle` 专用线程与 Tokio runtime、端口就绪等待、取消令牌、同端口停止/重启；与 CLI 共用 `service::run`；监控线程退出回收；托盘模式下直接写日志 |
| `launcher.rs` | UAC 自提升、单实例、端口占用检查（仅停止经确认的旧 CLT 进程）、项目根 hint 解析、日志初始化、品牌图标、托盘菜单、原生 Companion Center（状态/单进程说明/按钮）、同进程服务启停/重启；手动 CLI 服务模式仍支持 `--parent-pid` 看门狗 |

## 兼容性与数据

- `clt-hud` v1 与 `clt-ai` v1 的字段/语义由现有 `wallpaper/`、`ai/admin.html/js` 验证；v2.1.0 只在快照 `metrics` 增加向后兼容的 `cpuCoreLoads`（缺失时反序列化为空；未知字段在 Node/旧前端被忽略），并把进程行数上限增至 40。WE 属性没有新增/重命名/删除，但 `slot_preset` 新增 `realtime64` 选项；Schema 的槽位 `sourceType` 新增 `core` / `cpuRank` 及 `coreIndex` / `processRank`。
- AI 数据：`%APPDATA%\CLT-ORBITAL\ai-config.json` 与 `ai-models.json`，可用 `CLT_AI_DATA_DIR` 覆盖。与 Node 版 schema 兼容；已有 DeepSeek/OpenAI 等设置直接沿用。状态文件原子写入，损坏文件保留 `.corrupt-<ms>.bak`。
- token：`.clt-process-token`（48 位十六进制，继续兼容 WE 的 `companion_token` 与 AI 控制台）。v2.5.0+ 托盘模式下 token 只在进程内传递，不进入命令行；手动/legacy CLI 服务可用 `--token-file` 读取；日志/API 不返回 Key 或 token。
- 通知/事件日志/语音默认或按启动器需要启用；原始 Toast/事件正文只在本地事件通道发送，不写日志；麦克风仅在用户触发后打开；云端 STT 为显式 opt-in。

## 验证

```powershell
npm run rust:check
npm run rust:test
npm run rust:build
npm run rust:install
npm run rust:e2e        # 现有 AI 控制台/HUD 与 WE/Studio 两套浏览器 E2E，切到已安装的 Rust 后台
npm run rust:verify     # 以上全部
```

`rust:e2e` 调用 `tests/e2e/ai.mjs` 与 `tests/e2e/run.mjs`，通过 `CLT_RUST_E2E_BIN` 选择原生后台；测试只在动态端口、临时 AI 数据目录与 mock 厂商上运行，不接触真实 Key、默认 17890/17891 或用户配置。最终 v2.6.0 的测试数量（Rust 139 单元 + wire 1 + native 3；浏览器 AI 2/2、WE/Studio 21/21）、live Windows 诊断与未自动化项记录在 [docs/07-verification.md](../docs/07-verification.md) 与 [docs/09-rust-backend-migration.md](../docs/09-rust-backend-migration.md)。

v2.6.0 的 GUI 验证使用 Medium Integrity debug 副本，**不传任何参数**，cwd 与 `LOCALAPPDATA` 指向临时目录、仅 exe 同目录有 `project-root.txt`，在 27990/27991 动态端口确认了 16 项检查：无参数启动打开 Companion Center 与 tray host、hint 定位项目根、同一 PID 持有两个端口且进程数为 1、`/api/assistant` 返回 `voiceReady=true`/`hotkeyRegistered=true`、关闭窗口只隐藏、托盘左键消息重开、重启服务约 226 ms 且 PID 不变、端口冲突时 OFFLINE 并禁用 AI 按钮、释放后重启恢复、退出后进程与端口清零。release 另行确认：PE subsystem = 2 (GUI)、FileVersion/ProductVersion = 2.6.0、安装版 6,569,984 bytes、`--version` 输出 `clt-backend 2.6.0`、`--help` 含无参数启动说明、`--once` 通过管道输出合法 `source=live` JSON、桌面快捷方式目标/工作目录/图标正确、两个 hint 内容指向项目根。正式 release 的 UAC 同意框、真实桌面托盘点击与 Explorer 双击体验仍需人工确认；详见 [docs/12](../docs/12-companion-ui.md)。

## 已知限制与迁移说明

- 与 Node 版一致：通知只有在 Windows 允许 `UserNotificationListener` 访问时才会出现并通告能力；事件日志不读取 Security；启动时不回放旧通知/旧日志。
- 本机 SAPI 中文识别准确度受 Windows 语言包限制；本机中文短句可能误识，这是系统引擎限制。云端 STT 需显式选择、配置相应厂商。
- Ctrl+Alt+Space 可能被其他程序占用；此时启动器/语音会在 HUD/控制台中报告热键不可用，仍可通过 HUD AI 按钮触发（legacy Node 回退的语音托盘 `Talk to AI` 仍可用）。
- 若进程处于 Low Integrity（见安装说明），Windows 会拒绝托盘注册。已安装到 `%LOCALAPPDATA%\CLT-ORBITAL\bin` 的副本不受工作区标签影响；托盘登记失败时仍会降级报告原因，语音热键窗口和 HUD AI 入口可继续使用。v2.5.0 的单进程取舍（服务线程 panic 可由 UI 显示 OFFLINE 并重启，但进程级原生崩溃会同时影响界面与采集）见 [docs/12](../docs/12-companion-ui.md)。
- release 为 GUI 子系统：双击不闪控制台，但 Windows shell 对 GUI 程序的等待/命令替换语义与 console 程序不同（见上文“CLI 与终端”）；自动化请使用 Node/PowerShell 管道或 `Start-Process -Wait`。从没有父控制台的入口运行非法 CLI 参数时没有终端可打印，clap 错误可能不可见。
- 项目移动后 `project-root.txt` 会过期；需要重新运行 `npm run rust:install` 或设置 `CLT_PROJECT_ROOT`。hint 与快捷方式仅由 Windows 安装器步骤创建；非 Windows 构建只编译/测试核心。
- AMD Ryzen Master 温度仅在管理员、已安装 AMD CLI 且 Authenticode 签名和 AMD 签发者均验证通过时读取；本机无 AMD CLI 时 `cpuTemp` 保持 `null`。GPU 温度仍与 Node 版一样为 `null`。
- UAC 提示、最终用户桌面上的托盘菜单点击、Explorer 双击桌面快捷方式与真实人类语音回合无法在无声自动化环境中完整替代；请按 [docs/09](../docs/09-rust-backend-migration.md) 中的手工检查清单验证。
- 回退：退出 Rust 托盘后，可手动运行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -Sta -File companion\start-elevated.ps1 -Tray` 或 `npm run companion` 使用 Node/PowerShell legacy 后台；数据与 token 共用。
