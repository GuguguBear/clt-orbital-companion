# 12 · 原生伴侣界面：单进程 Companion Center 与品牌图标（v2.5.0）

版本：**v2.5.0**（版本唯一来源：[package.json](../package.json)）<br>
适用平台：Windows 10/11 x64<br>
关联文档：[Rust 后台说明](../rust/README.md) · [迁移与验收](09-rust-backend-migration.md) · [验证报告](07-verification.md) · [AI Bridge](08-ai-bridge.md)

## 1. 这一版解决了什么

v2.4.0 为 Rust 伴侣补上了原创品牌图标、`--tray` 控制台隐藏和原生 **Companion Center**，但托盘宿主仍会再拉起一个同名的后台 `clt-backend.exe`；AI 语音还单独注册了第二枚托盘图标。用户看到的等于是“一个 EXE 启动了两个同名进程、两枚托盘图标”，与独立应用的预期不符。

v2.5.0 改为**真正的单进程、单托盘图标体验**：

1. **一个 EXE = 一个进程**：托盘宿主、Companion Center 和本地服务（WebSocket、AI Bridge、遥测、通知、事件日志、语音）都在同一个 `clt-backend.exe` 进程内，不再有子进程。
2. **一枚托盘图标**：只保留伴侣的品牌图标。独立的 AI 语音托盘图标及 `Talk to AI` 弹出菜单退出；`Ctrl+Alt+Space`、HUD 的 **AI OFF/ON** 按钮、AI 控制台的语音设置与试听仍保留。
3. **界面说清楚单进程**：`SERVICE LINK` 显示同一个 PID 并标注“同进程”，说明区标题改为“为什么只看到一个进程？”；服务异常停止时仍会显示 `OFFLINE`、禁用 AI 控制台按钮并提示重启。

## 2. 图标

| 资源 | 内容 |
|---|---|
| [`rust/clt-backend/assets/clt-orbital.ico`](../rust/clt-backend/assets/clt-orbital.ico) | 多尺寸 ICO：16、20、24、32、40、48、64、128、256 px |
| [`rust/clt-backend/assets/clt-orbital.png`](../rust/clt-backend/assets/clt-orbital.png) | 1024×1024 透明底源图 |
| [`rust/clt-backend/build.rs`](../rust/clt-backend/build.rs) | 通过 `winresource` 把 ICO 嵌入为图标资源（ID 1）和版本信息 |
| `launcher.rs` | `LoadImageW(module, MAKEINTRESOURCE(1), …)` 加载托盘小图标与窗口大图标；`hIcon`/`hIconSm` 写入窗口类 |
| `voice/tray.rs` | 仅在独立语音诊断模式可能显示托盘时也优先使用同一嵌入图标；默认伴侣的 `start_embedded()` 不注册语音托盘图标 |

设计是高对比的原创舰载仪表图案：深蓝圆角方板、银白表盘圆环、青色弧段、绛红菱形核心和银白定位点。**没有使用外部素材、截图、品牌标识或第三方字体文件**；颜色与 SHIPBOARD 的 OXIDE 舰系同源。图标资源同时供 Explorer 中的 EXE 图标、唯一一枚托盘图标、Companion Center 标题栏/任务栏图标和窗口内 64 px 品牌图。

图标可由 [`scripts/generate-companion-icon.py`](../scripts/generate-companion-icon.py) 从几何图元重新生成（仅开发时需要 Python 3 + Pillow，不参与 npm/cargo 构建）。

资源嵌入需要 Windows SDK 的 `rc.exe`。旧版遗留的蓝色 “i” 图标和 AI 语音的默认程序图标都不再出现在默认伴侣的界面上。

## 3. 一个进程里的界面与服务

```text
03-启动完整功能伴侣.cmd
  └─ wscript（无窗口）
       └─ %LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe --tray   ← 唯一进程
            ├─ 主线程：Win32 消息循环、一枚品牌托盘图标、Companion Center
            └─ 服务线程（独立 Tokio runtime）
                 ├─ 本地 WebSocket：ws://127.0.0.1:17890
                 ├─ 本地 AI Bridge：http://127.0.0.1:17891/（控制台与 HUD 状态）
                 ├─ 遥测线程、Toast 监听线程、事件日志监听线程
                 ├─ 语音热键窗口线程（Ctrl+Alt+Space；无独立托盘图标）
                 └─ 共享令牌、通知/事件能力与数据通道
```

- 任务管理器中只有一个 `clt-backend.exe`；两个端口都由这个 PID 持有。Companion Center 的 PID 与托盘宿主相同。
- 服务启动由 [`service.rs`](../rust/clt-backend/src/service.rs) 的 `ServiceHandle` 管理：它创建专用线程和 Tokio runtime，等待本地端口就绪后返回；`--tray` 不再调用 `Command::new` 启动子进程。
- 服务线程与 UI 线程通过 `std::process::id()` 报告同一个进程身份；第二枚 AI 语音托盘图标和 `CltAssistantVoiceWindow` 的托盘菜单不再由默认伴侣显示，但热键窗口和 HUD AI 入口仍然存在。
- **重启服务**：取消旧服务的 `CancellationToken`，关闭 Companion WebSocket（在线客户端收到 `1001 companion restarting` 关闭帧）、AI Bridge（含语音线程）以及遥测/Toast/事件日志线程；等待旧线程退出后，在同一进程/同一 PID 内以相同参数启动新服务并重新绑定端口。由于不再终止子进程，也不依赖 `--parent-pid` 看门狗。
- **失败与恢复**：如果新服务因端口被占用等原因无法就绪，`ServiceHandle::start` 会返回错误，Companion Center 切到 `OFFLINE`、禁用“打开 AI 控制台”并在底栏提示“重启失败，请打开日志查看详情”。冲突解除后再次点击“重启服务”即可恢复，进程无需退出。
- **关闭窗口**只在 `WM_CLOSE` 中隐藏 Companion Center，主进程、托盘图标和服务继续运行。**退出伴侣**取消服务并结束这个唯一的进程；端口随之释放。
- **日志**：宿主在每次启动时轮转 `companion.log` 与 `companion.err.log`（每流保留最近 5 份）；同一次运行内的“重启服务”追加到当前日志。托盘模式不再有子进程 stdout 重定向，`service.rs` 的 tracing 日志直接写入 `companion.log`，panic 诊断由 panic hook 写入 `companion.err.log`。

> 取舍说明：单进程意味着服务不再是独立故障域。若服务线程发生无法恢复的 panic，UI 仍可运行并显示 `OFFLINE`/“重启服务”，但原生内存错误之类的进程级故障会影响整个应用；这是“一个进程”的直接代价。当前实现为服务线程单独建 runtime、UI 主线程运行 Win32 消息循环，日常服务重启和停止都通过取消令牌完成。

## 4. 打开方式与窗口

### 4.1 入口

1. 双击 [`03-启动完整功能伴侣.cmd`](../03-启动完整功能伴侣.cmd)（或 `.vbs`），在 UAC 中允许；
2. 首次启动时 Companion Center 自动显示。若伴侣已经在运行，新的启动会因单实例互斥量静默退出，不会重复开窗；
3. 关闭窗口后，**单击或双击唯一的托盘图标**即可重新打开；右键菜单第一项是 `Open Companion Center`；
4. 旧托盘的 `Open AI Console` 仍保留，面板内的主按钮也能打开同一个本地 AI 控制台；
5. AI 语音（`--assistant`）不再有第二枚托盘图标。按 `Ctrl+Alt+Space` 或点击 HUD 顶栏的 **AI OFF/ON** 按钮触发一次语音回合；AI 控制台中的语音设置、试听和对话状态不变。

### 4.2 窗口结构

| 区域 | 内容 |
|---|---|
| 标题栏 | `CLT // ORBITAL — 本地伴侣控制中心`，品牌图标，最小化/关闭；固定尺寸、不可从边缘拉伸 |
| 品牌头 | 64 px 图标、产品名、`本地伴侣 · 控制中心 // LOCAL COMPANION`、版本号、`LOCAL ONLY` 徽标 |
| SERVICE LINK 卡 | 后台服务运行状态与 PID（标注“同进程”）；本地监听地址；共享令牌掩码；权限边界；在线/离线状态灯 |
| 单进程说明 | “为什么只看到一个进程？”：说明宿主/控制中心/服务线程在同一进程；关闭窗口不退出，如何真正退出 |
| 操作按钮 | 打开 AI 控制台、复制共享令牌、打开日志、重启服务、退出伴侣 |
| 底栏 | 默认提示或最近操作结果（如“共享令牌已复制到剪贴板”“本地服务已重启”“重启失败，请打开日志查看详情”）；`LOCALHOST ONLY` |

| 单进程服务运行中 | 服务启动失败/已停止（AI 控制台按钮禁用） |
|---|---|
| ![Companion Center 运行中](screenshots/companion-center.png) | ![Companion Center 离线](screenshots/companion-center-offline.png) |

### 4.3 按钮行为

| 按钮 | 行为 | 安全/隐私说明 |
|---|---|---|
| 打开 AI 控制台 | 用默认浏览器打开 `http://127.0.0.1:<aiPort>/` | 服务停止时按钮禁用；仅本机回环地址 |
| 复制共享令牌 | 把 `.clt-process-token` 的当前值复制到系统剪贴板 | 只在用户显式点击时执行；不显示明文、不写日志；底栏提示结果 |
| 打开日志 | 打开 `%LOCALAPPDATA%\CLT-ORBITAL\logs\` | 日志不含 token；可能含进程名、错误和 AI 端点，分享前请检查 |
| 重启服务 | 取消并回收旧的服务线程/运行时，然后在**同一进程**内以相同参数重新启动 | PID 不变；在线的 HUD WebSocket 会收到关闭帧；旧服务正在处理的任务会被中断 |
| 退出伴侣 | 移除唯一托盘图标、隐藏窗口、取消服务、退出消息循环 | 结束唯一的 `clt-backend.exe` 并释放 17890/17891（或自定义端口）；与“关闭窗口”不同 |

服务状态每 2 秒更新一次。若服务意外退出或重启失败，卡片切到 `OFFLINE`、状态文字变为提示、AI 控制台按钮禁用；若存在托盘图标则发出托盘通知。点击“重启服务”即可重新创建服务线程并恢复。

## 5. 托盘菜单与视觉

默认 Rust 伴侣只注册**一枚**托盘图标，保留原有五个英文菜单项并新增第一项：

1. `Open Companion Center`
2. `Open AI Console`（服务停止时灰显）
3. `Copy Shared Token`
4. `Open Logs Folder`
5. `Restart Companion`
6. `Quit CLT Companion`

左键单击/双击托盘图标打开 Companion Center；右键打开上面的菜单。旧版本中双击直接打开 AI 控制台的行为，现在改为先进入控制中心，再由主按钮或旧菜单项打开 AI 控制台。

AI 语音的独立托盘图标与 `Talk to AI (Ctrl+Alt+Space)` / `Quit CLT assistant voice` 菜单在 v2.5.0 默认 Rust 伴侣中已移除：`Ctrl+Alt+Space` 全局热键仍由隐藏的语音热键窗口注册，HUD 的 AI 按钮继续通过带 token 的 `clt-ai` WebSocket 触发同一语音回合。legacy Node/PowerShell 回退的 `ai/assistant-voice.ps1` 仍保留自己的托盘图标和菜单（仅手动回退时出现）。

窗口使用与 Web 三端相同的 SHIPBOARD 视觉语言（见 [11](11-shipboard-theme.md)）：近黑底 `#05090f`、深板 `#08141d`、青色仪表 `#77d3e1`、绛红识别色 `#d65a63`、琥珀警示 `#f0bf57`、正常绿 `#6adfa9`。这是**原生 Win32/GDI 自绘**，不引入 WebView、Electron、Python 或额外运行时；字体使用系统自带的 Bahnschrift、Consolas 与 Microsoft YaHei UI，不使用远程资源。

窗口类 `CltCompanionCenter` 具有 `WS_EX_APPWINDOW`，所以打开时会在任务栏显示，标题和图标均与托盘一致。托盘宿主本身是 `WS_EX_TOOLWINDOW` 的隐藏窗口，不出现在任务栏；语音热键窗口也是隐藏窗口，不占用任务栏或托盘。

## 6. 控制台窗口清理

- `clt-backend.exe` 仍然是 console 子系统可执行文件，以便 `--version`、`--once`、`--help` 和手动服务模式继续在终端打印诊断。
- `--tray` 入口在启动时调用 `hide_own_console()`：仅当 `GetConsoleProcessList` 表明该控制台只属于当前进程时才 `ShowWindow(SW_HIDE)`。从已有 cmd/PowerShell 终端直接运行 `clt-backend.exe --tray` 时，控制台与 shell 共享，不会被强行隐藏。
- `03` / VBS 以 `wscript` 无窗口方式启动，避免常驻 CMD；v2.5.0 的服务不再是子进程，不再需要为后台子进程指定 `CREATE_NO_WINDOW`。
- 注意：直接双击 `clt-backend.exe` **不带 `--tray`** 仍然是手动服务模式，会按 console 程序行为打开控制台，这是诊断入口，不是推荐的日常启动方式。

## 7. 权限、限制与已知边界

- **UAC 仍然存在**：完整模式仍要读取 CPU 温度、事件日志、媒体键和进程结束能力，所以 `03` 的 `--tray` 入口继续请求管理员权限。托盘化、品牌图标、原生窗口和单进程都不降低权限，也不会自动开机启动；首次 UAC 后，同进程内的服务重启不再重新请求管理员权限。
- **未签名**：本仓库的 release 构建没有 Authenticode 证书。Windows 可能显示“未知发布者”；若 SmartScreen 因下载来源/声誉弹出提示，本应用不会绕过它。请只从你信任的本地构建或本仓库的发布来源获取。
- **安装位置**：安装脚本把 release 复制到 `%LOCALAPPDATA%\CLT-ORBITAL\bin\`。如果直接运行带 Low Mandatory Level 标签的工作区产物，Windows 可能以 Low Integrity 运行它，`Shell_NotifyIcon` 会失败（错误 5）。GUI 验证在未标记的临时目录运行 Medium Integrity 副本，与安装版环境一致。
- **单进程取舍**：服务与 UI 共用进程地址空间；`ServiceHandle::start` 的端口就绪等待和重启/停止的可取消设计用于保证常开场景；服务线程发生 panic 时 UI 仍可保持并显示 `OFFLINE`，但进程级崩溃会同时影响界面与采集。不能像旧的子进程宿主那样通过杀死子进程回收任意原生内存故障。
- **自绘文本与辅助功能**：五个操作按钮是标准 Win32 `BUTTON` 控件，可由鼠标或 Win32 自动化点击触发；获得焦点时按钮自身响应空格键。本窗口未实现对话框式的 Tab 遍历（消息循环未使用 `IsDialogMessage`）；品牌头、状态值和说明文字是 GDI 自绘，不会作为独立控件暴露给 UI Automation/屏幕阅读器。需要读屏或完整键盘遍历的后续版本可改用对话框消息循环并把这些状态值改为真实静态控件。
- **DPI**：进程声明 System DPI Awareness，窗口尺寸、字体和按钮按系统 DPI 缩放。本次实机验证在 100%（96 DPI，2560×1440）完成；更高 DPI 与多显示器混合缩放仍需在目标机人工确认。
- **主题**：窗口固定使用 OXIDE 舰系深色配色，不跟随 HUD 当前主题/皮肤切换；它显示的是伴侣控制面，不是壁纸的一部分。
- **AI 控制台仍是网页**：Companion Center 是状态与操作中心，不承载聊天/语音设置；完整聊天和语音配置继续在 `http://127.0.0.1:<aiPort>/` 的本地控制台完成。
- **令牌**：`Copy Shared Token` 会把真实凭据写入系统剪贴板，这是用户明确点击的操作；分享截图或把内容粘贴到聊天前请确认不包含 token。面板和日志不显示 token 明文。

## 8. 环境变量与自动化测试钩子

以下环境变量用于端口/日志隔离与诊断；标有“仅 debug”的测试钩子在 release 中被忽略，端口/日志类变量在 release 中也可用于自定义部署：

| 环境变量 | 作用 |
|---|---|
| `CLT_COMPANION_PORT` / `CLT_AI_PORT` | 测试或部署端口隔离（默认 17890/17891） |
| `CLT_LOG_DIR` | 把日志写入测试/自定义目录，避免轮转用户日志 |
| `CLT_LAUNCHER_TEST_MUTEX` | debug：使用独立单实例互斥量 |
| `CLT_LAUNCHER_SKIP_ELEVATION` | debug：跳过 UAC 自提升 |
| `CLT_LAUNCHER_TEST_SHOW_CENTER` | debug：启动时自动显示 Companion Center |
| `CLT_COMPANION_VERBOSE=1` | 服务线程写 debug 级别 tracing 日志 |

release 启动会自动显示 Companion Center；debug 构建只有在设置 `CLT_LAUNCHER_TEST_SHOW_CENTER=1` 时才自动显示，避免自动化安静运行时被窗口干扰。`--tray` 的托盘/服务单进程行为与普通服务参数互斥的 CLI 校验保持不变。

## 9. 升级与验证

升级步骤：

1. 先退出旧 `CLT Companion` 托盘（`Quit CLT Companion`），不要在旧进程仍在运行时重复执行 `03`；
2. 运行 `npm run rust:build`（需要 Windows SDK `rc.exe`）与 `npm run rust:install`，确认输出 `clt-backend 2.5.0`；
3. 运行 `03`，允许 UAC，确认任务管理器只有一个 `clt-backend.exe`、只有一枚品牌托盘图标，并出现显示“同进程”的 Companion Center；
4. 在 Wallpaper Engine 中重新打开/应用项目并不需要为本版重做 `project.json`（本版不改 WE 属性），但要同步构建后的 `wallpaper/` 静态资源以保持版本一致。

验证记录：Rust 单元测试 **135 通过 / 15 ignored**（新增 `service::tests::in_process_service_starts_stops_and_restarts_on_the_same_port`，以及 v2.4.0 的 GDI 颜色顺序与 ICO 多尺寸守卫），集成 `companion_wire` 1 项、`native_runtime` 3 项通过；Node 单元 96/96、AI 37/37、主 E2E 21/21、AI E2E 2/2；最终 `npm run verify` 的完整日志、安装版 release 版本号与大小、本机 WE 同步结果见 [07](07-verification.md) 的 v2.5.0 小节。

本机 GUI 验证使用与正式入口相同的 `--tray` 代码路径：在 27990/27991 动态端口、独立互斥量与测试日志目录下启动 Medium Integrity 的 debug 副本，确认了启动后只有一个 `clt-backend.exe`、两个端口由同一 PID 监听、Companion Center 显示同 PID/“同进程”、只有一枚伴侣托盘图标（语音热键窗口在同一进程内且 `/api/assistant` 返回 `voiceReady=true`、`hotkeyRegistered=true`，无独立语音托盘图标）；关闭窗口只隐藏且托盘单击消息可重新打开；点击“重启服务”在约 215 ms 内完成，PID 不变、进程数仍为 1、旧 WebSocket 客户端收到 `1001 companion restarting` 后自动断开；通过外部占用 27990 端口使一次重启失败时，窗口显示 `OFFLINE`、按钮禁用并提示失败，释放端口后再次重启恢复；点击“退出伴侣”后进程与端口全部释放。正式 release 的 UAC 同意框、自动打开窗口与真实桌面托盘点击仍需按 [09 §7](09-rust-backend-migration.md#7-仍需人工或环境相关确认的项目) 人工确认。
