# CLT // ORBITAL — 原生 Rust 后台

`clt-backend` 是 v2.0.0 起的**默认本地后台**，当前版本 **v3.0.0**。它用单一可执行文件替换原来的 Node companion、Node AI Bridge、PowerShell 启动器与语音 helper；Wallpaper Engine 前端、Preset Studio、AI 控制台网页、`clt-hud`/`clt-ai` 协议与本地配置格式保持兼容。v2.1.0 增加了逐逻辑处理器 `cpuCoreLoads` 与 Top 40 进程；v2.2.0 增加了出口/代理/DNS 审计、线路质量与可选 NextTrace 路径追踪；v2.3.0 为 Web 前端增加 SHIPBOARD 主题；v2.4.0 增加原创图标与原生 Companion Center；**v2.5.0 改为真正的单进程**（托盘/Companion Center 与本地服务同一 `clt-backend.exe`、同一 PID 重启）；**v2.6.0 改为独立 GUI 可执行文件入口**（双击无参数即完整 Companion，03 仅兼容）。**v3.0.0 新增原生动作层、自动化规则、AI/语音本地命令路由、可选原生 Mini HUD，以及开始菜单/卸载脚本、登录自启动选项和显式版本检查。** 动作/规则见 [docs/13](../docs/13-native-actions.md)，迷你 HUD 与桌面应用化见 [docs/14](../docs/14-native-hud-and-desktop.md)，原界面与限制见 [docs/12](../docs/12-companion-ui.md)。

运行时不需要 Node.js、PowerShell、WinForms、Python 或外部语音子进程，也不再启动第二个 `clt-backend.exe`。Node/PowerShell 源仍保留在仓库中，可手动启动作为回退或对照。

## 安装与启动

```powershell
npm run rust:build      # cargo build --release --bin clt-backend（GUI 子系统）
npm run rust:install    # 复制 release、写 project-root hint、安装桌面/开始菜单快捷方式与卸载入口
npm run rust:uninstall  # 卸载（保留 %APPDATA%\CLT-ORBITAL 配置；npm run rust:uninstall -- -Purge 删除配置）
npm run rust:run -- --once
```

- **正式入口**：直接双击 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`、桌面/开始菜单的 **`CLT ORBITAL`** 快捷方式。release 是 Windows GUI 子系统（PE subsystem 2），双击不会闪控制台；不带参数即完整 Companion：请求一次 UAC、单实例检查、显示 Companion Center、注册唯一一枚品牌托盘图标并启动同进程本地服务（等价于 `--tray`）。关闭窗口只隐藏，单击/双击托盘图标或右键 `Open Companion Center` 可再次打开。v2.5.0 起 UI 主线程与本地服务在同一个进程中；`重启服务` 在同一 PID 内重建服务线程，不再有 `--parent-pid` 后台子进程。
- **`03` 只保留兼容**：`03-启动完整功能伴侣.cmd` / `03-启动完整功能伴侣-托盘.vbs` 仍通过 `wscript` 无窗口调用同一个已安装 exe 的 `--tray`；功能不变，但不再是推荐入口。
- **安装器的快捷方式与卸载**：`scripts/install-rust.mjs` 复制 release 与 `scripts/uninstall-rust.ps1` 到 `%LOCALAPPDATA%\CLT-ORBITAL\`，写入两层 `project-root.txt` 提示，并通过纯 ASCII 的 `scripts/create-shortcuts.ps1` 创建桌面/开始菜单 `CLT ORBITAL.lnk` 与开始菜单 `Uninstall CLT ORBITAL.lnk`（后者调用复制到用户目录的 `uninstall.ps1`）。`CLT_SKIP_SHORTCUT=1` 跳过快捷方式，`CLT_SHORTCUT_DIR` / `CLT_START_MENU_DIR` 覆盖目录（测试用）。默认卸载只移除 `%LOCALAPPDATA%\CLT-ORBITAL` 安装/日志/界面偏好与快捷方式，保留 `%APPDATA%\CLT-ORBITAL` 的 AI 配置、动作配置与审计；`-Purge` 才删除后者，并尝试删除可选登录任务。`uninstall.ps1` 在 `clt-backend.exe` 仍运行时拒绝删除。
- **升级正在运行的旧版**：复制目标 exe 失败时，安装器将旧文件重命名为 `clt-backend.old-<时间戳>.exe`，再把新版本写到稳定路径（失败时尝试恢复原文件）。旧进程继续运行；退出旧托盘后重新双击新快捷方式即加载新版。旧备份在后续安装中尽力清理。
- **登录自启动（可选）**：托盘 `Auto-start at logon` 经确认后创建/删除计划任务 `CLT ORBITAL Companion`（当前用户、`ONLOGON`、`HIGHEST`，目标为已安装 exe 的 `--tray`）；仅 release 开放，默认关闭。卸载脚本会尝试删除该任务。
- **项目根解析顺序**（`launcher.rs`，每个候选都必须同时含 `ai/admin.html` 与 `ai/admin.js`）：`CLT_PROJECT_ROOT` 环境变量 → 当前工作目录 → exe 所在目录 → exe 同目录 `project-root.txt` → exe 父目录向上最多 5 层 → `%LOCALAPPDATA%\CLT-ORBITAL\project-root.txt`。全部失败时报错并提示从项目目录启动或重新安装。
- **CLI 与终端**：`--version`、`--help`、`--once`、`--check-update`、`--allow-actions` 与手动服务模式仍按原 CLI 工作。release GUI 构建在非托盘调用时附着父控制台，但已有有效管道/重定向句柄（Node、测试框架、`|`）保持不变。PowerShell 的命令替换 `$(& exe --version)` 不会等待 GUI 程序，请用 `& exe --version | Out-String`、`Start-Process -Wait -RedirectStandardOutput`、`npm run rust:run -- --version` 或 Node/Python 的管道 API。无参数的已安装 exe 是完整 GUI 入口，不是只读 CLI。
- **构建图标资源**需要 Windows SDK 的 `rc.exe`：`build.rs` 用 `winresource` 把 [`assets/clt-orbital.ico`](clt-backend/assets/clt-orbital.ico)（16–256 px 九种尺寸）嵌入为 EXE 图标资源（ID 1）并写入版本信息；`launcher.rs` 同时用它作为托盘/窗口图标。
- **为什么安装到用户目录**：若项目/构建产物位于带 Low Integrity 标签的目录，Windows 会把由该文件启动的进程降到 Low Integrity，`Shell_NotifyIcon`、UIPI 相关功能会失败。复制到未标记用户目录后是可正常工作的 Medium/High Integrity 进程。`rust:install` 会检查异常标签；不要直接用工作区里的 debug 构建当正式桌面入口。
- 升级自旧版时，先退出正在运行的旧 `CLT Companion` 托盘，再双击新版 exe/快捷方式（或兼容的 03）。旧 Node 托盘与 Rust 启动器共用 `Local\CLT-ORBITAL-CompanionTray` 单实例互斥量；旧托盘存在时新启动实例会直接退出，不会自动杀掉或热替换旧进程。v3.0.0 安装器不会结束旧进程（见上）。
- 首次运行会继续读取现有 `.clt-process-token`；不会改写已有 AI Key、模型缓存或语音设置。v3.0.0 首次以完整功能启动会在 `%APPDATA%\CLT-ORBITAL\` 创建默认 `actions.json` 示例（规则全部停用）；界面偏好 `%LOCALAPPDATA%\CLT-ORBITAL\ui.json` 首次启动只读取默认值（`miniHud=false`），直到用户切换 Mini HUD/托盘开关时才写入。

## 命令与模式

```powershell
# 无参数 / 双击：完整 Companion（托盘 + Companion Center + 同进程服务 + 原生动作）
%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe

# 显式 --tray（03/VBS/UAC 交接使用；与控制台/服务参数互斥）
clt-backend.exe --tray

# 遥测快照、帮助、版本与显式 GitHub Release 检查（终端/管道/重定向可读）
cargo run --manifest-path rust/Cargo.toml -- --once
cargo run --manifest-path rust/Cargo.toml -- --version
clt-backend.exe --help | Out-String
clt-backend.exe --check-update

# 手动原生后台 + 本地动作（演练模式；正式托盘模式会自动启用动作）
cargo run --manifest-path rust/Cargo.toml -- --port 17990 --ai-port 17991 --token dev-only --interval 2000 `
  --ai-bridge --allow-actions --dry-run-controls --actions-config .\my-actions.json

# 手动/legacy 方式启动后台（token 通过文件读取，不在命令行中）；
# v2.5.0+ 的 --tray 在同进程内复用同等配置，不会传 --parent-pid
clt-backend.exe --port 17890 --ai-port 17891 --token-file .clt-process-token --ensure-token `
  --notifications --local-events --allow-process-control --ai-bridge --assistant --parent-pid <launcher-pid>

# 可选：显式指定用户自行安装的 NextTrace（不随项目分发）
clt-backend.exe --port 17890 --token <shared-token> --nexttrace-bin "C:\Tools\nexttrace.exe"
```

`--tray` 是完整 GUI 入口的显式形式，不能和服务参数/显式 token/`--check-update`/`--allow-actions` 同用；它内部启动服务线程，不再创建子进程。无参数启动等价于 `--tray`。完整功能托盘模式自动启用动作引擎（同 `--allow-actions`），`--tray` 的 `service_cli` 会设置 `allow_actions=true` 与 `dry_run_controls=false`。端口也可由 `CLT_COMPANION_PORT`/`CLT_AI_PORT` 提供；其余 CLI/env 与旧 companion 对齐，见 `src/cli.rs --help`。正常日志写入 `%LOCALAPPDATA%\CLT-ORBITAL\logs\`（`CLT_LOG_DIR` 可在测试中覆盖），宿主每次启动轮转，每个流保留最近 5 份；同一次运行内的服务重启追加到当前日志。`--check-update` 只在显式调用时访问 GitHub Releases API；不会在正常启动时联网检查更新。

## 原生动作（v3.0.0）

- 动作目录、字段校验、原生确认、审计与自动化规则详见 [docs/13](../docs/13-native-actions.md)。快速摘要：
  - 动作 `setVolume` / `setMute` / `toggleMute` / `mediaKey` / `setPowerPlan` / `openUrl` / `openSettings` / `lockWorkstation` / `openApp` / `runScript`；未知字段与非法值拒绝。
  - 配置 `%APPDATA%\CLT-ORBITAL\actions.json`（`CLT_ACTIONS_CONFIG` 或 `--actions-config` 覆盖）；`apps`/`scripts` 白名单必须人工编辑，API/AI 不可新增；脚本仅 `.ps1`/`.exe`，以伴侣管理员权限运行。
  - 交互执行（动作中心、`/api/actions/run`、聊天/语音命令）都必须通过原生 Windows 确认框（默认“否”）；dry-run 下不调用真实系统 API。`actions-audit.log` 保存全部接受/取消/成功/失败记录；`openUrl` 审计摘要移除查询串。
  - 规则条件支持 12 项遥测指标与 `processRunning`，带 `forMs` 持续时间、`cooldownMs` 冷却；需要 `automationEnabled` 与规则 `enabled` 同时为 true（默认示例全部 false，只能手动编辑配置）。
  - `POST /api/chat` 的严格本地命令在模型调用前拦截；模型本身没有执行工具。支持的命令示例见 docs/13；未匹配文本仍交给所选模型。

## 原生 Mini HUD（v3.0.0）

- 可选 `CltMiniHud` 窗口（同一进程的 Win32 主线程；默认 380×92 px@100% DPI），显示 `CPU` / `MEM` / `GPU` / `NET ↓` 与 `LIVE`/`WAIT`/`OFFLINE`、时间；不读取屏幕、不显示窗口标题/通知正文/token。
- 默认鼠标穿透（`WS_EX_LAYERED | WS_EX_TRANSPARENT`）、置顶（`WS_EX_TOPMOST`）、`WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE`；关闭穿透后可按住拖动并保存位置；前台窗口覆盖所在显示器时自动隐藏（排除桌面/任务栏 Shell 类）。
- 偏好 `%LOCALAPPDATA%\CLT-ORBITAL\ui.json`（`CLT_UI_CONFIG` 覆盖）；默认 `miniHud=false`。Companion Center 第七个按钮“迷你 HUD”或托盘菜单切换显示；托盘菜单还提供穿透/置顶/全屏隐藏开关。GUI 测试验证了窗口类、380×92、扩展样式、显示/隐藏偏好持久化与退出销毁；高 DPI/多显示器混合缩放、真实鼠标点击与真实登录任务仍需人工确认。

## 模块

| 模块 | 职责 |
|---|---|
| `main.rs` | v2.6.0 启动分流：release GUI 子系统、无参数注入 `--tray`、CLI `AttachConsole` 兼容、`--once`、`--check-update`（显式 GitHub Release 检查）与服务模式入口 |
| `actions.rs` | v3.0.0：固定动作目录、`ActionRequest`/配置校验、原生 `MessageBoxW` 确认（默认否）、dry-run、审计 JSONL、规则评估与规则线程、严格本地命令解析 |
| `autostart.rs` | v3.0.0：Windows 计划任务 `CLT ORBITAL Companion` 的查询/创建/删除（`ONLOGON` + `HIGHEST` + `--tray`），`CREATE_NO_WINDOW` |
| `update.rs` | v3.0.0：`--check-update` 的 GitHub Releases API 检查、版本比较与 release 字段解析（仅显式 CLI 调用） |
| `ui_prefs.rs` | v3.0.0：`ui.json` 读写、损坏/部分字段的回退默认值（Mini HUD 显示/穿透/置顶/全屏隐藏/位置） |
| `server.rs` / `protocol.rs` / `origin.rs` / `token.rs` | 回环-only axum WebSocket，`clt-hud` v1 hello/snapshot/events/control-result/pong；token 常量时间校验；Origin 过滤能力；`actions` 能力（可信 Origin + token + enabled）与最新遥测显示 feed |
| `telemetry.rs` / `win_net.rs` / `win_perf.rs` / `amd_temp.rs` | 原生主机/CPU/内存/磁盘/GPU/进程/前台窗口/电池/网络接口/TCP-UDP/端口/延迟；每逻辑处理器 `cpuCoreLoads`（最多 64）与 Top 40 进程；PDH 显存与磁盘 IO；可选 AMD Ryzen Master 签名 CLI CPU 温度（管理员时后台刷新） |
| `net_audit.rs` / `nexttrace.rs` | v2.2.0：出口 IP 多源审计（固定 ipwho.is / ip.sb / ipip.net）、本机代理/全量适配器/路由源/DNS 出站、10 次线路质量采样；可选用户自装 NextTrace 的固定参数 JSON 路径追踪（不自动下载、不捆绑、默认禁用 GeoIP、仅 ICMP）；`--dry-run-controls` 只返回标记的测试夹具 |
| `process_control.rs` / `media.rs` / `net_probe.rs` | 受保护进程结束、媒体键队列（媒体键也供动作引擎复用）、五类按需网络诊断（均支持 dry-run） |
| `local_events.rs` / `eventlog.rs` / `toast.rs` | 真实遥测持续阈值告警、Win32 Event Log 新 System/Application Critical+Error 读取、WinRT `UserNotificationListener` 新 Toast 读取（启动时已有内容只作基线） |
| `ai_providers.rs` / `ai_bridge.rs` + `ai_bridge/*.rs` | 24 家厂商注册与四类流式协议、AI 配置/模型缓存、控制台静态资源与严格 CSP、`/api/*`（新增 `/api/actions*`）、`/ws`、NDJSON 流式对话、单流互斥、assistant 设置/上下文/STT 上传/试听/会话状态机；v3 在 `/api/chat` 模型调用前拦截本地动作命令 |
| `assistant.rs` / `voice.rs` + `voice/*.rs` | 助手纯函数；全局热键窗口线程（默认伴侣用 `start_embedded()` 不注册独立语音托盘）；WinMM WAV 采集；SAPI COM 本机识别/合成；Edge Read Aloud WebSocket（Sec-MS-GEC v2）与离线回退；取消/冷却/临时文件清理 |
| `voice_adapter.rs` | 把语音运行时的强类型事件映射到 AI Bridge 的 `VoiceRuntime` 接口 |
| `service.rs` | v2.5.0 单进程服务：`ServiceHandle` 专用线程与 Tokio runtime、端口就绪等待、取消令牌、同端口停止/重启、最新遥测 `snapshot_feed`；与 CLI 共用 `service::run`；v3 在托盘服务中创建共享动作引擎并启动规则监控线程 |
| `launcher.rs` | UAC 自提升、单实例、端口占用检查（仅停止经确认的旧 CLT 进程）、项目根 hint 解析、日志初始化、品牌图标、托盘菜单（含 v3 Mini HUD/自启动/动作/发布页项）、7 按钮 Companion Center、Mini HUD 窗口与绘制/全屏隐藏、同进程服务启停/重启；手动 CLI 服务模式仍支持 `--parent-pid` 看门狗 |
| `scripts/install-rust.mjs` / `create-shortcuts.ps1` / `uninstall-rust.ps1` | v3 安装器：运行中旧 exe 的改名安全升级、桌面+开始菜单+卸载快捷方式、卸载脚本复制、`CLT_SKIP_SHORTCUT` 等测试开关；卸载默认保留 `%APPDATA%` 配置并尝试移除登录任务 |

## 兼容性与数据

- `clt-hud` v1 与 `clt-ai` v1 的字段/语义由现有 `wallpaper/`、`ai/admin.html/js` 验证；v2.1.0 只在快照 `metrics` 增加向后兼容的 `cpuCoreLoads`，并把进程行数上限增至 40。WE 属性没有新增/重命名/删除，但 `slot_preset` 新增 `realtime64` 选项；Schema 的槽位 `sourceType` 新增 `core` / `cpuRank` 及 `coreIndex` / `processRank`。v3.0.0 不改变 WE 属性、项目文件、HUD 协议字段或 AI 厂商数据面；新增的是 Rust/AI 控制台端点、动作引擎、标记为 `provider=local` 的本地 NDJSON 结果与可选 Mini HUD/托盘功能。
- AI 数据：`%APPDATA%\CLT-ORBITAL\ai-config.json` 与 `ai-models.json`，可用 `CLT_AI_DATA_DIR` 覆盖。与 Node 版 schema 兼容；已有 DeepSeek/OpenAI 等设置直接沿用。状态文件原子写入，损坏文件保留 `.corrupt-<ms>.bak`。
- 动作数据：`%APPDATA%\CLT-ORBITAL\actions.json`（`CLT_ACTIONS_CONFIG` / `--actions-config` 覆盖）、同目录 `actions-audit.log`（JSONL，约 2 MB 轮转 `.1`）；`actions.json` 损坏时保留上次有效配置并显示错误。API/AI 不提供写配置/写白名单入口。
- 界面偏好：`%LOCALAPPDATA%\CLT-ORBITAL\ui.json`（`CLT_UI_CONFIG` 覆盖）；Mini HUD 默认关闭，损坏文件使用安全默认值。
- token：`.clt-process-token`（48 位十六进制，继续兼容 WE 的 `companion_token` 与 AI 控制台）。v2.5.0+ 托盘模式下 token 只在进程内传递，不进入命令行；手动/legacy CLI 服务可用 `--token-file` 读取；日志/API 不返回 Key 或 token。动作 HTTP API 仍要求该 token + Origin 校验；token 不是原生确认的替代品。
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

`rust:e2e` 调用 `tests/e2e/ai.mjs` 与 `tests/e2e/run.mjs`，通过 `CLT_RUST_E2E_BIN` 选择原生后台；测试只在动态端口、临时 AI 数据目录、临时动作配置与 mock 厂商上运行，不接触真实 Key、默认 17890/17891 或用户配置。v3.0.0 的 Rust 测试为 **153 通过 / 15 ignored**（新增 actions 7、Bridge 动作 API/聊天 2、ui_prefs 2、autostart 1、update 2），wire 1 与 native 3 通过；Node 单元/legacy 96、AI 37、主 E2E 21/21、AI E2E 2/2；浏览器 AI/WE E2E 在已安装 Rust release 上同样通过。最终日志与机器可读结果见 [docs/07-verification.md](../docs/07-verification.md)。

v3.0.0 的 GUI 验证使用 Medium Integrity debug 副本、**不传任何参数**、临时工作目录/`LOCALAPPDATA`/`APPDATA`/`CLT_UI_CONFIG`/`CLT_ACTIONS_CONFIG`，并在已有正式伴侣运行时用独立端口/互斥量隔离（保留旧 PID，不触碰其窗口）。**34 项检查通过**：Companion Center 7 个按钮（含动作中心/迷你 HUD）、Mini HUD 类/380×92/顶层+穿透+分层+工具窗样式、显示/隐藏偏好持久化、服务重启同 PID、端口冲突 OFFLINE/恢复、关闭只隐藏、托盘消息重开、退出后测试进程/端口/Mini HUD 清零；另真实触发一次 `setMute` 请求，检测到标题为“CLT // ORBITAL — 确认本地动作”的 Windows 原生确认框并点击“否”，确认动作被取消且审计记录 `cancelled=true, source=console, kind=setMute`。release 另行确认：PE subsystem 2 (GUI)、`--version` 为 `clt-backend 3.0.0`、`--help` 含 `--allow-actions`/`--check-update`、`--check-update` 能访问 GitHub Releases API（当前仓库尚无已发布 Release，输出“未找到”并退出 0）、安装版 6,828,032 bytes、`FileVersion/ProductVersion` 3.0.0、桌面/开始菜单/卸载快捷方式与卸载脚本、以及运行中旧版 2.6.0 的改名安全升级。正式 release 的 UAC 同意框、真实鼠标托盘菜单点击、真实登录任务与高 DPI/多显示器观感仍需人工确认；详见 [docs/14](../docs/14-native-hud-and-desktop.md)。

## 已知限制与迁移说明

- 与 Node 版一致：通知只有在 Windows 允许 `UserNotificationListener` 访问时才会出现并通告能力；事件日志不读取 Security；启动时不回放旧通知/旧日志。
- 本机 SAPI 中文识别准确度受 Windows 语言包限制；本机中文短句可能误识，这是系统引擎限制。云端 STT 需显式选择、配置相应厂商。
- Ctrl+Alt+Space 可能被其他程序占用；此时启动器/语音会在 HUD/控制台中报告热键不可用，仍可通过 HUD AI 按钮触发（legacy Node 回退的语音托盘 `Talk to AI` 仍可用）。
- 若进程处于 Low Integrity（见安装说明），Windows 会拒绝托盘注册。已安装到 `%LOCALAPPDATA%\CLT-ORBITAL\bin` 的副本不受工作区标签影响；托盘登记失败时仍会降级报告原因，语音热键窗口和 HUD AI 入口可继续使用。v2.5.0 的单进程取舍（服务线程 panic 可由 UI 显示 OFFLINE 并重启，但进程级原生崩溃会同时影响界面与采集）见 [docs/12](../docs/12-companion-ui.md)。
- release 为 GUI 子系统：双击不闪控制台，但 Windows shell 对 GUI 程序的等待/命令替换语义与 console 程序不同（见上文“CLI 与终端”）；自动化请使用 Node/PowerShell 管道或 `Start-Process -Wait`。从没有父控制台的入口运行非法 CLI 参数时，clap 错误可能不可见。
- 项目移动后 `project-root.txt` 会过期；需要重新运行 `npm run rust:install` 或设置 `CLT_PROJECT_ROOT`。hint 与快捷方式仅由 Windows 安装器步骤创建；非 Windows 构建只编译/测试核心。
- v3.0.0 动作引擎的限制：不提供任意 shell；白名单只能手动编辑 `actions.json`；脚本仅 `.ps1`/`.exe` 且继承管理员权限；交互执行必须弹原生确认（默认否），`--dry-run-controls` 不会产生真实副作用；规则在 `automationEnabled`+`enabled` 下手动预授权、不逐次确认；不直接切换专注助手/勿扰或通知开关，只打开固定设置页；媒体键不处理静音（用 setMute）；GPU 缺失时不触发指标规则。动作日志可能含本机应用/脚本路径，分享前请检查。
- v3.0.0 迷你 HUD/桌面化的限制：Mini HUD 默认关闭、只显示遥测摘要；全屏隐藏为前台窗口覆盖显示器的启发式（不读取屏幕、不挂钩输入）；高 DPI/多显示器混合缩放和真实鼠标托盘菜单点击未自动化。`Auto-start at logon` 会创建最高权限计划任务（默认关闭、仅 release；真实登录行为需人工验收）。`--check-update` 只检查 GitHub Releases API，不自动下载/执行更新；当前仓库尚无已发布 Release。安装器在旧版运行时改用改名替换，旧 PID 仍会继续运行直到用户退出；`03`/VBS 仍保留兼容。WE 壁纸包不包含 exe，以上能力只在伴侣端提供。
- AMD Ryzen Master 温度仅在管理员、已安装 AMD CLI 且 Authenticode 签名和 AMD 签发者均验证通过时读取；本机无 AMD CLI 时 `cpuTemp` 保持 `null`。GPU 温度仍与 Node 版一样为 `null`。
- UAC 提示、最终用户桌面上的托盘菜单点击、Explorer 双击桌面快捷方式与真实人类语音回合无法在无声自动化环境中完整替代；请按 [docs/09](../docs/09-rust-backend-migration.md) 中的手工检查清单验证。
- 回退：退出 Rust 托盘后，可手动运行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -Sta -File companion\start-elevated.ps1 -Tray` 或 `npm run companion` 使用 Node/PowerShell legacy 后台；数据与 token 共用。
