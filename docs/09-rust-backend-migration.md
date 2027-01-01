# 09 · Rust 原生后台迁移（v2.0.0 默认入口；v2.3.0 主题；v2.4.0 界面；v2.5.0 单进程；v2.6.0 独立 GUI；v3.0.0 原生动作与桌面化）

日期：2027-01-01  
适用版本：**v3.0.0**（唯一版本来源：[package.json](../package.json)）；v2.0.0 的迁移基线保留在下文
关联文档：[验证报告](07-verification.md) · [Rust 开发与运行说明](../rust/README.md) · [AI Bridge](08-ai-bridge.md) · [伴侣协议](04-companion-daemon.md) · [安装与验收](03-wallpaper-engine-integration.md) · [原生伴侣界面](12-companion-ui.md)

## 1. 结果摘要

v2.0.0 将默认完整后台从 **Node companion + Node AI Bridge + PowerShell 启动器/helper** 替换为**单个原生 Rust 可执行文件** `clt-backend.exe`。Wallpaper Engine 壁纸前端、Preset Studio、AI 控制台网页、`project.json`/WE 属性、`HudConfig` Schema、`clt-hud` v1 与 `clt-ai` v1 协议、`.clt-process-token`、AI 配置/缓存格式都保持不变。

当前（v3.0.0）默认入口的变化：

```text
桌面 CLT ORBITAL 快捷方式 / 直接双击 clt-backend.exe（无参数，Windows GUI 子系统）
  └─ %LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe   ← 唯一进程
       ├─ 项目根定位：CLT_PROJECT_ROOT / cwd / exe / project-root.txt / exe 祖先 / 用户级 hint
       ├─ UAC 自提升（需要时：ShellExecuteW "runas" 同一个 exe，--tray，工作目录=项目根）
       ├─ 单实例互斥量 / 端口检查 / 日志轮转 / 品牌图标
       ├─ 主线程：托盘菜单 + 原生 Companion Center（7 按钮，自动打开/关闭仅隐藏）+ 可选 CltMiniHud
       └─ 服务线程（独立 Tokio runtime）：本地 WS / AI Bridge / 遥测 / 通知 / 事件 / 语音 / 动作引擎 + 规则监控

兼容入口：03-启动完整功能伴侣.cmd → wscript → 03-...-托盘.vbs → 同一 exe --tray
CLI/诊断：clt-backend.exe --version|--help|--once|服务参数 → 按需附着父终端/保持重定向管道
```

运行时不再启动 `node.exe`、`powershell.exe`、WinForms、Python 或外部语音 helper，也不再启动第二个 `clt-backend.exe` 子进程；v2.5.0 的托盘后台服务不使用 `--parent-pid` 看门狗（手动 CLI 服务模式仍支持该参数）。`companion/`、`ai/*.mjs`、`ai/assistant-voice.ps1` 与 `companion/start-elevated.ps1` 留在仓库中，作为手动回退/对照；默认入口与 03 都不使用它们。

## 2. 安装与首次切换

本机已完成构建与安装；重新构建或在新机器上部署时：

```powershell
npm install
npm run rust:build
npm run rust:install
```

- `rust:build` 生成 `rust/target/release/clt-backend.exe`。
- `rust:install` 将它复制到 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`，写入 `project-root.txt` 两层提示，创建桌面/开始菜单 `CLT ORBITAL` 快捷方式与开始菜单 `Uninstall CLT ORBITAL`，复制 `uninstall.ps1`，并用管道检查能报告当前版本（v3.0.0 为 `clt-backend 3.0.0`）。
- 安装位置有意放在用户目录，不放在项目工作区：如果工作区/下载目录带有 **Low Mandatory Level** 完整性标签，由该目录启动的可执行文件可能以 Low Integrity 运行，Windows 会以 `ERROR_ACCESS_DENIED (5)` 拒绝 `Shell_NotifyIcon`，并影响部分桌面交互。复制到未标记的用户目录后进程可为 Medium/High Integrity，托盘与 UIPI 行为正常。`rust:install` 会在目标仍带 Low 标签时报警。
- **从旧版升级**：先从旧 `CLT Companion` 托盘菜单退出 Node/PowerShell 后台，再双击新版已安装 exe 或桌面快捷方式（兼容的 03 亦可）。各启动器共用 `Local\CLT-ORBITAL-CompanionTray` 单实例互斥量；旧托盘存在时新启动实例直接退出，不热替换、不自动终止旧进程。若旧 companion 未使用托盘启动器而占用 17890/17891，Rust 启动器会在 UAC 后识别经确认的旧 CLT 进程并询问是否停止，非 CLT 进程不会被结束。
- **v3.0.0 原生动作、自动化与桌面应用化**：新增 `actions.rs`（白名单动作 10 类、原生 `MessageBoxW` 确认、dry-run、JSONL 审计、`actions.json` 规则评估与规则线程、严格本地命令匹配）、`autostart.rs`（`schtasks` 登录任务 `ONLOGON`+`HIGHEST`）、`update.rs`（显式 `--check-update` 的 GitHub Releases 检查）、`ui_prefs.rs`（Mini HUD/界面偏好 `ui.json`）。`service.rs` 在托盘模式下创建共享 `ActionEngine` 并启动规则监控线程；`ai_bridge.rs` 新增 `GET /api/actions`、`POST /api/actions/run`、`POST /api/actions/reload`，`/api/chat` 在厂商调用前拦截严格本地命令并返回 `provider=local` 的 NDJSON 结果。`launcher.rs` 增加 `CltMiniHud`（置顶/穿透/全屏隐藏/可拖动）、7 按钮 Companion Center 与托盘菜单扩展。安装器增加开始菜单/卸载脚本、运行中旧 exe 的改名安全升级；卸载脚本默认保留 `%APPDATA%\CLT-ORBITAL` 配置，`-Purge` 才删除。设计与限制见 [13](13-native-actions.md)、[14](14-native-hud-and-desktop.md)。测试新增 actions 7、Bridge 动作 API/聊天 2、ui_prefs 2、autostart 1、update 2，共新增 14 项；v3.0.0 Rust 单元为 153。
- **v2.6.0 独立 GUI 可执行入口**：`main.rs` 在 crate 级使用 `#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]`，因此只有 release 变成 GUI 子系统（PE subsystem 2），debug 仍为 console 供测试。`is_tray_invocation` 仅在无参数或恰好 `--tray` 时跳过控制台附着，二者都由 `cli_from_args` 归一为 `--tray` 完整伴侣；其余 CLI 调用通过 `attach_console_for_cli()` 附着父控制台（管道/重定向句柄保持不变）。`launcher.rs` 新增 `find_project_root()` 的候选链与 `project-root.txt` 读取/校验；安装器写入 exe 同目录与 `%LOCALAPPDATA%\CLT-ORBITAL\` 的 hint，并创建 `CLT ORBITAL.lnk`（目标 = 已安装 exe、工作目录 = 项目根）。`03`/VBS 保留为兼容入口。测试新增 3 项启动分流与 1 项 hint/项目根校验。
- **v2.5.0 真正的单进程与单托盘图标**：`service.rs` 把原先 `main.rs` 的服务主体抽成可复用 `service::run`，在 `--tray` 进程内以专用线程和 Tokio runtime 启动；`launcher.rs` 的 `Child`/`Command::new` 子进程管理替换为 `ServiceHandle`（就绪等待、取消令牌、同进程停止/重启/退出）。`CompanionState` 增加取消令牌，Companion WS 在停止时发送 `1001 companion restarting`；遥测、Toast 与事件日志线程都在取消后退出并回收，因此同一端口可在同一 PID 下重新绑定。服务日志改为在 `--tray` 宿主内直接写入轮转后的 `companion.log`，panic 写入 `companion.err.log`。
- **v2.5.0 语音托盘合并**：AI 语音改用 `start_embedded()` 启动热键窗口线程，默认伴侣不再注册独立的 AI 语音托盘图标或 `Talk to AI`/`Quit CLT assistant voice` 菜单；`Ctrl+Alt+Space` 与 HUD 的 AI OFF/ON 按钮仍通过同一语音 runtime 触发，AI 控制台的语音设置与试听不变。legacy Node 回退仍保留独立语音 helper 托盘。原生窗口、UAC 与限制见 [12](12-companion-ui.md)。
- **v2.4.0 原生伴侣界面与图标（历史）**：`build.rs` 通过 `winresource` 嵌入原创图标（`assets/clt-orbital.ico`，ID 1）和版本资源；`launcher.rs` 重写图标加载、隐藏 `--tray` 独占控制台、实现原生 Companion Center（Win32/GDI 自绘，按钮为真实 `BUTTON` 控件），并在 release 启动时自动显示窗口；托盘单击/双击与新增 `Open Companion Center` 菜单都进入控制中心。v2.4.0 仍采用“宿主 + 服务子进程”设计，已在 v2.5.0 改为单进程；其窗口文案中的“两个进程”与 PID 更换行为不再适用于当前版本。不会改变 telemetry、AI Bridge、协议、能力或 control action；release 仍需 UAC，未签名。需要 Windows SDK `rc.exe` 重新构建，并运行 `npm run rust:install`。设计与限制详见 [12](12-companion-ui.md)。
- **v2.3.0 SHIPBOARD 主题（历史）**：Rust 可执行文件的主体未改，仅版本升至 2.3.0；主题是 Web 前端层（HUD 的 `appearance.skin`/新 `theme` 选项、Preset Studio、AI 控制台静态资源），需要重新构建/安装 release 以匹配版本、重新生成 `project.json` 并把新静态资源同步到 WE。AI 控制台主题由 `ai/admin.{html,css,js}` 提供，仍由 Rust/Node 的静态服务器同源读取；不会改变任何 control action、能力通告或数据面。详见 [11](11-shipboard-theme.md)。
- **v2.2.0 网络观测站**：新增 `net_audit.rs`、`nexttrace.rs`、`win_net` 的 WinINET/环境变量代理读取、全量 `GetAdaptersAddresses` 适配器枚举与路由源；`server.rs` 新增 `net-audit`/`net-quality`/`nexttrace-status`/`nexttrace-trace` control action 与 `net-audit`/`nexttrace` 能力。NextTrace 只调用用户自行安装的可执行文件（`--nexttrace-bin`/PATH 检测），不下载/不捆绑，不自动安装 WinDivert；默认关闭 GeoIP。详见 [10 · 网络观测站](10-network-observatory.md)。
- **v2.1.0 遥测新增**：`telemetry.rs` 的 `Metrics` 新增 `cpu_core_loads: Vec<f64>`（`#[serde(default)]`，按逻辑处理器顺序、最多 64 项；`sysinfo` 每核 `usage()`，`snapshot()` 填入 `metrics.cpuCoreLoads`），Top 进程截断从 28 行增加到 40 行（`processes.truncate(40)`，协议与 HUD 上限一致）。前端 `core`/`cpuRank` 槽位与 `realtime64` 预置使用这些字段；离线严格模式显示 `--`。Rust 测试数量仍为 122 单元 + 4 集成（wire 1、native 3），其中 `assistant.rs` 的旧快照 fixture 依赖 `#[serde(default)]` 兼容缺失字段。
- token、AI 配置与模型缓存无需迁移：启动器继续读取项目根目录 `.clt-process-token`，后台读取 `%APPDATA%\CLT-ORBITAL\ai-config.json` / `ai-models.json`（存在时保留原有厂商、Key、Base URL、当前模型与语音设置）。

## 3. 功能映射

| 能力 | v2.0.0 原生实现 | 对外兼容性 |
|---|---|---|
| 遥测 | `telemetry.rs`、`win_net.rs`、`win_perf.rs`：sysinfo + Win32 IP Helper / PDH / 注册表 | 每 2 s 快照、字段名与单位对齐；CPU/GPU/内存/磁盘/进程/宿主/网络指标、TCP/UDP、端口排行、延迟、丢包、链路、电池、活动窗口 |
| Windows 通知 | `toast.rs`：WinRT `UserNotificationListener`，启动时已有 Toast 只建基线，最多 512 条去重、32 条批量 | 新 Toast 进入 `notification` 桶；访问被拒/未授权时不通告能力；日志不含通知正文 |
| Windows 事件日志 | `eventlog.rs`：`EvtQuery`/`EvtNext`/`EvtRender`/`EvtFormatMessage` + 发布者元数据缓存 | 仅 System/Application 的 Level 1/2，新 RecordId 增量；不会查询 Security；重启后从基线开始 |
| 健康告警 | `local_events.rs`：四个规则（CPU 负载/温度、内存、磁盘），锁存/释放/冷却/60 s 间隙重置 | 中英文标题/正文、现有 `security` 桶与 `CLT Monitor` 应用名，事件形状对齐 |
| 媒体/音量 | `media.rs`：Win32 `keybd_event` 有界工作队列，支持 dry-run | 六个动作与空/忙/禁用语义保持一致，不读取媒体内容 |
| 进程结束 | `process_control.rs`：PID/名称复核、保护名单、dry-run、`OpenProcess`/`QueryFullProcessImageNameW`/`TerminateProcess` | 仍要求 token + 可信 Origin + 显式 `--allow-process-control`；`protected`/不匹配/权限失败等结果码对齐 |
| 网络诊断 | `net_probe.rs`：原生 ICMP（必要时 `ping.exe` 回退）、DNS、TCP、HTTP(S)；只用服务端配置目标 | 五类 probe、dry-run 固定夹具、单并发互斥、目标/结果字段与旧协议一致 |
| AI Bridge 控制台 | `ai_bridge.rs` + `ai_providers.rs`：axum HTTP/WS，静态资源白名单，CSP；24 家厂商目录 | `/api/status`、`/api/providers`、`/api/refresh`、`/api/active`、`/api/stop`、`/api/presence`、`/api/assistant*`、`/api/chat`；`clt-ai` hello/state/pong；配置/缓存结构不变 |
| 流式对话 | `ai_bridge/chat.rs` + provider parsers：OpenAI-compatible / Anthropic / Gemini / Ollama SSE/NDJSON | 单流互斥、NDJSON `start/delta/done/error`、停止、上游错误脱敏、长度截断、HUD 阶段广播与 idle 定时器 |
| 桌面助手编排 | `ai_bridge/assistant.rs`：设置校验/持久化、STT 目标解析、WAV 上传、上下文白名单、历史、阶段机、试听、重置 | 与 Node Bridge 的 `/api/assistant*` 字段及状态语义保持，DeepSeek `/v1/tools/asr` 与 OpenAI `/audio/transcriptions` 两条路径均保留 |
| 桌面语音 | `voice.rs` + `voice/{audio,sapi,edge,tray}.rs`：热键窗口线程（伴侣默认 `start_embedded()` 不注册第二枚托盘图标）、WinMM 录音、SAPI COM、Edge WebSocket（`Sec-MS-GEC` v2）、rodio 播放 | 热键 Ctrl+Alt+Space、HUD AI 按钮、识别/录音/朗读/取消/冷却/回退/临时文件清理与 Node 行为对齐；legacy Node 才使用独立语音托盘；不依赖 PowerShell helper |
| 原生动作/自动化 | `actions.rs`：`ActionRequest`/`actions.json` 校验、白名单、原生确认、dry-run、审计、规则线程、严格命令解析；`ai_bridge/chat.rs` 在厂商前拦截本地命令 | 交互动作必须经过原生确认（默认否）；API/AI 不可修改白名单/规则；脚本仅 `.ps1`/`.exe`；无任意 shell；结果/错误/取消均审计；不改变旧 WS 数据面 |
| 原生 Mini HUD | `launcher.rs` 的 `CltMiniHud` + `ui_prefs.rs` + `ServiceHandle::snapshot()`/`CompanionState.snapshot_feed`：同一进程主线程的 380×92 GDI 摘要窗 | 可选、默认关闭；只显示 CPU/MEM/GPU/下行网速与状态/时间；置顶/穿透/全屏隐藏/位置存于 `ui.json`；不读取屏幕或输入 |
| 启动入口 | `main.rs`：release GUI 子系统、无参数注入 `--tray`、CLI `AttachConsole` 兼容；安装器 `scripts/install-rust.mjs` 写项目根 hint 并创建桌面 `CLT ORBITAL` 快捷方式 | 双击 exe/快捷方式无需 cmd/VBS；`--version`/`--help`/`--once` 可通过管道/重定向输出；03/VBS 仍兼容 |
| 启动器 | `launcher.rs`：UAC、互斥量、端口占用检测、项目根定位、日志轮转、品牌图标、托盘菜单（含 Mini HUD/自启动/发布页）、7 按钮 Companion Center、`CltMiniHud`、`ServiceHandle` 同进程服务启停/重启与日志写入 | 快捷方式/exe 直接启动、共享 token 文件、日志目录、托盘菜单项与旧版对应用户流程一致；v2.5.0 单进程/单托盘/同 PID 重启；v3.0.0 增加可选原生动作与 Mini HUD；手动 CLI 服务模式仍支持 `--parent-pid` |

## 4. 安全与隐私边界

- 所有监听都只绑定 `127.0.0.1`；AI API 与 WS 强制共享 token，token 比较为常量时间。token 不出现在日志或响应中；v2.5.0 托盘单进程模式下 token 也不进入命令行（手动 CLI 服务可用 `--token-file` 读取）。
- v3.0.0 动作 API 仍是回环 + token + Origin 校验；交互动作还必须通过原生 Windows 确认（默认“否”），token 不能替代确认。应用/脚本白名单只能由用户手动编辑 `%APPDATA%\CLT-ORBITAL\actions.json`，API/AI 无写入口；脚本以伴侣管理员权限运行并逐次确认；规则只有在手动打开 `automationEnabled`+规则 `enabled` 后由用户预授权运行。`actions-audit.log`/`ui.json` 为本地用户数据，`openUrl` 审计摘要移除查询串/fragment。`--check-update` 是唯一显式访问 GitHub Releases API 的路径，不自动下载/执行更新；正常启动不联网检查更新。
- HTTP/WS Origin 过滤沿用旧规则；不可信 Origin 不能收到 `process-controls`/`net-probes` 能力，结束进程请求返回 `forbidden-origin`。
- API Key 只在后台内解析/使用；响应只返回掩码；错误文本经过密钥及 Bearer 形态脱敏；`ai-config.json` 为明文用户配置，依赖用户目录 ACL，不写入壁纸/预设/Studio/日志。
- 通知、事件日志和麦克风都只在显式启动参数/用户触发下工作；启动前已有的 Toast、启动前已有的事件记录、启动前已有的录音文件都不会被读取/上传/发送。
- 云端 STT 只有用户选择 `sttEngine=cloud` 时才会把单次触发录音发给对应厂商；默认本机 SAPI 不上传。Edge 朗读只发送准备朗读的回答文本；本机 SAPI 完全离线。
- 进程控制有独立互斥锁、dry-run、保护名单、token + Origin 双重门槛；启动器只对经核验的旧 CLT 进程弹确认；不会自动结束其他 Node/WE 应用。
- 安装脚本和启动器不修改系统安全策略；托盘标签异常会被检测，不会绕过用户权限。

## 5. 与旧版已知的细微差异

- Rust 字符串截断按 Unicode 标量计数，Node 的 `.length`/`.slice` 按 UTF-16 码元计数；对纯 ASCII/常见中文（BMP）完全一致，四字节字符/emoji 仅在边界长度上不同。
- 事件日志从启动时最高 RecordId 建立基线；当日志被清空且 RecordId 回退到旧水位以下时，行为与旧 PowerShell helper 相同（重启/重新基线前不补发）。
- `--assistant` 现在是同一进程内的语音线程，不再能通过外部 `ai/assistant-voice.ps1` 进程单独检查语音 helper。v2.5.0 起默认 Rust 伴侣使用 `start_embedded()`，只保留伴侣的一枚托盘图标（`CLT Companion`）；独立 AI 语音托盘图标及其 `Talk to AI`/`Quit CLT assistant voice` 菜单只在 legacy Node 回退或独立语音诊断模式出现。
- 旧 `ai/assistant-voice.ps1` 的 `selftest` 仍可手动运行用于对照；默认后台在 `/api/assistant` 中报告 `voiceReady`、`hotkeyRegistered`、`edgeTtsAvailable`、`recognizers`、`voices` 及最近朗读状态。
- 本机语音热键被其他程序占用时，后台仍会启动托盘与 HUD AI 按钮，`hotkeyRegistered=false`；不会偷偷改用别的组合键。若托盘也因环境被拒绝，语音仍可通过 HUD AI 按钮触发，并记录原因。
- GPU 温度仍为 `null`（Node 版相同）；AMD CPU 温度依赖 AMD Ryzen Master CLI 与管理员权限，且验证 Authenticode 与 AMD 签发者（Node 版同样的限制，原生实现额外在独立后台线程刷新）。

## 6. 验证证据

最新 v3.0.0 的 `npm run verify` 结果与本轮测试数量见 [docs/07-verification.md](07-verification.md)；机器可读结果见 [e2e-results.json](e2e-results.json) 与 [ai-e2e-results.json](ai-e2e-results.json)。验证包括：

- `npm run rust:check`、`npm run rust:test`：Rust 单元测试（v3.0.0 为 **153 通过 / 15 ignored**；新增 `actions::tests` 7 项、Bridge 动作 API/聊天 2 项、`ui_prefs::tests` 2 项、`autostart::tests` 1 项、`update::tests` 2 项；保留 v2.6.0 的启动分流 3 项与 hint 校验 1 项、v2.5.0 的 `in_process_service_starts_stops_and_restarts_on_the_same_port` 及 v2.4.0 的 GDI/ICO 守卫）与真实二进制 wire 测试（`tests/companion_wire.rs`，1 项）以及运行时测试（`tests/native_runtime.rs`，3 项，含 `--once`、父进程看门狗、tray 与服务参数互斥）。
- `npm run rust:e2e`：将**现有** `tests/e2e/ai.mjs`（2 步）与 `tests/e2e/run.mjs`（21 步，v2.1.0 起含 64 路全实时在线/离线两步，v2.2.0 起含网络观测站 dry-run/Node 锁定一步，v2.3.0 起含 SHIPBOARD 三舰系/Studio 一步）原样切到已安装的 Rust 后台运行并通过；v3.0.0 的 Rust AI E2E 额外启动 `--allow-actions --dry-run-controls`，通过真实控制台打开动作中心、验证 `DRY RUN` 标签与已批准应用/示例规则、点击“静音”并在审计面板看到演练结果（`ai-12-actions-console.png`）。AI 控制台/HUD、24 家厂商目录、模型刷新、流式聊天、密钥脱敏、语音设置、README/WE 前端交互均复用原测试断言。
- 浏览器 E2E 使用动态端口、本机 mock 厂商、临时 AI 数据目录和测试 token；不调用真实厂商、不使用或打印用户真实的 `.clt-process-token`/AI 配置/Key、不触碰默认 17890/17891。
- 手工/本机 Windows 诊断（迁移期间已执行，见 07 的努力与限制）：原生事件日志真实查询两个通道并完成格式化（System/Application 各 16/16）；安装后的 Medium Integrity 进程托盘图标登记与启动器拉起子进程成功、单实例与父看门狗退出正常；SAPI 本机语音识别/合成与 Edge 神经合成/播放有独立 live 诊断记录；AMD CLI 的 Authenticode+AMD 签发者验证通过。
- **v3.0.0 原生动作、迷你 HUD 与桌面应用化（本机实测）**：Medium Integrity debug 副本以零参数启动，使用隔离端口/互斥量/`LOCALAPPDATA`/`APPDATA`/`CLT_UI_CONFIG`/`CLT_ACTIONS_CONFIG`，并在已有正式伴侣（旧 PID 17692）运行时**不触碰其窗口/PID**。34 项检查全部通过：Companion Center 7 个按钮（含动作中心/迷你 HUD）、仅一个新增测试进程（进程总数=基线+1）与端口同 PID、动作 API `enabled=true`/`nativeConfirmation=true`/`dryRun=false`、真实触发 `setMute` 后观察到标题“CLT // ORBITAL — 确认本地动作”的 Windows 原生确认框、点击“否”后动作 `cancelled=true ok=false` 且审计记录 source=console/kind=setMute、Mini HUD 窗口类/380×92/顶层+穿透+分层+工具窗样式、显示/隐藏与 `ui.json` 持久化、关闭主窗不影响 Mini HUD、Mini HUD 在服务离线时保留、重启服务约 0.2–0.4 秒内完成并保持同 PID（最终复跑 439 ms）、端口冲突 OFFLINE/释放后恢复、退出后测试进程/端口/Mini HUD 清理。release 另行验证：PE subsystem **2 (GUI)**、`--version` 为 `clt-backend 3.0.0`、`--help` 列出 `--allow-actions`/`--check-update`、安装版 **6,828,032 bytes**、`FileVersion/ProductVersion` 3.0.0、`--check-update` 通过 GitHub Releases API 返回“无已发布 Release”（当前仓库确实没有 Release，退出码 0）、桌面/开始菜单/卸载快捷方式与卸载脚本存在、旧 2.6.0 进程仍在运行时安装器把旧文件改名并把新版本安装到稳定路径且旧 PID 未被结束。正式 release 的 UAC 同意框、真实鼠标托盘菜单点击、真实登录任务与高 DPI/多显示器观感仍需人工确认；`npm run verify` 只运行 release 的服务模式 E2E，不会替用户批准 UAC。详见 [13](13-native-actions.md)、[14](14-native-hud-and-desktop.md) 与 [07](07-verification.md)。
- **v2.6.0 独立 GUI 入口（历史基线）**：Medium Integrity debug 副本零参数、仅 exe 同目录 `project-root.txt`、27990/27991 独立互斥量与测试日志目录下 16 项检查全部通过（单进程、同 PID 重启约 226 ms、端口冲突/恢复、关闭隐藏/托盘消息重开、退出清理等）；release 为 GUI 子系统 2.6.0、安装版 6,569,984 bytes。v2.6.0 的入口/单进程行为在 v3.0.0 中保留。
- **v2.5.0 GUI 路径（历史基线）**：使用与 03 相同的 `--tray` 代码路径在 Medium Integrity debug 副本上确认了单进程（PID 17168 持有 27990/27991）、`重启服务` 约 215 ms 且 PID 不变、活动 WebSocket 收到 `1001 companion restarting`、端口冲突 OFFLINE/恢复、关闭隐藏与托盘消息重开、退出清理、日志轮转，以及 `voiceReady=true`/`hotkeyRegistered=true` 且无独立语音托盘图标。v2.5.0 的单进程/单托盘行为在后续版本中保留。
- **v2.4.0 GUI 路径（历史）**：工作区若带 Low Mandatory Level 会让 debug EXE 进程降到 Low Integrity，`Shell_NotifyIcon` 返回错误 5；v2.4.0 的 debug 副本验证了原生窗口、品牌图标资源（`ExtractIconEx` 找到 1 枚图标；ICO 含 16–256 px 九档）、两个本地监听、重启更换 PID、关闭窗口保留、托盘左键消息重新显示，以及退出后两个进程和端口释放。该版本的双进程设计已在 v2.5.0 中改为单进程。

## 7. 仍需人工或环境相关确认的项目

自动化不能代替真实 UAC 同意、桌面通知中心、目标机扬声器/麦克风和实际 WE 编辑器。首次使用请按下面清单确认：

1. 退出旧 `CLT Companion` 托盘，直接双击桌面 **`CLT ORBITAL`** 快捷方式或已安装的 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`（兼容的 03/VBS 也可），在 UAC 中同意；托盘只出现**一枚品牌图标**，自动打开的 Companion Center 显示版本 v3.0.0、运行 PID 与品牌图标；Task Manager 中只应有一个 `clt-backend.exe`，窗口的 SERVICE LINK 显示同一个 PID 和“同进程”，说明区显示“为什么只看到一个进程？”。如果项目目录移动过，先 `npm run rust:install` 刷新 hint 或设置 `CLT_PROJECT_ROOT`。
2. 在 Companion Center 与右键托盘依次确认：`Open Companion Center`/托盘单击能重新打开；`Open Actions Center` 或面板“动作中心”打开动作面板；`Open AI Console`/面板“打开 AI 控制台”打开 `http://127.0.0.1:17891/`；`Copy Shared Token`（面板或菜单）可粘贴但不要把 token 发到聊天/截图；“打开日志”/`Open Logs Folder` 打开 `%LOCALAPPDATA%\CLT-ORBITAL\logs\`；“重启服务”/`Restart Companion` 重启同一进程内的服务——PID 不变、进程数仍为 1、端口重新监听；“退出伴侣”/`Quit CLT Companion` 后唯一的进程退出且端口释放。确认关闭窗口只隐藏窗口，服务仍在，Mini HUD 不受影响。另确认在 cmd 或 PowerShell 中 `clt-backend.exe --version | Out-String` 显示 `clt-backend 3.0.0`，`npm run rust:run -- --once` 打印真实 JSON；检查桌面与开始菜单 `CLT ORBITAL` 快捷方式目标是已安装 exe、工作目录是项目根，开始菜单 `Uninstall CLT ORBITAL` 指向用户目录的卸载脚本。
3. 在 WE 侧栏确认 `companion_port=17890`、`companion_token` 为同一共享 token，重新应用项目后等待实时数据；在 HUD 中确认进程详情、网络诊断与媒体按钮解锁。
4. 在 AI 控制台输入同一 token，保存无敏感信息的测试配置/模型，发送一条测试对话；确认 HUD 阶段（thinking/answering/done）与自动 idle 正常。
5. 若默认本机识别与默认神经朗读需要验证：按 `Ctrl+Alt+Space` 或点击 HUD 的 AI 按钮（默认 Rust 伴侣不再有 `Talk to AI` 语音托盘图标）说一句短句，确认麦克风只在触发后打开、播报与字幕正常；在「语音设置」显式切换云端识别时再做一次无敏感内容的短句测试并检查临时录音已清理。
6. 若使用 AMD CPU 温度：确认以管理员启动且磁盘上存在 AMD 签名的 Ryzen Master CLI，遥测中 `cpuTemp` 有数值；无法读取时显示 `--`，其他遥测不受影响。
7. 若需要完整语音输入验证：分别试听本机音色与 Edge 神经音色，确认默认输出设备/麦克风权限与网络；网络失败应回退本机并进入冷却。
8. **v3.0.0 动作中心/自动化人工验收**：在 Companion Center 点击“动作中心”→在 AI 控制台解锁并打开动作面板；先用**音量滑块**等可恢复动作验证原生确认框“是/否”两种结果，确认“否”不改变系统且审计出现“已取消”，“是”执行后出现“已执行”。在测试机上先验证 `openSettings`（打开固定 `ms-settings:` 页面）、`setPowerPlan`、`setVolume` 等可恢复动作；`lockWorkstation` 会立即锁屏，请确认已保存工作后再测试。不要用真实游戏/重要进程测试脚本动作。检查 `actions.json` 中仅加入信任的 `.ps1`/`.exe`，首次运行脚本确认危险警告后验证；打开 `automationEnabled` 前确认规则冷却/持续窗口符合预期。确认 API/AI 不能添加白名单：尝试在控制台对话/动作请求传入未知 app/script 会被拒绝。`--check-update` 输出“未找到已发布 Release”是当前仓库的真实状态，不是失败。托盘的 Auto-start 可在一个愿意验证的计划任务环境里开关并重启登录验收；卸载请用开始菜单或在测试机运行 `npm run rust:uninstall`，务必确认默认先保留 `%APPDATA%` 配置、`-Purge` 才删除。
9. **v3.0.0 Mini HUD 人工验收**：托盘菜单依次切换 `Mini HUD: Show/Hide`、click-through、always on top、hide on fullscreen；在关闭穿透后拖动窗口并重启确认位置保存；在高 DPI/多显示器目标机确认尺寸/模糊/裁剪；在全屏应用/游戏上确认自动隐藏并在退出全屏后恢复；确认它不遮挡重要内容且不显示窗口标题/通知/token。当前 100% DPI 下的 380×92 样式、隐藏/显示偏好、服务离线状态与退出销毁已由 GUI 测试验证。

## 8. 回退

若需要回到旧实现：先退出 Rust 托盘（会结束唯一的 `clt-backend.exe` 进程），然后在项目目录手动运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -Sta -File companion\start-elevated.ps1 -Tray
```

或直接运行 `npm run companion -- --notifications --local-events --allow-process-control --ai-bridge --assistant --token "<token>"`。两者与 v2.0.0 共用同一 token、AI 配置目录与日志目录；回退不改变 WE 前端。若要恢复旧 03 行为，需手动使用上述 legacy 命令，仓库保留了相应 Node/PowerShell 文件。
