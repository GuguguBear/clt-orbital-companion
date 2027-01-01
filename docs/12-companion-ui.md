# 12 · 原生伴侣图标与 Companion Center（v2.4.0）

版本：**v2.4.0**（版本唯一来源：[package.json](../package.json)）<br>
适用平台：Windows 10/11 x64<br>
关联文档：[Rust 后台说明](../rust/README.md) · [迁移与验收](09-rust-backend-migration.md) · [验证报告](07-verification.md) · [AI Bridge](08-ai-bridge.md)

## 1. 这一版解决了什么

v2.4.0 之前的 Rust 伴侣是一个**没有可见窗口的托盘宿主**：

- 托盘和窗口类使用 Windows 默认 `IDI_INFORMATION`（蓝色 “i”）作为图标，EXE 本身没有嵌入图标；
- `clt-backend.exe` 是 console 子系统，虽然不是每个入口都会留下控制台，但“默认程序图标 + 蓝色 i + Task Manager 里两个同名进程”的观感既不专业也不容易理解；
- 想打开 AI 控制台只能依赖托盘菜单或双击托盘图标，没有一个能看到服务状态、隐私边界和两个进程关系的原生界面。

v2.4.0 的原生界面补上了这三件事：

1. **品牌图标**：EXE 资源、窗口/任务栏、托盘共用一枚原创图标；
2. **Companion Center**：通过 `03` 启动后自动打开（也可从托盘单击/双击或菜单再次打开），显示服务状态、PID、本地端口、令牌保护和隐私边界；
3. **双进程解释与启动清理**：后台服务子进程继续无窗口运行；控制台窗口只在 `--tray` 进程独自拥有控制台时隐藏，不影响从终端手动运行服务模式。

## 2. 图标

| 资源 | 内容 |
|---|---|
| [`rust/clt-backend/assets/clt-orbital.ico`](../rust/clt-backend/assets/clt-orbital.ico) | 多尺寸 ICO：16、20、24、32、40、48、64、128、256 px |
| [`rust/clt-backend/assets/clt-orbital.png`](../rust/clt-backend/assets/clt-orbital.png) | 1024×1024 透明底源图 |
| [`rust/clt-backend/build.rs`](../rust/clt-backend/build.rs) | 通过 `winresource` 把 ICO 嵌入为图标资源（ID 1）和版本信息 |
| `launcher.rs` | `LoadImageW(module, MAKEINTRESOURCE(1), …)` 加载托盘小图标与窗口大图标；`hIcon`/`hIconSm` 写入两个窗口类 |

设计是高对比的原创舰载仪表图案：深蓝圆角方板、银白表盘圆环、青色弧段、绛红菱形核心和银白定位点。**没有使用外部素材、截图、品牌标识或第三方字体文件**；颜色与 SHIPBOARD 的 OXIDE 舰系同源。图标资源同时供：

- Windows Explorer 中的 EXE 图标；
- 托盘通知区域图标（`SM_CXSMICON`）；
- Companion Center 标题栏/任务栏图标和窗口内 64 px 品牌图。

图标可由 [`scripts/generate-companion-icon.py`](../scripts/generate-companion-icon.py) 从几何图元重新生成（仅开发时需要 Python 3 + Pillow，不参与 npm/cargo 构建）。

资源嵌入需要 Windows SDK 的 `rc.exe`；Rust 构建脚本会在 Windows 目标上调用它，非 Windows 目标不嵌入。旧版遗留的蓝色 “i” 不再被任何窗口或托盘引用。

## 3. 两个进程分别是什么

这是**有意设计**的宿主/服务工作分离，不是重复启动或恶意副本：

```text
03-启动完整功能伴侣.cmd
  └─ wscript（无窗口）
       └─ %LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe --tray
            ├─ 界面与守护：UI 线程、Companion Center、托盘图标、单实例互斥量
            ├─ 端口检查、日志轮转、启动/停止/重启子进程
            └─ clt-backend.exe --port … --ai-port … --token-file … --ensure-token
                 --notifications --local-events --allow-process-control
                 --ai-bridge --assistant --parent-pid <宿主 PID>
```

- 宿主的 UI 线程必须保持可响应，所以本地 WebSocket / AI Bridge / 语音 / 事件采集放在**同一可执行文件的另一个进程**里。服务进程创建时带 `CREATE_NO_WINDOW`，不会产生第二个可见窗口。
- 两个进程来自同一个已安装文件，使用相同的版本与品牌图标；第二个进程的命令行包含端口、token 文件路径和 `--parent-pid`，但**不包含 token 明文**。
- 宿主只允许一个实例（`Local\CLT-ORBITAL-CompanionTray`，debug 测试可用独立互斥量名隔离）。服务带有父进程看门狗，宿主异常消失后会退出。
- **退出**（托盘 `Quit CLT Companion` / 面板“退出伴侣”）会移除托盘图标、关闭窗口、停止后台服务并释放端口；**关闭窗口**只在 `WM_CLOSE` 中隐藏窗口，宿主与服务继续运行。

## 4. 打开方式与窗口

### 4.1 入口

1. 双击 [`03-启动完整功能伴侣.cmd`](../03-启动完整功能伴侣.cmd)（或 `.vbs`），在 UAC 中允许；
2. 首次启动时 Companion Center 自动显示。若伴侣已经在运行，新的启动会因单实例互斥量静默退出，不会重复开窗；
3. 关闭窗口后，**单击或双击托盘图标**即可重新打开；右键菜单第一项是 `Open Companion Center`；
4. 旧托盘的 `Open AI Console` 仍保留，面板内的主按钮也能打开同一个本地 AI 控制台。

### 4.2 窗口结构

| 区域 | 内容 |
|---|---|
| 标题栏 | `CLT // ORBITAL — 本地伴侣控制中心`，品牌图标，最小化/关闭；固定尺寸、不可从边缘拉伸 |
| 品牌头 | 64 px 图标、产品名、`本地伴侣 · 控制中心 // LOCAL COMPANION`、版本号、`LOCAL ONLY` 徽标 |
| SERVICE LINK 卡 | 后台服务运行状态与 PID；本地监听地址；共享令牌掩码；权限边界；在线/离线状态灯 |
| 双进程说明 | 解释宿主与服务分工，以及“关闭窗口不退出伴侣” |
| 操作按钮 | 打开 AI 控制台、复制共享令牌、打开日志、重启服务、退出伴侣 |
| 底栏 | 默认提示或最近操作结果（如“共享令牌已复制到剪贴板”“本地服务已重启”）；`LOCALHOST ONLY` |

| 服务运行中 | 服务已停止（AI 控制台按钮禁用） |
|---|---|
| ![Companion Center 运行中](screenshots/companion-center.png) | ![Companion Center 离线](screenshots/companion-center-offline.png) |

### 4.3 按钮行为

| 按钮 | 行为 | 安全/隐私说明 |
|---|---|---|
| 打开 AI 控制台 | 用默认浏览器打开 `http://127.0.0.1:<aiPort>/` | 服务停止时按钮禁用；仅本机回环地址 |
| 复制共享令牌 | 把 `.clt-process-token` 的当前值复制到系统剪贴板 | 只在用户显式点击时执行；不显示明文、不写日志；底栏提示结果 |
| 打开日志 | 打开 `%LOCALAPPDATA%\CLT-ORBITAL\logs\` | 日志不含 token；可能含进程名、错误和 AI 端点，分享前请检查 |
| 重启服务 | 停止当前子进程、短暂等待、以相同参数重新启动 | 新 PID 会显示在卡内；旧服务正在处理的任务会被中断 |
| 退出伴侣 | 移除图标、隐藏窗口、停止子进程、退出消息循环 | 会释放 17890/17891（或自定义端口）；与“关闭窗口”不同 |

服务状态每 2 秒更新一次。若服务意外退出，卡片切到 `OFFLINE`、状态文字变为提示、AI 控制台按钮禁用，并发出托盘通知；点击“重启服务”即可恢复。

## 5. 托盘菜单与视觉

托盘保留原有五个英文菜单项以兼容文档与自动化，同时新增第一项：

1. `Open Companion Center`
2. `Open AI Console`（服务停止时灰显）
3. `Copy Shared Token`
4. `Open Logs Folder`
5. `Restart Companion`
6. `Quit CLT Companion`

左键单击/双击托盘图标打开 Companion Center；右键打开上面的菜单。旧版本中双击直接打开 AI 控制台的行为，现在改为先进入控制中心，再由主按钮或旧菜单项打开 AI 控制台。

窗口使用与 Web 三端相同的 SHIPBOARD 视觉语言（见 [11](11-shipboard-theme.md)）：近黑底 `#05090f`、深板 `#08141d`、青色仪表 `#77d3e1`、绛红识别色 `#d65a63`、琥珀警示 `#f0bf57`、正常绿 `#6adfa9`。这是**原生 Win32/GDI 自绘**，不引入 WebView、Electron、Python 或额外运行时；字体使用系统自带的 Bahnschrift、Consolas 与 Microsoft YaHei UI，不使用远程资源。

窗口类 `CltCompanionCenter` 具有 `WS_EX_APPWINDOW`，所以打开时会在任务栏显示，标题和图标均与托盘一致。托盘宿主本身是 `WS_EX_TOOLWINDOW` 的隐藏窗口，不出现在任务栏。

## 6. 控制台窗口清理

- `clt-backend.exe` 仍然是 console 子系统可执行文件，以便 `--version`、`--once`、`--help` 和手动服务模式继续在终端打印诊断。
- `--tray` 入口在启动时调用 `hide_own_console()`：仅当 `GetConsoleProcessList` 表明该控制台只属于当前进程时才 `ShowWindow(SW_HIDE)`。从已有 cmd/PowerShell 终端直接运行 `clt-backend.exe --tray` 时，控制台与 shell 共享，不会被强行隐藏。
- `03` / VBS 以 `wscript` 无窗口方式启动，避免常驻 CMD；`--tray` 为后台服务指定 `CREATE_NO_WINDOW`，所以孩子进程不会创建控制台窗口。
- 注意：直接双击 `clt-backend.exe` **不带 `--tray`** 仍然是手动服务模式，会按 console 程序行为打开控制台，这是诊断入口，不是推荐的日常启动方式。

## 7. 权限、限制与已知边界

- **UAC 仍然存在**：完整模式仍要读取 CPU 温度、事件日志、媒体键和进程结束能力，所以 `03` 的 `--tray` 入口继续请求管理员权限。托盘化、品牌图标和原生窗口不降低权限，也不会自动开机启动。
- **未签名**：本仓库的 release 构建没有 Authenticode 证书。Windows 可能显示“未知发布者”；若 SmartScreen 因下载来源/声誉弹出提示，本应用不会绕过它。请只从你信任的本地构建或本仓库的发布来源获取。
- **安装位置**：安装脚本把 release 复制到 `%LOCALAPPDATA%\CLT-ORBITAL\bin\`。如果直接运行带 Low Mandatory Level 标签的工作区产物，Windows 可能以 Low Integrity 运行它，`Shell_NotifyIcon` 会失败（错误 5）。这是 [rust/README.md](../rust/README.md) 与安装脚本已经说明的环境限制；本版测试验证了已安装位置的 Medium Integrity 行为。
- **自绘文本与辅助功能**：五个操作按钮是标准 Win32 `BUTTON` 控件，可由鼠标或 Win32 自动化点击触发；获得焦点时按钮自身响应空格键。本窗口未实现对话框式的 Tab 遍历（消息循环未使用 `IsDialogMessage`）；品牌头、状态值和说明文字是 GDI 自绘，不会作为独立控件暴露给 UI Automation/屏幕阅读器。需要读屏或完整键盘遍历的后续版本可改用对话框消息循环并把这些状态值改为真实静态控件。
- **DPI**：进程声明 System DPI Awareness，窗口尺寸、字体和按钮按系统 DPI 缩放。本次实机验证在 100%（96 DPI，2560×1440）完成；更高 DPI 与多显示器混合缩放仍需在目标机人工确认。
- **主题**：窗口固定使用 OXIDE 舰系深色配色，不跟随 HUD 当前主题/皮肤切换；它显示的是伴侣控制面，不是壁纸的一部分。
- **AI 控制台仍是网页**：Companion Center 是状态与操作中心，不承载聊天/语音设置；完整聊天和语音配置继续在 `http://127.0.0.1:<aiPort>/` 的本地控制台完成。
- **令牌**：`Copy Shared Token` 会把真实凭据写入系统剪贴板，这是用户明确点击的操作；分享截图或把内容粘贴到聊天前请确认不包含 token。面板和日志不显示 token 明文。

## 8. 环境变量与自动化测试钩子

以下环境变量用于端口/日志隔离与诊断；标有“仅 debug”的测试钩子在 release 中被忽略，端口/日志类变量在 release 中也可用于自定义部署：

| 环境变量 | 作用 |
|---|---|
| `CLT_COMPANION_PORT` / `CLT_AI_PORT` | 测试端口隔离（默认 17890/17891） |
| `CLT_LOG_DIR` | 把日志写入测试目录，避免轮转用户日志 |
| `CLT_LAUNCHER_TEST_MUTEX` | 使用独立单实例互斥量 |
| `CLT_LAUNCHER_SKIP_ELEVATION` | 跳过 UAC 自提升（仅 debug） |
| `CLT_LAUNCHER_TEST_SHOW_CENTER` | debug 启动时自动显示 Companion Center（仅 debug） |

release 启动会自动显示 Companion Center；debug 构建只有在设置 `CLT_LAUNCHER_TEST_SHOW_CENTER=1` 时才自动显示，避免自动化安静运行时被窗口干扰。`CLT_COMPANION_VERBOSE=1` 仍可用于子进程诊断。

## 9. 升级与验证

升级步骤：

1. 先退出旧 `CLT Companion` 托盘（`Quit CLT Companion`），不要在旧进程仍在运行时重复执行 `03`；
2. 运行 `npm run rust:build`（需要 Windows SDK `rc.exe`）与 `npm run rust:install`，确认输出 `clt-backend 2.4.0`；
3. 运行 `03`，允许 UAC，确认出现带品牌图标的 Companion Center 与托盘图标；
4. 在 Wallpaper Engine 中重新打开/应用项目并不需要为本版重做 `project.json`（本版不改 WE 属性），但要同步构建后的 `wallpaper/` 静态资源以保持版本一致。

验证记录：Rust 单元测试 **134 通过 / 15 ignored**（新增 `companion_center_colors_use_win32_colorref_order` 与 `embedded_icon_contains_required_windows_sizes`），集成 `companion_wire` 1 项、`native_runtime` 3 项通过；Node 单元 96/96、AI 37/37、主 E2E 21/21、AI E2E 2/2；最终 `npm run verify` 的完整日志、安装版 release 版本号与大小、本机 WE 同步结果见 [07](07-verification.md) 的 v2.4.0 小节。

本机 GUI 验证使用与正式入口相同的 `--tray` 代码路径：在 27990/27991 动态端口、独立互斥量与测试日志目录下启动 Medium Integrity 的 debug 副本，确认了窗口显示、品牌图标、按钮文本、服务 PID、两个本地监听、停止服务后的按钮禁用、重启后的新 PID，以及关闭窗口不退出、托盘左键消息可重新打开、退出按钮使两个进程和端口全部释放。正式 release 的 UAC 同意框与真实桌面人工验收步骤见 [09 §7](09-rust-backend-migration.md#7-仍需人工或环境相关确认的项目)。
