# 12 · 原生伴侣界面：独立 GUI 入口、单进程 Companion Center、品牌图标与桌面扩展（v3.0.0）

版本：**v3.0.0**（版本唯一来源：[package.json](../package.json)）<br>
适用平台：Windows 10/11 x64<br>
关联文档：[Rust 后台说明](../rust/README.md) · [迁移与验收](09-rust-backend-migration.md) · [验证报告](07-verification.md) · [AI Bridge](08-ai-bridge.md) · [原生动作与自动化](13-native-actions.md) · [迷你 HUD 与桌面应用化](14-native-hud-and-desktop.md)

> **v3.0.0 更新：** Companion Center 在原有五个操作之外增加 **“动作中心”**（打开 AI 控制台的 `#actions` 原生动作/自动化/审计面板）与 **“迷你 HUD”**（切换同进程的原生 380×92 遥测悬浮窗），共 **7 个按钮**。托盘菜单新增 `Open Actions Center`、Mini HUD 显示/穿透/置顶/全屏隐藏、`Auto-start at logon`（计划任务，默认关闭）与 `Open Releases Page`。动作必须经过原生 Windows 确认框（默认“否”）；AI 与语音的严格本地命令在模型调用前由 Rust 动作路由拦截，模型本身没有执行权限。动作/规则/审计见 [13](13-native-actions.md)，Mini HUD、安装/卸载、自启动与版本检查见 [14](14-native-hud-and-desktop.md)。

## 1. 这一版解决了什么

### v3.0.0：动作中心与 Mini HUD

1. **七个操作按钮**：打开 AI 控制台、复制共享令牌、打开日志、重启服务、退出伴侣、**动作中心**、**迷你 HUD**。服务停止时“打开 AI 控制台”和“动作中心”禁用；关闭窗口仍只隐藏。
2. **动作中心**：点击后打开 `http://127.0.0.1:<aiPort>/#actions`，在 AI 控制台内提供音量/静音/媒体键/电源计划/Windows 设置页/网址/锁定、白名单应用与脚本按钮、规则状态、最近审计、配置路径与命令示例。每次执行先弹原生确认框；`DRY RUN` 模式只在测试/演示时由 `--dry-run-controls` 开启。
3. **原生 Mini HUD**：可选的同进程 `CltMiniHud` 窗口，380×92 px@100% DPI，显示 CPU/MEM/GPU/下行网速；默认置顶+鼠标穿透，关闭穿透后可拖动，前台窗口覆盖所在显示器时自动隐藏。偏好文件 `ui.json`；Companion Center 按钮或托盘菜单切换。详见 [14](14-native-hud-and-desktop.md)。
4. **托盘菜单扩展**：`Open Actions Center`、Mini HUD 四项开关/显示项、`Auto-start at logon`、`Open Releases Page`；保留原有托盘操作。
5. **AI/语音动作入口**：动作中心按钮、`/api/actions/run` 和 `/api/chat` 严格本地命令共享同一 `ActionEngine` 与原生确认/审计；模型厂商不获得系统动作工具。详见 [13](13-native-actions.md)。

### v2.6.0：独立 GUI 入口

v2.5.0 已经把托盘宿主、Companion Center 和本地服务做成**一个进程、一枚托盘图标**，但正式入口仍是 `03-启动完整功能伴侣.cmd` / VBS。用户需要先找脚本、再点脚本才能启动一个桌面应用，这不像独立 EXE 的体验。

v2.6.0 把正式入口改成**直接双击独立的 `clt-backend.exe`**：

1. **release 是 Windows GUI 子系统可执行文件**：构建时使用 `windows_subsystem = "windows"`，双击不会闪出控制台窗口；调试构建仍是 console 子系统，供终端测试使用。
2. **无参数启动就是完整 Companion**：直接双击 exe（不带任何参数）等价于 `--tray`，自动请求 UAC、显示 Companion Center、驻留托盘并启动本地服务。不需要 cmd、VBS 或 PowerShell。
3. **安装版可从任意位置双击**：安装脚本在 exe 旁和 `%LOCALAPPDATA%\CLT-ORBITAL\` 写入经过校验的 `project-root.txt`，并创建桌面快捷方式 **`CLT ORBITAL`**。快捷方式直接指向已安装的 exe，工作目录是项目根。
4. **`03` 仅保留兼容**：`03-启动完整功能伴侣.cmd` 与 `.vbs` 仍调用同一个已安装 exe 的 `--tray`，行为与 v2.5.0 相同（单进程、单托盘、同一 PID 重启服务）。
5. **命令行参数仍可用**：`--version`、`--help`、`--once` 和手动服务模式继续工作；release GUI 程序在这些调用下会附着到父终端（重定向/管道保持不变）。

> v2.5.0 的生命周期、`重启服务` 保持同一 PID、实时 WebSocket 收到 `1001 companion restarting`、端口冲突 `OFFLINE` 与恢复、`Ctrl+Alt+Space`/HUD AI 入口等设计在 v2.6.0 中保持不变。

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

## 3. 独立 GUI 入口与启动流程

### 3.1 无参数与 CLI 分支

[`main.rs`](../rust/clt-backend/src/main.rs) 按**参数量**选择启动模式：

| 调用方式 | 子系统/控制台 | 行为 |
|---|---|---|
| 双击 exe / 桌面快捷方式 / 无任何参数 | release 为 GUI 子系统，无控制台 | 注入 `--tray`，打开托盘 + Companion Center + 本地服务 |
| 显式 `--tray`（`03`、VBS、UAC 自我提升） | 同上，不附着控制台 | 同上；`--tray` 与服务参数互斥的校验不变 |
| `--version`、`--help`、`--once`、手动服务参数 | GUI 子系统；按需 `AttachConsole(ATTACH_PARENT_PROCESS)` 并修复缺失的 stdout/stderr | 与原有 CLI 行为一致，诊断输出到调用终端或重定向管道 |

实现要点：

- 文件顶部使用 `#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]`；**只有 release** 变成 GUI 子系统，`cargo test`/debug 构建仍可使用控制台输出。
- `is_tray_invocation` 仅在“没有参数”或“恰好一个 `--tray`”时跳过控制台附着。其余调用先调用 `attach_console_for_cli()`：`GetStdHandle` 得到的 stdout/stderr 若已是有效的管道/文件句柄（测试框架、`|`、重定向）就直接保留；否则附着父控制台，并为缺失的流打开 `CONOUT$` 设置标准句柄。GUI 子系统本身不会额外创建一个新的可见控制台。
- `--tray` 路径仍先执行 `hide_own_console()`，对旧版从终端显式运行的情况无害；现在 release 正常双击已经没有可闪出的控制台。
- 在 PowerShell 中直接运行 GUI 程序时，shell 不会为命令替换 `$(& exe --version)` 等待进程；需要等待/捕获时使用 `& exe --version | Out-String`、`Start-Process -Wait -RedirectStandardOutput`、`npm run rust:run -- --version` 或 Node/Python 的管道 API（本机验证使用后三者，均得到 `clt-backend 2.6.0`）。

### 3.2 自动 UAC 与单实例

`run_tray()` 的顺序保持 v2.5.0 的设计：

```text
%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe   （无参数，或桌面快捷方式）
  ├─ 解析项目根（见 3.3）
  ├─ tray_already_running()：已有单实例互斥量 → 静默退出
  ├─ is_elevated() == false → ShellExecuteW("runas", 同一个 exe, "--tray", workingDir=项目根)
  │      └─ Windows UAC 同意框 → 管理员权限的新进程
  ├─ 端口检查（只停止经确认的旧 CLT 进程）/ 日志轮转 / 单实例互斥量
  ├─ 主线程：Win32 消息循环、一枚品牌托盘图标、Companion Center
  └─ 服务线程（独立 Tokio runtime）
       ├─ 本地 WebSocket：ws://127.0.0.1:17890
       ├─ 本地 AI Bridge：http://127.0.0.1:17891/（控制台与 HUD 状态）
       ├─ 遥测、Toast 监听、事件日志监听
       ├─ 语音热键窗口线程（Ctrl+Alt+Space；无独立托盘图标）
       └─ 共享令牌、通知/事件能力与数据通道
```

- **UAC 仍然存在**：双击 exe/快捷方式会在需要时请求一次管理员权限；同一次运行内的“重启服务”不再重新请求。release 未签名，Windows 可能显示“未知发布者”。
- 桌面快捷方式**不嵌入管理员清单**，而是和直接双击 exe 一样走高优先级请求流程，因此安装/升级不需要提升权限，快捷方式也可直接指向用户目录里的 exe。
- `ms-settings`/SmartScreen 不会被绕过；用户取消 UAC 时显示错误提示并退出，不会留下半启动的服务。

### 3.3 项目根定位与安装器

已安装的 exe 位于 `%LOCALAPPDATA%\CLT-ORBITAL\bin\`，不在项目目录内。`launcher.rs` 的 `find_project_root()` 按以下顺序收集候选目录，并逐个验证其同时存在 `ai/admin.html` 与 `ai/admin.js`：

1. 环境变量 `CLT_PROJECT_ROOT`（非空时）；
2. 当前工作目录；
3. 当前 exe 所在目录；
4. **exe 同目录的 `project-root.txt`**；
5. exe 父目录向上最多 5 层祖先；
6. `%LOCALAPPDATA%\CLT-ORBITAL\project-root.txt`。

第一个通过验证的目录胜出；全部失败时弹出/返回错误，提示从项目目录启动或重新运行 `npm run rust:install` 刷新 `project-root.txt`。

`npm run rust:install`（[`scripts/install-rust.mjs`](../scripts/install-rust.mjs)）现在会：

- 复制 release exe 到 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`；
- 写入 UTF-8 项目根提示 **`…\CLT-ORBITAL\bin\project-root.txt`** 与 **`…\CLT-ORBITAL\project-root.txt`**（内容为项目根绝对路径，读取时 `trim` 并重新校验）；
- 用 `WScript.Shell` 创建桌面快捷方式 **`CLT ORBITAL.lnk`**：目标 = 已安装 exe，工作目录 = 项目根，图标 = 已安装 exe，说明 = `CLT // ORBITAL Companion`；
- 继续检查 Low Integrity 标签，并用管道调用 `--version` 验证安装版本（本机输出 `clt-backend 2.6.0`）；
- 打印“直接双击已安装 exe 或 `CLT ORBITAL` 快捷方式，无需 cmd/VBS”的提示。

提示文件使 exe 可以从任意工作目录双击；如果**移动了项目目录**，请重新运行 `npm run rust:install` 刷新 hint（或设置 `CLT_PROJECT_ROOT`）。`CLT_SKIP_SHORTCUT=1` 可跳过快捷方式创建，`CLT_SHORTCUT_DIR` 可覆盖桌面目录（用于测试/无桌面环境）。

### 3.4 桌面快捷方式与 03 兼容

- 正式推荐入口：**双击 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`**，或双击桌面的 **`CLT ORBITAL`** 快捷方式。两者都不经过 cmd/VBS。
- [`03-启动完整功能伴侣.cmd`](../03-启动完整功能伴侣.cmd) 与 `03-启动完整功能伴侣-托盘.vbs` 保留为兼容入口：它们仅作为 `wscript` 无窗口启动同一个已安装 exe 的 `--tray`；单进程、单托盘、项目根提示与所有功能不变。批处理自身可能极短闪烁，不再是最短路径。
- 安装器不创建开始菜单项/开机启动项；也不修改系统 PATH、注册表启动项或防火墙。

### 3.5 终端行为

- 管道/重定向（`node scripts/install-rust.mjs`、Playwright/Node E2E、PowerShell `| Out-String`、`Start-Process -Wait -RedirectStandardOutput`）可正常接收 `--version`、`--help`、`--once` 与服务日志。
- 在已有终端中直接运行 `clt-backend.exe --version`（无重定向）时，GUI 程序会附着到父控制台并打印版本；命令提示符可能不会等待它结束，这是 Windows shell 对 GUI 子系统的行为，不是服务崩溃。
- `--once` 输出的是真实遥测 JSON（本机 release 验证：`status=0`、`source=live`）。
- `npm run rust:run -- <args>` 通过 Node `spawnSync` 调用已安装 exe，会自动等待并捕获输出，是脚本/文档推荐方式。

## 4. 一个进程里的界面与服务

- 任务管理器中只有一个 `clt-backend.exe`；两个端口都由这个 PID 持有。Companion Center 的 PID 与托盘宿主相同。
- 服务启动由 [`service.rs`](../rust/clt-backend/src/service.rs) 的 `ServiceHandle` 管理：它创建专用线程和 Tokio runtime，等待本地端口就绪后返回；`--tray` 不再调用 `Command::new` 启动子进程。
- 服务线程与 UI 线程通过 `std::process::id()` 报告同一个进程身份；默认 Rust 伴侣只注册一枚托盘图标，语音热键窗口与 HUD AI 入口仍然存在。
- **重启服务**：取消旧服务的 `CancellationToken`，关闭 Companion WebSocket（在线客户端收到 `1001 companion restarting` 关闭帧）、AI Bridge（含语音线程）以及遥测/Toast/事件日志线程；等待旧线程退出后，在同一进程/同一 PID 内以相同参数启动新服务并重新绑定端口。不依赖 `--parent-pid` 看门狗。
- **失败与恢复**：如果新服务因端口被占用等原因无法就绪，`ServiceHandle::start` 返回错误，Companion Center 切到 `OFFLINE`、禁用“打开 AI 控制台”与“动作中心”，并在底栏提示“重启失败，请打开日志查看详情”。冲突解除后再次点击“重启服务”即可恢复，进程无需退出。
- **关闭窗口**只在 `WM_CLOSE` 中隐藏 Companion Center，主进程、托盘图标和服务继续运行。**退出伴侣**取消服务并结束这个唯一的进程；端口随之释放。
- **日志**：宿主在每次启动时轮转 `companion.log` 与 `companion.err.log`（每流保留最近 5 份）；同一次运行内的“重启服务”追加到当前日志。服务的 tracing 日志直接写入 `companion.log`，panic 诊断由 panic hook 写入 `companion.err.log`。

> 取舍说明：单进程意味着服务不再是独立故障域。若服务线程发生无法恢复的 panic，UI 仍可运行并显示 `OFFLINE`/“重启服务”，但原生内存错误之类的进程级故障会影响整个应用；这是“一个进程”的直接代价。

## 5. 打开方式与窗口

### 5.1 入口

1. 双击桌面 **`CLT ORBITAL`** 快捷方式，或直接双击 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`；
2. 在 UAC 中允许；首次启动时 Companion Center 自动显示；
3. 若伴侣已经在运行，新的启动会因单实例互斥量静默退出，不会重复开窗；
4. 关闭窗口后，**单击或双击唯一的托盘图标**即可重新打开；右键菜单第一项是 `Open Companion Center`；
5. 旧托盘的 `Open AI Console` 仍保留，面板内的主按钮也能打开同一个本地 AI 控制台；
6. `03-启动完整功能伴侣.cmd` / `.vbs` 仍可启动同一程序，仅作为兼容入口。

AI 语音（`--assistant`）没有第二枚托盘图标。按 `Ctrl+Alt+Space` 或点击 HUD 顶栏的 **AI OFF/ON** 按钮触发一次语音回合；AI 控制台中的语音设置、试听和对话状态不变。

### 5.2 窗口结构

| 区域 | 内容 |
|---|---|
| 标题栏 | `CLT // ORBITAL — 本地伴侣控制中心`，品牌图标，最小化/关闭；固定尺寸、不可从边缘拉伸 |
| 品牌头 | 64 px 图标、产品名、`本地伴侣 · 控制中心 // LOCAL COMPANION`、版本号（v3.0.0）、`LOCAL ONLY` 徽标 |
| SERVICE LINK 卡 | 后台服务运行状态与 PID（标注“同进程”）；本地监听地址；共享令牌掩码；权限边界；在线/离线状态灯 |
| 单进程说明 | “为什么只看到一个进程？”：说明宿主/控制中心/服务线程在同一进程；关闭窗口不退出，如何真正退出 |
| 操作按钮 | 打开 AI 控制台、复制共享令牌、打开日志、重启服务、退出伴侣、**动作中心**、**迷你 HUD**（第二行四个按钮） |
| 底栏 | 默认提示或最近操作结果（如“共享令牌已复制到剪贴板”“本地服务已重启”“重启失败，请打开日志查看详情”）；`LOCALHOST ONLY` |

| 单进程服务运行中（v3.0.0，7 按钮） | 服务启动失败/已停止（v3.0.0） |
|---|---|
| ![Companion Center 运行中](screenshots/companion-center.png) | ![Companion Center 离线](screenshots/companion-center-offline.png) |

### 5.3 按钮行为

| 按钮 | 行为 | 安全/隐私说明 |
|---|---|---|
| 打开 AI 控制台 | 用默认浏览器打开 `http://127.0.0.1:<aiPort>/` | 服务停止时按钮禁用；仅本机回环地址 |
| 动作中心 | 用默认浏览器打开 `http://127.0.0.1:<aiPort>/#actions`，显示 AI 控制台内的动作/规则/审计面板 | 服务停止时按钮禁用；沿用回环 + Origin + token；每次交互动作仍需原生确认（默认“否”） |
| 迷你 HUD | 切换 `CltMiniHud` 原生遥测悬浮窗的显示/隐藏 | 始终可用；只显示本地 CPU/MEM/GPU/下行网速摘要；偏好写入 `ui.json`，不显示 token、窗口标题或通知正文 |
| 复制共享令牌 | 把 `.clt-process-token` 的当前值复制到系统剪贴板 | 只在用户显式点击时执行；不显示明文、不写日志；底栏提示结果 |
| 打开日志 | 打开 `%LOCALAPPDATA%\CLT-ORBITAL\logs\` | 日志不含 token；可能含进程名、错误和 AI 端点，分享前请检查 |
| 重启服务 | 取消并回收旧的服务线程/运行时，然后在**同一进程**内以相同参数重新启动 | PID 不变；在线的 HUD WebSocket 会收到关闭帧；旧服务正在处理的任务会被中断 |
| 退出伴侣 | 移除唯一托盘图标、隐藏窗口、取消服务、退出消息循环 | 结束唯一的 `clt-backend.exe` 并释放 17890/17891（或自定义端口）；与“关闭窗口”不同 |

服务状态每 2 秒更新一次。若服务意外退出或重启失败，卡片切到 `OFFLINE`、状态文字变为提示、“打开 AI 控制台”与“动作中心”按钮禁用；若存在托盘图标则发出托盘通知。点击“重启服务”即可重新创建服务线程并恢复。

## 6. 托盘菜单与视觉

默认 Rust 伴侣只注册**一枚**托盘图标。v3.0.0 的完整菜单按顺序为：

1. 状态（Running/Stopped）
2. `Open Companion Center`
3. `Open Actions Center`
4. `Open AI Console`（服务停止时灰显）
5. `Copy Shared Token`
6. `Open Logs Folder`
7. `Mini HUD: Show/Hide`
8. `Mini HUD click-through: ON/OFF`
9. `Mini HUD always on top: ON/OFF`
10. `Mini HUD hide on fullscreen: ON/OFF`
11. `Auto-start at logon: ON/OFF`
12. `Open Releases Page`
13. `Restart Companion`
14. `Quit CLT Companion`

左键单击/双击托盘图标打开 Companion Center；右键打开上面的菜单。旧版本中双击直接打开 AI 控制台的行为，现在改为先进入控制中心，再由主按钮或旧菜单项打开 AI 控制台。

AI 语音的独立托盘图标与 `Talk to AI (Ctrl+Alt+Space)` / `Quit CLT assistant voice` 菜单在 v2.5.0 默认 Rust 伴侣中已移除：`Ctrl+Alt+Space` 全局热键仍由隐藏的语音热键窗口注册，HUD 的 AI 按钮继续通过带 token 的 `clt-ai` WebSocket 触发同一语音回合。legacy Node/PowerShell 回退的 `ai/assistant-voice.ps1` 仍保留自己的托盘图标和菜单（仅手动回退时出现）。

窗口使用与 Web 三端相同的 SHIPBOARD 视觉语言（见 [11](11-shipboard-theme.md)）：近黑底 `#05090f`、深板 `#08141d`、青色仪表 `#77d3e1`、绛红识别色 `#d65a63`、琥珀警示 `#f0bf57`、正常绿 `#6adfa9`。这是**原生 Win32/GDI 自绘**，不引入 WebView、Electron、Python 或额外运行时；字体使用系统自带的 Bahnschrift、Consolas 与 Microsoft YaHei UI，不使用远程资源。

窗口类 `CltCompanionCenter` 具有 `WS_EX_APPWINDOW`，所以打开时会在任务栏显示，标题和图标均与托盘一致。托盘宿主本身是 `WS_EX_TOOLWINDOW` 的隐藏窗口，不出现在任务栏；语音热键窗口也是隐藏窗口，不占用任务栏或托盘。

## 7. 权限、限制与已知边界

- **UAC 仍然存在**：完整模式仍要读取 CPU 温度、事件日志、媒体键和进程结束能力，所以双击 exe/快捷方式/`03` 的 `--tray` 入口仍请求管理员权限。托盘化、品牌图标、原生窗口、单进程与 GUI 子系统都不降低权限；登录自启动默认关闭，只有用户在托盘菜单显式确认启用 `Auto-start at logon` 计划任务后才会注册。首次 UAC 后，同进程内的服务重启不再重新请求管理员权限。
- **未签名**：本仓库的 release 构建没有 Authenticode 证书。Windows 可能显示“未知发布者”；若 SmartScreen 因下载来源/声誉弹出提示，本应用不会绕过它。请只从你信任的本地构建或本仓库的发布来源获取。
- **安装位置与 Lower Integrity**：安装脚本把 release 复制到 `%LOCALAPPDATA%\CLT-ORBITAL\bin\`。如果直接运行带 Low Mandatory Level 标签的工作区产物，Windows 可能以 Low Integrity 运行它，`Shell_NotifyIcon` 会失败（错误 5）。GUI 验证在未标记的临时目录运行 Medium Integrity 副本，与安装版环境一致。
- **项目根提示**：`project-root.txt` 或 `CLT_PROJECT_ROOT` 必须指向实际项目目录；项目移动后重新运行 `npm run rust:install`。提示文件只用于定位本地 `ai/` 资源与 token，不授予额外权限；不放心的用户可以直接设置 `CLT_PROJECT_ROOT` 启动。
- **快捷方式**：运行 `npm run rust:install` 时为当前 Windows 用户创建桌面 `CLT ORBITAL.lnk`、开始菜单 `CLT ORBITAL.lnk` 与开始菜单 `Uninstall CLT ORBITAL.lnk`，并把卸载脚本复制到 `%LOCALAPPDATA%\CLT-ORBITAL\uninstall.ps1`。`CLT_SKIP_SHORTCUT=1` 可跳过创建；`CLT_SHORTCUT_DIR` / `CLT_START_MENU_DIR` 可覆盖目录。快捷方式本身不是管理员入口，双击后仍由 exe 请求 UAC；卸载脚本不会删除项目目录、WE 项目、`.clt-process-token` 或 `%APPDATA%` 用户配置（除非显式 `-Purge`）。
- **单进程取舍**：服务与 UI 共用进程地址空间；`ServiceHandle::start` 的端口就绪等待和重启/停止的可取消设计用于保证常开场景；服务线程发生 panic 时 UI 仍可保持并显示 `OFFLINE`，但进程级崩溃会同时影响界面与采集。
- **自绘文本与辅助功能**：七个操作按钮（v3.0.0）是标准 Win32 `BUTTON` 控件，可由鼠标或 Win32 自动化点击触发；获得焦点时按钮自身响应空格键。本窗口未实现对话框式的 Tab 遍历（消息循环未使用 `IsDialogMessage`）；品牌头、状态值和说明文字是 GDI 自绘，不会作为独立控件暴露给 UI Automation/屏幕阅读器。
- **DPI**：进程声明 System DPI Awareness，窗口尺寸、字体和按钮按系统 DPI 缩放。本次实机验证在 100%（96 DPI，2560×1440）完成；更高 DPI 与多显示器混合缩放仍需在目标机人工确认。
- **主题**：窗口固定使用 OXIDE 舰系深色配色，不跟随 HUD 当前主题/皮肤切换。
- **AI 控制台仍是网页**：Companion Center 是状态与操作中心，不承载聊天/语音设置；完整聊天和语音配置继续在 `http://127.0.0.1:<aiPort>/` 的本地 AI 控制台完成。
- **令牌**：`Copy Shared Token` 会把真实凭据写入系统剪贴板，这是用户明确点击的操作；分享截图或把内容粘贴到聊天前请确认不包含 token。面板和日志不显示 token 明文。

## 8. 环境变量与自动化测试钩子

以下环境变量用于端口/日志隔离、项目定位与诊断；标有“仅 debug”的测试钩子在 release 中被忽略，端口/日志/项目提示变量在 release 中也可用于自定义部署：

| 环境变量 | 作用 |
|---|---|
| `CLT_PROJECT_ROOT` | 项目根显式覆盖（仍需通过 `ai/admin.html` + `ai/admin.js` 校验） |
| `CLT_COMPANION_PORT` / `CLT_AI_PORT` | 测试或部署端口隔离（默认 17890/17891） |
| `CLT_LOG_DIR` | 把日志写入测试/自定义目录，避免轮转用户日志 |
| `CLT_LAUNCHER_TEST_MUTEX` | debug：使用独立单实例互斥量 |
| `CLT_LAUNCHER_SKIP_ELEVATION` | debug：跳过 UAC 自提升 |
| `CLT_LAUNCHER_TEST_SHOW_CENTER` | debug：启动时自动显示 Companion Center |
| `CLT_COMPANION_VERBOSE=1` | 服务线程写 debug 级别 tracing 日志 |
| `CLT_ACTIONS_CONFIG` / `--actions-config` | v3.0.0：`actions.json` 动作/规则配置路径（默认 `%APPDATA%\CLT-ORBITAL\actions.json`） |
| `CLT_UI_CONFIG` | v3.0.0：Mini HUD/界面偏好路径（默认 `%LOCALAPPDATA%\CLT-ORBITAL\ui.json`） |
| `CLT_SKIP_SHORTCUT=1` / `CLT_SHORTCUT_DIR` / `CLT_START_MENU_DIR` | 仅安装器：跳过或覆盖桌面/开始菜单快捷方式目录 |
| `CLT_SKIP_SHORTCUT` | 仅安装器：`1` 跳过桌面快捷方式创建 |
| `CLT_SHORTCUT_DIR` | 仅安装器：覆盖桌面目录（测试/无桌面环境） |

release 启动会自动显示 Companion Center；debug 构建只有在设置 `CLT_LAUNCHER_TEST_SHOW_CENTER=1` 时才自动显示。`--tray` 的托盘/服务单进程行为与普通服务参数互斥的 CLI 校验保持不变。

## 9. 升级与验证

升级步骤：

1. 先退出旧 `CLT Companion` 托盘（`Quit CLT Companion`），不要在旧进程仍在运行时重复启动；
2. 运行 `npm run rust:build`（需要 Windows SDK `rc.exe`）与 `npm run rust:install`，确认输出 `clt-backend 3.0.0`、hint、桌面/开始菜单快捷方式与卸载脚本；
3. 直接双击桌面 `CLT ORBITAL` 快捷方式或已安装 exe，允许 UAC，确认只出现一个 `clt-backend.exe`、一枚品牌托盘图标与显示 v3.0.0、7 个按钮的 Companion Center；
4. 在 Wallpaper Engine 中重新打开/应用项目并不需要重做 `project.json`（本版不改 WE 属性），但要同步构建后的 `wallpaper/` 静态资源以保持版本一致。

验证记录（v3.0.0）：Rust 单元测试 **153 通过 / 15 ignored**（新增 actions 7、Bridge 动作 API/聊天 2、ui_prefs 2、autostart 1、update 2；保留 v2.6.0 的启动分流 3 项、hint 1 项、v2.5.0 的服务生命周期 1 项与 v2.4.0 的 GDI/ICO 守卫），集成 `companion_wire` 1 项、`native_runtime` 3 项通过；Node 单元 96/96、AI 37/37、主 E2E 21/21、AI E2E 2/2；最终 `npm run verify` 的完整日志、安装版大小、PE 属性与本机 WE 同步结果见 [07](07-verification.md) 的 v3.0.0 小节。

本机 GUI 验证（v3.0.0）使用 **zero-argument** 启动 Medium Integrity debug 副本，cwd/`LOCALAPPDATA`/`APPDATA`/`CLT_UI_CONFIG`/`CLT_ACTIONS_CONFIG` 均指向隔离临时目录，仅 exe 同目录有 `project-root.txt`；在已有正式伴侣运行时使用独立端口/互斥量，不触碰旧 PID 或其窗口。**34 项检查通过**：no-arg 打开 Companion Center 与 tray host、hint 定位、单一测试进程持有两个端口、`/api/assistant` 可达、（无基线时）语音就绪/热键已注册、动作 API 启用且 `nativeConfirmation=true`（非 dry-run）、**真实原生确认框出现并点击“否”后动作取消且审计 source/kind/cancelled 正确**、7 个按钮（含动作中心/迷你 HUD）与动作按钮启用、Mini HUD 的 `CltMiniHud` 类/380×92/顶层+穿透+分层+工具窗样式、显示/隐藏与 `miniHud` 偏好持久化、关闭只隐藏、Mini HUD 在主窗口隐藏与服务离线时仍按偏好显示、托盘左键重开、点击“重启服务”约 0.2–0.4 秒内完成并保持 PID（最终复跑 439 ms）、端口冲突 OFFLINE/恢复、退出后测试进程/端口/Mini HUD 全部清理。release 另行验证：PE 子系统为 GUI（2）、FileVersion/ProductVersion 3.0.0、安装版 6,828,032 bytes、`--version`/`--help`/`--once` 通过管道、`--check-update` 显式访问 GitHub Releases API（当前仓库尚无已发布 Release，输出“未找到”并退出 0）、桌面/开始菜单/卸载快捷方式与卸载脚本、旧 2.6.0 进程仍在运行时安装器改名替换稳定路径且旧 PID 全程未被结束。正式 release 的 UAC 同意框、真实鼠标托盘点击、真实登录计划任务与高 DPI/多显示器观感仍需按 [09 §7](09-rust-backend-migration.md#7-仍需人工或环境相关确认的项目) 与 [14](14-native-hud-and-desktop.md) 人工确认。
