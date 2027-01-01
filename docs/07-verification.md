# 07 · 验证报告

日期：2027-01-01（Asia/Shanghai；v3.0.0 最终运行与机器可读结果为 UTC 2027-01-01T09:00:36Z，v2.6.0 历史运行与机器可读结果为 UTC 2027-01-01T05:13Z，v2.5.0 历史记录为 04:43Z，v2.4.0 历史记录为 03:14Z，v2.3.0 历史记录为 02:32Z，v2.2.0 历史记录为 2026-12-31T13:52Z，v2.1.0 历史记录为 13:07Z，v2.0.0 历史记录为 12:2xZ，v1.11.0 历史记录为 10:xxZ）
环境：Windows 11 Pro 10.0.26300 · Node v26.15.1 · npm 11.21.3 · Chromium（Playwright 缓存 1228，headless）· 2560×1440、1920×1080、3440×1440、1080×1920、1280×720 视口；Studio 额外检查 1366×768、1200×800；AI 控制台自动化视口为 1440×960，另用同一 Chromium 探针检查 1180、1080、760、390 宽度的三栏/两栏/单列布局。

> **最新版本为 v3.0.0：** Rust 伴侣在遥测/HUD/AI/语音之上新增原生动作层（10 类白名单动作、原生 Windows 确认默认“否”、dry-run、JSONL 审计、`actions.json` 自动化规则与 AI/语音本地命令路由）、同一进程的可选原生 **Mini HUD**（380×92，置顶/鼠标穿透/全屏隐藏/可拖动）、7 按钮 Companion Center、桌面/开始菜单 `CLT ORBITAL` 与开始菜单卸载脚本、托盘登录自启动选项和显式 `--check-update`。`npm run verify` 一次完整运行、退出码 **0**：Node 单元 96/96、AI 37/37、主 E2E 21/21、AI E2E 2/2；Rust 单元 153 通过 / 15 ignored、wire 1 + native 3 通过；已安装 release 的 AI/HUD 2/2 与 WE/Studio 21/21 全部通过。v2.6.0 的独立 GUI 入口与更早能力保持不变；WE 属性、HUD/AI 数据面与回环/token/Origin 边界不变。下面「v3.0.0 验证结果」是最新结果，v2.6.0 及更早记录保留为历史基线。动作与自动化见 [13](13-native-actions.md)，Mini HUD/桌面化见 [14](14-native-hud-and-desktop.md)。

> **v2.6.0 历史说明：** 正式入口改为**独立 Windows GUI 可执行文件**：release 构建使用 `windows_subsystem = "windows"`（PE subsystem 2），直接双击 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe` 或桌面 **`CLT ORBITAL`** 快捷方式（无参数）即请求 UAC、显示 Companion Center、注册唯一一枚品牌托盘图标并启动同进程本地服务；`03` 仅保留兼容。安装器写入 exe 同目录与 `%LOCALAPPDATA%\CLT-ORBITAL\project-root.txt` 并创建桌面快捷方式；`--version`/`--help`/`--once` 通过管道/重定向或父控制台继续可用。v2.5.0 的单进程/单托盘与同 PID 重启服务、v2.4.0 的界面/图标与更早能力保持不变；本版不改变 WE 属性、HUD、AI 数据面或采集权限边界。「v2.6.0 验证结果」保留为历史基线；v2.5.0 及更早记录亦为历史。入口与限制见 [12](12-companion-ui.md)，迁移说明见 [09](09-rust-backend-migration.md)。

## v3.0.0 验证结果（最新）

最终完整验收命令：

```powershell
npm run verify
```

`npm run verify` 在 **2027-01-01** 一次完整运行、退出码 **0**；等价链为 `build → test:unit → test:ai → test:e2e → test:e2e:ai → rust:verify`，其中 `rust:verify = rust:check → rust:test → rust:build → rust:install → rust:e2e`。完整日志：[`verify-v3.0.0.log`](../tests/e2e/artifacts/verify-v3.0.0.log)（**78,892 bytes**、520 行；本机 16:53:50–17:00:36 Asia/Shanghai）。安装版 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe` 为 **6,828,032 bytes**，SHA-256 `727e28dea8f380e94da07c05e22596e3f042cf153f15b745caba641deec71afd`。

| 验证项 | 结果 | 本机实测 |
|---|---|---|
| Node/legacy 单元测试 `test:unit` | **96/96 通过** | README/docs 本地链接、截图目标与版本单一来源守卫全部通过（L150/L152） |
| Node/legacy AI 测试 `test:ai` | **37/37 通过** | legacy `/api/actions` 新增诚实应答后全部通过（L199/L201） |
| Node/legacy 主 E2E `test:e2e` | **21/21 通过** | 08:56:55 UTC 最后一步 `Shipboard themes` 通过，退出码 0（L237） |
| Node/legacy AI E2E `test:e2e:ai` | **2/2 通过** | 08:57:14–08:57:27 UTC；AI 控制台与 HUD 集成均通过（L243–L247） |
| Rust 单元/集成测试 `rust:test` | **单元 153 通过 / 0 失败 / 15 ignored；wire 1 + native 3 通过** | 新增 `actions::tests` 7、Bridge 动作 API/聊天 2、`ui_prefs` 2、`autostart` 1、`update` 2；日志 L441/L448/L457 |
| Rust 发布构建/安装 `rust:build` / `rust:install` | **通过** | 安装 **6,828,032 bytes** 到 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`，`--version` 报告 **`clt-backend 3.0.0`**；创建桌面/开始菜单 `CLT ORBITAL.lnk`、开始菜单 `Uninstall CLT ORBITAL.lnk` 并复制 `uninstall.ps1`（L468–L474） |
| **Rust 浏览器 E2E `rust:e2e`** | **AI/HUD 2/2；WE/Studio 21/21** | 已安装 v3.0.0 release：AI 08:58:07–08:58:21 UTC（L485–L489）；主 E2E 09:00:35 UTC 通过（L518），Companion daemon、Realtime 64 live/offline、Network observatory、Shipboard themes 全部通过 |
| 全链 `npm run verify` | **退出码 0** | Node/legacy 与已安装 Rust release 全绿 |

机器可读结果（最终写入 Rust 运行结果）：

- [`docs/e2e-results.json`](e2e-results.json)：根记录时间 `2027-01-01T09:00:36.251Z`，Rust 主 E2E 21 步全部 `ok:true`。
- [`docs/ai-e2e-results.json`](ai-e2e-results.json)：根记录时间 `2027-01-01T08:58:21.137Z`，Rust AI/HUD 2 步全部 `ok:true`。
- Node/legacy 的 21/21 与 2/2 保留在 `verify-v3.0.0.log` 的 **L237 / L247**；Rust AI E2E 2/2 在 **L485–L489**，Rust 主 E2E 21/21 在 **L518**。

最终 verify 之后没有再修改源码，只更新了文档、截图归档与验证措辞；随后重新同步本机 WE 静态资源（13/13）、执行安装版 CLI 复核（例如 `--once` 输出合法 live JSON）并再次运行 `npm run test:unit`（**96/96 通过**，含 README/docs 本地链接与截图目标守卫）和 `npx tsc --noEmit`（退出码 0）；复核日志：[`unit-v3.0.0-final.log`](../tests/e2e/artifacts/unit-v3.0.0-final.log)。

### v3.0.0 验证细节

- **原生动作与自动化（Rust 单元 + Bridge/AI E2E）**：新增 **14 项 Rust 单元测试**（actions 7、Bridge 2、ui_prefs 2、autostart 1、update 2）。覆盖默认 `actions.json` 创建、严格中英文命令解析与问题文本放行、白名单/未知字段/带凭据 URL 拒绝、确认取消后不执行且写入 `cancelled` 审计、dry-run 接受但不调用真实系统、损坏配置保留上次有效值、`forMs` 持续与 `cooldownMs` 冷却、`processRunning` 与缺失指标。Bridge 测试覆盖 `/api/actions*` 的 token 门禁、dry-run 实际执行与审计、未知字段 400、未知脚本白名单拒绝、`/api/chat` 的“请帮我静音”在没有任何厂商模型配置时仍返回合法本地 NDJSON（`provider=local`, `model=actions`）并记录审计与状态、`/api/actions/reload`，以及未启用动作时如实返回 `enabled:false` / `run` 403。
- **Rust AI E2E 的动作中心（dry-run）**：已安装 release 以 `--allow-actions` 与 `--dry-run-controls` 运行。解锁 AI 控制台后点击“动作中心”，面板显示 `DRY RUN` 标记、`actions.json` 配置路径、白名单应用“记事本”、停用示例规则“CPU 持续高于 85%”与命令示例“把音量调到 35”；点击“静音”后通知显示“演练模式”，审计出现“静音/演练”，`GET /api/actions` 断言 `dryRun=true`、`nativeConfirmation=false`，最新审计 `kind=setMute, ok=true, dryRun=true, cancelled=false`；按 Escape 关闭面板。截图 `ai-12-actions-console.png`（1440×960，255,089 bytes）即此步骤产物。legacy Node Bridge 的 `GET /api/actions` 现诚实返回 `{ok:true, enabled:false, unsupported:true}`，控制台显示“不支持 Rust 动作引擎”且不再产生浏览器 404 console error；它不会伪造动作成功。
- **本机真实原生确认框 + 34 项 GUI 检查（全部通过）**：使用 Medium Integrity debug 副本、零参数、隔离的 27990/27991 端口、独立互斥量、临时 `LOCALAPPDATA`/`APPDATA`/`CLT_UI_CONFIG`/`CLT_ACTIONS_CONFIG`；此时用户先前启动的正式 v2.6.0 伴侣（PID 17692）仍在运行，测试只在基线进程数上增加 1 个自身进程，并按 **PID** 查找自己的窗口，不触碰旧伴侣的 PID/窗口/端口。检查包括：无参数打开 Companion Center 与 tray host、hint 定位、测试进程单独持有 27990/27991、`/api/assistant` 可达、动作 API `enabled=true/nativeConfirmation=true/dryRun=false`、**真实原生确认框**（在一个后台作业里 POST `setMute`，观察到标题为“CLT // ORBITAL — 确认本地动作”的 `#32770` 窗口，点击“否”；返回 `ok=false, cancelled=true`，审计 `source=console, kind=setMute, cancelled=true`）、7 个按钮（“打开 AI 控制台 / 复制共享令牌 / 打开日志 / 重启服务 / 退出伴侣 / 动作中心 / 迷你 HUD”）、Mini HUD 窗口类 `CltMiniHud`、扩展样式 `0x80800A8`（topmost/layered/transparent/toolwindow/noactivate）、380×92 尺寸、显示/隐藏点击与 `ui.json` 的 `miniHud` 持久化、关闭主窗仅隐藏、Mini HUD 在主窗隐藏与服务离线时保留、托盘左键消息重开、点击“重启服务”约 **439 ms** 后仍为同一 PID（进程总数保持基线+1）、外部占用端口时进入 OFFLINE 且“打开 AI 控制台”按钮禁用、释放端口后重启恢复、点击“退出伴侣”后测试进程以退出码 0 结束、端口释放、Mini HUD 窗口销毁、进程总数回到基线。日志关键行见 [docs/12](12-companion-ui.md)、[docs/14](14-native-hud-and-desktop.md)。
- **Release GUI 子系统、CLI 与显式更新检查（本机实测）**：安装版（及 `rust/target/release/clt-backend.exe`）PE subsystem = **2 (GUI)**，FileVersion/ProductVersion = **3.0.0**，ProductName `CLT // ORBITAL Companion`。通过 Node 管道实测：`--version` 退出码 0、stdout 为 `clt-backend 3.0.0`；`--help` 退出码 0 并列出 `--allow-actions`、`--actions-config`、`--check-update` 与既有参数；`--once` 退出码 0、stderr 为空、stdout 14,801 bytes 为合法 JSON（`source=live`，含 16 线程 `cpuCoreLoads`、CPU/内存读数与 40 个进程、`network`/`activeWindow` 字段）；`--check-update` 退出码 0，实际访问 GitHub Releases API 后输出“No published GitHub release was found for GuguguBear/clt-orbital-companion.”与发布页 URL（当前仓库尚无已发布 Release，这是真实状态；该命令不下载、不执行任何内容）。
- **安装器、桌面应用化与运行中旧版的安全升级**：`npm run rust:install` 退出码 0，安装 **6,828,032 bytes**、`--version` 为 `clt-backend 3.0.0`，创建 `C:\Users\chuts\Desktop\CLT ORBITAL.lnk`、`C:\Users\chuts\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\CLT ORBITAL.lnk`、`…\Programs\Uninstall CLT ORBITAL.lnk`，复制 `uninstall.ps1`（1,893 bytes）与两层 `project-root.txt`。本机实测：当旧 v2.6.0 伴侣（PID 17692，16:22:04 启动）仍占用已安装 exe 时，安装器先把旧文件重命名为 `clt-backend.old-20270101084556867.exe`（6,569,984 bytes，仍被旧进程锁定），再把新版本写到稳定的 `clt-backend.exe` 路径；**旧 PID 17692 全程未被结束**，直到最终 verify 结束仍在运行。卸载脚本为纯 ASCII，PowerShell 语法检查通过；本轮没有实际运行删除（避免卸载刚刚安装的 3.0.0），真实 `Uninstall CLT ORBITAL` / `npm run rust:uninstall` 与 `-Purge` 行为需按 [14](14-native-hud-and-desktop.md) 手工验收。
- **环境相关限制（未自动化，需人工确认）**：release 首次启动的 UAC 同意框、真实鼠标点击托盘菜单项、真实登录后的 `CLT ORBITAL Companion` 计划任务、`--check-update` 有更新时的分支、高 DPI/多显示器混合缩放下的 Mini HUD 与全屏隐藏判定、真实全屏游戏的观感、挂载在多显示器上的 Mini HUD 位置夹取，以及真实卸载路径。计划任务默认关闭，本轮未创建该任务。GUI 自动化对原生确认框只点击了“否”（证明不会执行），未点击“是”以免改变本机音量/静音；音量、媒体键、电源计划、打开 URL/设置、锁屏与脚本动作的真实副作用属于手工验收范围（dry-run 路径已在自动化中覆盖）。
- **截图**：**59 张归档截图**（v3.0.0）。54 张从本轮最终 **Rust E2E** 产物复制（原有 53 张映射 + 新增 `ai-12-actions-console.png` → `actions-console.png`；所有 54 张 SHA-256 与产物一致）；`architecture-gallery.png`（2008×1024，11 张新架构原图按 4/4/3 居中排版；缩略图 482×271，行距 343）与 `neural-core-closeup.png`（1100×1100，从新 `neural-core-detail.png` 中心裁切）由本轮产物重新合成；另外 3 张为 v3.0.0 原生窗口实拍且刷新时保持未动：`companion-center.png`（736×575，38,969 bytes）、`companion-center-offline.png`（736×575，37,799 bytes）、`companion-mini-hud.png`（380×92，4,783 bytes）。`docs/screenshots` 共 59 张 PNG。
- **本机 WE 同步（v3.0.0）**：本版不新增 WE 属性、下拉选项或 token，**未改写 WE `project.json`**（同步前后均为 147,877 bytes、修改时间保持 `2027-01-01 10:32:37`、SHA-256 `9b7d57776046144c6f3ed2193167aa6d19ac8b087ca80c74fb3439446a0f8aad`；仍 80 properties（其中 10 个 combo，并含 `schemecolor` 颜色项）、14 语言区域块 × 113 个 `user_*` token、9 theme options、11 layout options、2 skin options、workshopid `3865674915`、`preview: preview.jpg`、默认 `silver + orbital` + 默认 `slot_preset=telemetry`）。只把本轮构建的 `wallpaper/index.html` 与 `assets/` 复制到本机 WE 项目，**13/13 SHA-256 一致**；`app.js` 676,269 bytes 含 `3.0.0`，`app.css` 132,999 bytes 含 `data-skin="shipboard"`。未重启 Wallpaper Engine。

## v2.6.0 验证结果（历史基线）

> 本小节保留 v2.6.0 的完整记录；v3.0.0 的最新结果见上方小节。

最终完整验收命令：

```powershell
npm run verify
```

`npm run verify` 在 **2027-01-01** 一次完整运行、退出码 **0**；等价链为 `build → test:unit → test:ai → test:e2e → test:e2e:ai → rust:verify`，其中 `rust:verify = rust:check → rust:test → rust:build → rust:install → rust:e2e`。完整日志：[`verify-v2.6.0.log`](../tests/e2e/artifacts/verify-v2.6.0.log)（**75,702 bytes**）。

| 验证项 | 结果 | 本机实测 |
|---|---|---|
| Node/legacy 单元测试 `test:unit` | **96/96 通过** | README/docs 本地链接、截图目标与版本单一来源守卫全部通过 |
| Node/legacy AI 测试 `test:ai` | **37/37 通过** | v2.6.0 入口改动不改变 AI 数据面 |
| Node/legacy 主 E2E `test:e2e` | **21/21 通过** | 05:07:45–05:10:12 UTC；退出码 0（日志 L237） |
| Node/legacy AI E2E `test:e2e:ai` | **2/2 通过** | 05:10:30–05:10:44 UTC（日志 L247） |
| Rust 单元/集成测试 `rust:test` | **单元 139 通过 / 0 失败 / 15 ignored；wire 1 + native 3 通过** | 新增启动模式/CLI 分流 3 项与项目根 hint 校验 1 项；日志 L427/L434/L443 |
| Rust 发布构建/安装 `rust:build` / `rust:install` | **通过** | 安装 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`，**6,569,984 bytes**，`--version` 报告 **`clt-backend 2.6.0`**；创建 `C:\Users\chuts\Desktop\CLT ORBITAL.lnk` 并打印无需 cmd/VBS（L454–L458） |
| **Rust 浏览器 E2E `rust:e2e`** | **AI/HUD 2/2；WE/Studio 21/21** | 已安装的 v2.6.0 release：AI 05:11:13–05:11:17 UTC（L471）；主 E2E 05:11:18–05:13:34 UTC（L500），含 Companion daemon、Realtime 64 live、Network observatory、Shipboard themes 全部通过 |
| 全链 `npm run verify` | **退出码 0** | Node/legacy 与已安装 Rust release 全绿 |

机器可读结果（最终写入 Rust 运行结果）：

- [`docs/e2e-results.json`](e2e-results.json)：根记录时间 `2027-01-01T05:13:35.202Z`，Rust 主 E2E 21 步全部 `ok:true`。
- [`docs/ai-e2e-results.json`](ai-e2e-results.json)：根记录时间 `2027-01-01T05:11:17.988Z`，Rust AI/HUD 2 步全部 `ok:true`。
- Node/legacy 的 21/21 与 2/2 保留在 `verify-v2.6.0.log` 的 **L237 / L247**；Rust 主 E2E 21/21 在 **L500**，Rust AI E2E 2/2 在 **L471**。

最终 verify 之后只更新了文档、截图与验证措辞，并再次运行 `npm run test:unit`（**96/96 通过**，含 README/docs 本地链接与截图目标守卫）和 `npx tsc --noEmit`（退出码 0）；复核日志：[`unit-v2.6.0-final.log`](../tests/e2e/artifacts/unit-v2.6.0-final.log)。

### v2.6.0 验证细节

- **独立 GUI 入口（本机 Medium Integrity GUI 实测，16 项检查全部通过）**：把 debug 副本放在未标记临时目录，**不传任何参数**启动，cwd 为临时目录、`LOCALAPPDATA` 指向没有全局 hint 的临时目录，仅 exe 同目录的 `project-root.txt` 指向项目根，在 27990/27991 端口、独立互斥量与测试日志目录下验证：Companion Center 自动出现（进程 PID 41228，窗口类 `CltCompanionCenter`），隐藏的 `CltCompanionTrayHost` 存在；`127.0.0.1:27990` 与 `127.0.0.1:27991` 都由这同一个 PID 监听，`Win32_Process` 只有 1 个 `clt-backend.exe`；`GET /api/assistant` 返回 `voiceReady=true`、`hotkeyRegistered=true`；窗口五个按钮标签正确，`WM_CLOSE` 后窗口隐藏而进程/端口保留，向宿主发送托盘左键消息后窗口重新显示；点击“重启服务”在约 **226 ms** 内返回，PID 不变、进程数为 1、两个端口重新由同一 PID 监听、AI 控制台按钮恢复可用；用测试线程抢占 27990 后点击“重启服务”，界面进入 `OFFLINE`、`打开 AI 控制台` 按钮禁用、27990 由测试进程持有，并保存离线截图；释放端口后再次点击重启，服务恢复、按钮重新可用；点击“退出伴侣”后进程以退出码 0 结束、端口监听清零、`clt-backend.exe` 数量为 0。离线截图与恢复截图来自真实 Win32 窗口 `PrintWindow`。正式 release 的 UAC 同意框与 Explorer 真实双击体验仍需人工确认（见下方范围说明）。
- **Release GUI 子系统与 CLI 兼容（本机实测）**：`rust/target/release/clt-backend.exe`（以及安装后副本）PE subsystem = **2 (GUI)**；debug 副本仍为 **3 (console)**。release 临时副本用 Node `spawnSync` 管道验证：`--version` 退出码 0、stdout 为 `clt-backend 2.6.0`、stderr 为空；`--help` 退出码 0，包含 “Run without arguments (or with --tray) to open the CLT // ORBITAL Companion tray + Companion Center.”；`--once` 退出码 0、stdout 是合法 JSON（`source=live`、含 CPU 负载读数）、stderr 为空。`FileVersionInfo` 的 FileVersion/ProductVersion 为 **2.6.0**，ProductName `CLT // ORBITAL Companion`，FileDescription `CLT // ORBITAL — Local Companion`；`ExtractIconEx` 找到 **1 枚图标**。另实测：PowerShell 的 `& exe --version | Out-String` 与 `Start-Process -Wait -RedirectStandardOutput` 都能等待并得到版本；直接 `$(& exe --version)` 命令替换因 PowerShell 不等待 GUI 程序而为空，这是 shell 行为，已写入 [12 §3.1](12-companion-ui.md) 与 [rust/README.md](../rust/README.md)。直接附着真实父控制台的场景以代码路径与分流单测覆盖为主；管道/重定向路径已端到端验证。
- **安装器 hint、快捷方式与已安装版本**：`npm run rust:install` 退出码 0，安装后大小 **6,569,984 bytes**、SHA-256 `ce9b86c5b70f9b2fbf0d690358e28052c78b867dfe4cbb6b8099a2d3d6cf13e5`；`%LOCALAPPDATA%\CLT-ORBITAL\bin\project-root.txt` 与 `%LOCALAPPDATA%\CLT-ORBITAL\project-root.txt` 均为 **39 bytes UTF-8**，内容为项目根绝对路径加 CRLF，Node 读取并 `trim()` 后能在项目根找到 `ai/admin.html`；安装版 `icacls` 未发现 Low Mandatory Level。桌面快捷方式路径 `C:\Users\chuts\Desktop\CLT ORBITAL.lnk`（2,193 bytes，WScript.Shell 读取）：TargetPath = `C:\Users\chuts\AppData\Local\CLT-ORBITAL\bin\clt-backend.exe`、WorkingDirectory = `D:\Projects\CLT 全科幻动态桌面`、IconLocation = 已安装 exe,0、Description = `CLT // ORBITAL Companion`。`CLT_SKIP_SHORTCUT=1` 与 `CLT_SHORTCUT_DIR` 已实现但本次未单独动态测试。
- **新增 Rust 单测 4 项**：`main::tests::no_arguments_opens_the_tray_companion`、`main::tests::only_no_arguments_or_exact_tray_skips_console_attach`、`main::tests::diagnostic_flags_still_parse_as_cli_mode`、`launcher::tests::project_root_hint_is_trimmed_and_requires_admin_assets`；覆盖无参数 → `--tray`、仅无参数/精确 `--tray` 跳过控制台附着、CLI 诊断参数仍解析为服务/once 模式，以及 hint 的 `trim`、空文件/缺失文件、项目根必须同时存在 `ai/admin.html` 与 `ai/admin.js`。安装器和窗口路径（包括 `CLT_PROJECT_ROOT`、exe 祖先与用户级 hint）由本机 GUI 测试与安装检查覆盖。
- **保留能力基线**：v2.5.0 的单进程、单托盘、同 PID 重启服务、`1001 companion restarting`、语音 `start_embedded()` 与无独立语音托盘、AI/HUD 数据面在 v2.6.0 的 `rust:e2e` 与 GUI 验证中保持通过；本轮未改动 `service.rs`、`server.rs` 或语音模块，相关 v2.5.0 记录保留在下方历史小节。
- **环境相关发现（非产品缺陷）**：本机项目目录带 `Low Mandatory Level (OI)(CI)(NW)`；直接由工作区启动 EXE 会继承 Low Integrity，`Shell_NotifyIcon` 返回 `ERROR_ACCESS_DENIED (5)`，安装脚本复制到未标记的 `%LOCALAPPDATA%\CLT-ORBITAL\bin` 后正常。GUI 生命周期测试因此使用未标记临时目录的 Medium Integrity debug 副本，并通过 debug-only 的跳过 UAC 钩子与零参数路径运行；release 用管道方式验证 CLI 元数据，不能在本自动化中批准 UAC，因此 release 的真实 UAC 同意、管理员令牌下自动打开窗口与 Explorer 双击/真实桌面托盘点击仍需按 [09 §7](09-rust-backend-migration.md#7-仍需人工或环境相关确认的项目) 人工确认。
- **截图**：**57 张归档截图**：53 张从本轮最终 Rust E2E 产物复制（HUD/Studio/AI 控制台/网络观测站/三舰系等均来自 v2.6.0 构建），`architecture-gallery.png`（2008×1024，4/4/3 居中排版）与 `neural-core-closeup.png`（1100×1100 中心裁切）由本轮原图重新合成，另外 2 张为 Companion Center 的 v2.6.0 原生窗口实拍（在线 `companion-center.png` 37,667 bytes、离线 `companion-center-offline.png` 36,566 bytes，均为 736×575）；抽查的 5 个映射文件与 E2E 产物字节完全一致。
- **本机 WE 同步（v2.6.0）**：本版不新增 WE 属性、下拉选项或 token，**未改写 WE `project.json`**（前后均 147,877 bytes、修改时间保持 `2027-01-01 10:32:37`；仍 80 properties（含 `schemecolor`）、113 token、14 语言、9 theme options、2 skin options、workshopid 3865674915、preview 保留，默认 `silver + orbital`）。只把本轮构建的 `wallpaper/index.html` 与 `assets/` 复制到本机 WE 项目，**13/13 SHA-256 一致**；`app.js` 676,269 B 含 `2.6.0`，`app.css` 132,999 B 含 `data-skin=shipboard`。未重启 Wallpaper Engine。

## v2.5.0 验证结果（历史基线）

> 本小节保留 v2.5.0 的单进程/单托盘与同 PID 重启验证记录。v2.6.0 未改变 `service.rs`/`server.rs`/语音模块，但正式入口已改为**不经过 03 的独立 GUI exe/桌面快捷方式**，安装包大小、GUI 入口与 CLI 行为以上方 v2.6.0 小节为准。

最终完整验收命令：

```powershell
npm run verify
```

`npm run verify` 在 **2027-01-01** 一次完整运行、退出码 **0**；等价链为 `build → test:unit → test:ai → test:e2e → test:e2e:ai → rust:verify`，其中 `rust:verify = rust:check → rust:test → rust:build → rust:install → rust:e2e`。完整日志：[`verify-v2.5.0.log`](../tests/e2e/artifacts/verify-v2.5.0.log)（**74,830 bytes**）。

| 验证项 | 结果 | 本机实测 |
|---|---|---|
| Node/legacy 单元测试 `test:unit` | **96/96 通过** | 新增/更新的文档与截图目标守卫全部通过 |
| Node/legacy AI 测试 `test:ai` | **37/37 通过** | Rust 单进程改造不改变 Node 回退后端 |
| Node/legacy 主 E2E `test:e2e` | **21/21 通过** | 04:36:20–04:38:45 UTC；退出码 0（日志 L237） |
| Node/legacy AI E2E `test:e2e:ai` | **2/2 通过** | 04:39:03–04:39:17 UTC（日志 L247） |
| Rust 单元/集成测试 `rust:test` | **单元 135 通过 / 0 失败 / 15 ignored；wire 1 + native 3 通过** | 新增 `service::tests::in_process_service_starts_stops_and_restarts_on_the_same_port`；日志 L423/L430/L439 |
| Rust 发布构建/安装 `rust:build` / `rust:install` | **通过** | 安装 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`，**6,564,864 bytes**，`--version` 报告 **`clt-backend 2.5.0`**（L453/L454） |
| **Rust 浏览器 E2E `rust:e2e`** | **AI/HUD 2/2；WE/Studio 21/21** | 已安装的 v2.5.0 release：AI 04:40:38–04:40:43 UTC（L467）；主 E2E 04:40:44–04:43:02 UTC（L496），含 Companion daemon、Realtime 64 live、Network observatory、Shipboard themes 全部通过 |
| 全链 `npm run verify` | **退出码 0** | Node/legacy 与已安装 Rust release 全绿 |

机器可读结果（最终写入 Rust 运行结果）：

- [`docs/e2e-results.json`](e2e-results.json)：根记录时间 `2027-01-01T04:43:02.046Z`，Rust 主 E2E 21 步全部 `ok:true`。
- [`docs/ai-e2e-results.json`](ai-e2e-results.json)：根记录时间 `2027-01-01T04:40:43.824Z`，Rust AI/HUD 2 步全部 `ok:true`。
- Node/legacy 的 21/21 与 2/2 保留在 `verify-v2.5.0.log` 的 **L237 / L247**；Rust 主 E2E 21/21 在 **L496**，Rust AI E2E 2/2 在 **L467**。

最终 verify 之后只更新了文档、截图映射与验证措辞，并再次运行 `npm run test:unit`（**96/96 通过**，含 README/docs 本地链接与截图目标守卫）和 `npx tsc --noEmit`（退出码 0）；复核日志：[`unit-v2.5.0-final.log`](../tests/e2e/artifacts/unit-v2.5.0-final.log)。

### v2.5.0 验证细节

- **单进程/单托盘（本机 Medium Integrity GUI 实测）**：使用与 `03` 相同的 `--tray` 代码路径，在未标记临时目录运行 Medium Integrity debug 副本（27990/27991 端口、独立互斥量、测试日志目录）。启动后 `Win32_Process` 只显示一个 `clt-backend.exe`（PID 17168），两个监听 `127.0.0.1:27990` / `127.0.0.1:27991` 都由该 PID 持有；Companion Center 显示 `运行中 · PID 17168（同进程）`、标题“为什么只看到一个进程？”与版本 `v2.5.0`，窗口类仍是 `CltCompanionCenter`，托盘宿主类 `CltCompanionTrayHost` 为同一进程内的隐藏窗口。
- **语音入口与单托盘**：窗口枚举发现隐藏的 `CltAssistantVoiceWindow` 也在同一 PID 中，说明语音热键窗口线程正常运行；`GET /api/assistant` 返回 `voiceReady=true`、`hotkeyRegistered=true`、`voice="edge:zh-CN-XiaoxiaoNeural"`、`listening=false`、`speaking=false`。默认 Rust 路径使用 `VoiceRuntime::start_embedded()`，只启动热键窗口线程，不调用语音的 `add_tray_icon`；伴侣自身只注册一枚品牌托盘图标，因此默认外观是**一个进程、一枚托盘图标**。legacy Node/PowerShell 回退和独立语音诊断的托盘代码仍保留并也优先使用嵌入品牌图标。
- **同进程重启**：点击“重启服务”实测点击耗时约 **215 ms**，进程 PID 保持 17168、进程数仍为 1，两个端口重新由 17168 监听；`companion.log` 追加显示新的 AI Bridge/服务启动行（同一次运行不轮转日志）。测试中有一个保持连接的 `clt-hud` WebSocket 客户端，重启时收到 **`CLOSE 1001 companion restarting`**，证明 Companion WS 的停止分支能与 axum graceful shutdown 一起工作，不会被活动客户端卡住。
- **失败与恢复**：用外部测试进程抢占 27990 端口后点击重启，`ServiceHandle::start` 返回绑定错误；窗口进入 `OFFLINE`、`打开 AI 控制台` 变为 disabled、底栏显示“重启失败，请打开日志查看详情”，进程仍为 1（PID 不变），27990 由测试进程持有、27991 已释放。释放端口后再次点击重启，服务恢复 ONLINE、按钮恢复 enabled、两个端口重新由 17168 监听；`companion.err.log` 无 panic。
- **关闭/托盘重开/退出与日志**：对窗口发送 `WM_CLOSE` 后窗口隐藏，进程、两个端口和版本均保留；向宿主窗口发送托盘左键消息（`WM_LBUTTONUP`）后窗口重新显示。点击“退出伴侣”或发送退出命令后 `clt-backend.exe` 进程数为 0、27990/27991 监听为 0。宿主每次启动会轮转日志，实测 `companion.log.1` 与新的 `companion.log` 同时存在；同一次运行内重启服务追加当前日志，**不**像旧子进程架构那样每次重启都轮转。
- **Rust 生命周期单测**：`service::tests::in_process_service_starts_stops_and_restarts_on_the_same_port` 在测试进程内启动服务线程、等待 localhost 端口可连接、停止并确认端口关闭，再在同一端口启动第二个服务实例并停止。Rust 单元测试因此为 **135 通过**，wire 1 项、native 3 项通过，15 项 live ignored。
- **图标与 EXE 资源（v2.5.0 安装版）**：`ExtractIconEx` 找到 **1 枚图标**；`FileVersionInfo` 的 FileVersion/ProductVersion 为 **2.5.0**，ProductName `CLT // ORBITAL Companion`，FileDescription `CLT // ORBITAL — Local Companion`。PE 仍为 x64 console 子系统（`--tray` 在独占控制台时隐藏，手动 CLI 模式保留控制台）。安装位置 EXE 无 Low Integrity 标签，SHA-256 `77d8fd9e1bc0208b7c9d5f36404d1e2425905e9a5eeb3b653ac226d73d292e7c`。ICO 仍由单测守卫九档方形帧及 16–256 px 覆盖。
- **环境相关发现（非产品缺陷）**：本机项目目录带 `Low Mandatory Level (OI)(CI)(NW)`；直接由工作区启动 EXE 会继承 Low Integrity，`Shell_NotifyIcon` 返回 `ERROR_ACCESS_DENIED (5)`，安装脚本复制到未标记的 `%LOCALAPPDATA%\CLT-ORBITAL\bin` 后正常。GUI 测试因此使用未标记临时目录的 Medium Integrity debug 副本；正式 release 的 UAC 同意框、管理员令牌下的自动打开窗口与真实桌面托盘点击仍需按 [09 §7](09-rust-backend-migration.md#7-仍需人工或环境相关确认的项目) 人工确认。`npm run verify` 的服务模式 E2E 不能替代这一步。
- **验证范围与取舍**：`npm run verify` 的 Rust 浏览器 E2E 运行已安装 release 的服务模式；GUI 单进程/重启/失败恢复/退出由 debug 副本与 Win32 窗口消息实测，自动截图不使用桌面整屏捕获。单进程的取舍是服务与 UI 共享地址空间（服务线程 panic 由 UI 进入 OFFLINE/可重启，进程级崩溃会同时影响界面与采集）；未签名 release 在部分机器可能显示“未知发布者”；高 DPI 与真实桌面托盘点击未在本次 100% DPI 环境验证。
- **截图**：**57 张归档截图**：53 张从本轮最终 Rust E2E 产物复制（HUD/Studio/AI 控制台/网络观测站/三舰系等均为 v2.5.0），`architecture-gallery.png` 与 `neural-core-closeup.png` 由本轮原图重新合成，另外 2 张为 Companion Center 的 v2.5.0 原生窗口实拍（运行/离线失败状态）。
- **本机 WE 同步（v2.5.0）**：本版不新增 WE 属性、下拉选项或 token，**未改写 WE `project.json`**（仍 80 properties（含 `schemecolor`）、113 token、14 语言、9 theme options、2 skin options、workshopid 3865674915、preview 保留，默认 `silver + orbital`）。只把本轮构建的 `wallpaper/index.html` 与 `assets/` 复制到本机 WE 项目，**13/13 SHA-256 一致**；`app.js` 676,269 B 含 `2.5.0`，`app.css` 132,999 B 含 `data-skin=shipboard`。未重启 Wallpaper Engine。

## v2.4.0 验证结果（历史基线）

> v2.4.0 的双进程宿主验证记录如下；其 `重启更换 PID`、两个进程与第二枚 AI 语音托盘图标的行为已在 v2.5.0 中改变，当前版本请以本报告顶部的 v2.6.0 结果为准。

最终完整验收命令：

```powershell
npm run verify
```

`npm run verify` 在 **2027-01-01** 一次完整运行、退出码 **0**；等价链为 `build → test:unit → test:ai → test:e2e → test:e2e:ai → rust:verify`，其中 `rust:verify = rust:check → rust:test → rust:build → rust:install → rust:e2e`。完整日志：[`verify-v2.4.0.log`](../tests/e2e/artifacts/verify-v2.4.0.log)（**75,290 bytes**）。

| 验证项 | 结果 | 本机实测 |
|---|---|---|
| Node/legacy 单元测试 `test:unit` | **96/96 通过** | 文档链接与截图目标守卫在新增 `docs/12-companion-ui.md`、README 新章节和 57 张截图后仍通过 |
| Node/legacy AI 测试 `test:ai` | **37/37 通过** | Rust 界面/图标改动不触及 AI 数据面 |
| Node/legacy 主 E2E `test:e2e` | **21/21 通过** | 03:06:49–03:09:17 UTC；退出码 0（日志 L237） |
| Node/legacy AI E2E `test:e2e:ai` | **2/2 通过** | 03:09:36–03:09:49 UTC（日志 L247） |
| Rust 单元/集成测试 `rust:test` | **单元 134 通过 / 0 失败 / 15 ignored；wire 1 + native 3 通过** | 新增 GDI `COLORREF` 通道顺序测试与 ICO 九尺寸/方形守卫；日志 L423/L430/L439 |
| Rust 发布构建/安装 `rust:build` / `rust:install` | **通过** | 安装 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`，**6,501,376 bytes**，`--version` 报告 **`clt-backend 2.4.0`**（L460/L461） |
| **Rust 浏览器 E2E `rust:e2e`** | **AI/HUD 2/2；WE/Studio 21/21** | 已安装的 v2.4.0 release：AI 03:11:47–03:11:51 UTC（L474）；主 E2E 03:11:52–03:14:13 UTC（L503），含 Companion daemon、Realtime 64 live、Network observatory、Shipboard themes 全部通过 |
| 全链 `npm run verify` | **退出码 0** | Node/legacy 与已安装 Rust release 全绿 |

机器可读结果（最终写入 Rust 运行结果）：

- [`docs/e2e-results.json`](e2e-results.json)：根记录时间 `2027-01-01T03:14:13.996Z`，Rust 主 E2E 21 步全部 `ok:true`。
- [`docs/ai-e2e-results.json`](ai-e2e-results.json)：根记录时间 `2027-01-01T03:11:52.442Z`，Rust AI/HUD 2 步全部 `ok:true`。
- Node/legacy 的 21/21 与 2/2 保留在 `verify-v2.4.0.log` 的 **L237 / L247**；Rust 主 E2E 21/21 在 **L503**，Rust AI E2E 2/2 在 **L474**。

最终 verify 之后只更新了文档、截图映射与图标生成脚本说明，并再次运行 `npm run test:unit`（**96/96 通过**，含 README/docs 本地链接与截图目标守卫）和 `npx tsc --noEmit`（退出码 0）；复核日志：[`unit-v2.4.0-final.log`](../tests/e2e/artifacts/unit-v2.4.0-final.log)。

### v2.4.0 验证细节

- **原生界面（本机 Medium Integrity GUI 实测）**：用与正式入口相同的 `--tray` 代码路径，在 27990/27991 动态端口、独立互斥量、测试日志目录下启动 debug 副本；窗口为 `CltCompanionCenter`（736×575，客户区 720×536，96 DPI），标题 `CLT // ORBITAL — 本地伴侣控制中心`。实拍 [`companion-center.png`](screenshots/companion-center.png)（服务运行中，PID 与 `ws/http` 回环端口可见）和 [`companion-center-offline.png`](screenshots/companion-center-offline.png)（服务停止，`OFFLINE`，AI 控制台按钮禁用）。
- **双进程与端口**：启动器与后台服务均由同一 debug 副本启动，父/子 PID 分别为 `12224 / 36088`（另有最终一轮 `38512 / 39336`、重启后 `42084`）；两个监听只绑定 `127.0.0.1:27990` 与 `127.0.0.1:27991`，服务进程无可见窗口。5 个按钮都是真实 Win32 `BUTTON`（ID 201–205），文本与 UI 一致。
- **交互实测**：停止测试服务后，卡片在下一次 2 秒状态刷新时切到 `OFFLINE`、状态文字提示“重启”，`打开 AI 控制台` 由 enabled 变为 **disabled**，端口释放；点击“重启服务”后新服务 PID 出现、两个端口重新监听、按钮恢复 enabled；点击“退出伴侣”后 ux-test 进程 0、端口 0。`WM_CLOSE` 后窗口隐藏但启动器/服务/端口保留；向宿主窗口发送托盘左键消息（`WM_LBUTTONUP`）后窗口重新可见。
- **图标与 EXE 资源**：`ExtractIconEx` 在安装版 EXE 中找到 **1 枚图标**，`LoadImageW` 从嵌入资源成功加载 16/32/64 px；ICO 文件经单测确认含 16、20、24、32、40、48、64、128、256 九档方形帧。安装版 PE 仍为 x64 console 子系统（子进程使用 `CREATE_NO_WINDOW`，`--tray` 在独占控制台时隐藏），`FileVersionInfo` 显示 FileVersion/ProductVersion **2.4.0**、ProductName `CLT // ORBITAL Companion`、FileDescription `CLT // ORBITAL — Local Companion`。安装位置 EXE 无 Low Integrity 标签，SHA-256 `bbb6240c3a55b44c70f6bd7e24c9fd019266688ee7641a91a054718ff8bdeaa2`。
- **环境相关发现（非产品缺陷）**：本机项目目录带 `Low Mandatory Level (OI)(CI)(NW)`；由工作区直接启动的 EXE 会继承 Low Integrity，`Shell_NotifyIcon` 返回 `ERROR_ACCESS_DENIED (5)`（尝试默认图标同样失败），而同一图标在 Medium Integrity 进程中登记成功。安装脚本刻意复制到未标记的 `%LOCALAPPDATA%\CLT-ORBITAL\bin`；GUI 测试因此使用未标记临时目录中的 debug 副本（与安装版 Medium Integrity 环境一致）。
- **验证范围诚实说明**：`npm run verify` 的 Rust 浏览器 E2E 运行已安装 release 的**服务模式**；正式 release 的 UAC 同意框、管理员令牌下的 `03` 自动打开窗口与真实桌面托盘点击无法在非管理员自动化中替代，仍需按 [09 §7](09-rust-backend-migration.md#7-仍需人工或环境相关确认的项目) 人工确认。窗口状态文字为 GDI 自绘，不暴露为独立 UI Automation 控件；按钮是标准 Win32 按钮（未实现对话框式 Tab 遍历）。高 DPI、多显示器混合缩放未在本次 100% DPI 环境验证；未签名 release 在部分机器可能显示“未知发布者”。
- **截图**：**57 张归档截图**：53 张从本轮最终 Rust E2E 产物复制（含 v2.4.0 版本号的 HUD/Studio/AI 控制台/网络观测站/三舰系截图），`architecture-gallery.png` 与 `neural-core-closeup.png` 从本轮原图重新合成，另有 2 张原生 Companion Center 实拍（运行/离线）。未把测试中间产物或旧版 v2.3.0 HUD 截图继续作为当前截图。
- **本机 WE 同步（v2.4.0）**：本版不新增 WE 属性、下拉选项或 token，**未改写 WE `project.json`**（仍 80 properties（含 `schemecolor`）、113 token、14 语言、9 theme options、2 skin options、workshopid 3865674915、preview 保留，默认 `silver + orbital`）。仅把本轮构建的 `wallpaper/index.html` 与 `assets/` 复制到本机 WE 项目，**13/13 SHA-256 一致**；`app.js` 676,269 B 含 `2.4.0`，`app.css` 132,999 B 含 `data-skin=shipboard`。未重启 Wallpaper Engine 或旧 Node 伴侣；旧伴侣验证期间仍在 17890/17891 监听，未被触碰。

## v2.3.0 验证结果（历史基线）

最终完整验收命令：

```powershell
npm run verify
```

`npm run verify` 在 **2027-01-01** 一次完整运行、退出码 **0**；等价链为 `build → test:unit → test:ai → test:e2e → test:e2e:ai → rust:verify`，其中 `rust:verify = rust:check → rust:test → rust:build → rust:install → rust:e2e`。完整日志：[`verify-v2.3.0.log`](../tests/e2e/artifacts/verify-v2.3.0.log)（**73,892 bytes**）。

| 验证项 | 结果 | 本机实测 |
|---|---|---|
| Node/legacy 单元测试 `test:unit` | **96/96 通过** | 新增 `tests/unit/shipboard.test.ts` 5 项：三舰系与色板唯一性、对比度阈值、`skin`/舰系配置与 WE 往返及旧配置回退、WE 标签与全部翻译、HUD/Studio 作用域与 AI 控制台令牌镜像；`typography.test.ts` 同时检查 4 份样式表 |
| Node/legacy AI 测试 `test:ai` | **37/37 通过** | 控制台后端与 provider 测试未受主题影响 |
| Node/legacy 主 E2E `test:e2e` | **21/21 通过** | 02:26:06–02:28:42 UTC；新增 `Shipboard themes…` 步骤 11.861 s；Node legacy 下观测站审计按钮如实锁定 |
| Node/legacy AI E2E `test:e2e:ai` | **2/2 通过** | 02:29:00–02:29:14 UTC；新增 AI 控制台默认 OXIDE、三舰系切换与 localStorage 持久化断言 |
| Rust 测试 `rust:test` | **单元 132 通过 / 0 失败 / 15 ignored；集成 1 + 3 通过** | 主题为前端展示层，Rust 主体回归通过 |
| Rust 发布构建/安装 `rust:build` / `rust:install` | **通过** | 安装 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`，**6,405,120 bytes**，`--version` 报告 **`clt-backend 2.3.0`** |
| **Rust 浏览器 E2E `rust:e2e`** | **AI/HUD 2/2；WE/Studio 21/21** | 已安装的 v2.3.0 release：AI 02:29:40–02:29:53 UTC；主 E2E 02:29:54–02:32:17 UTC；`Shipboard themes…` 步骤 8.739 s，三舰系 HUD/观测站/Studio 全部通过 |
| 全链 `npm run verify` | **退出码 0** | Node/legacy 与已安装 Rust release 全绿 |

机器可读结果（最终写入 Rust 运行结果）：

- [`docs/e2e-results.json`](e2e-results.json)：根记录时间 `2027-01-01T02:32:17.892Z`，Rust 主 E2E 21 步全部 `ok:true`。
- [`docs/ai-e2e-results.json`](ai-e2e-results.json)：根记录时间 `2027-01-01T02:29:54.409Z`，Rust AI/HUD 2 步全部 `ok:true`。
- Node/legacy 的 21/21 与 2/2 保留在 `verify-v2.3.0.log` 的 **L237 / L247**；Rust 主 E2E 21/21 在 L489。

### v2.3.0 验证细节

- **HUD 三舰系**：E2E 分别设置 `skin=shipboard` 与 `theme=oxide/harbour/drift`，断言 `data-skin`/`data-variant`、`--clt-accent` 仪表色（`#77d3e1` / `#8fd3ff` / `#d8b36c`）、`--clt-sb-identity` 识别色（`#7a2832` / `#1d4e75` / `#8a4f1e`）、面板标题带渐变与至少 6 块面板仍渲染；随后切回 `silver + orbital` 验证经典银白未回归。截图 `33-shipboard-oxide.png`、`34-shipboard-harbour.png`、`35-shipboard-drift.png`。
- **网络观测站**：在 OXIDE 皮肤下验证 3 个标签页与舰系卡片弹层；Rust dry-run 返回 3 个 provider 与 3 条质量采样并显示 `DRY RUN: 测试数据`；Node legacy 的审计按钮保持禁用。截图 `36-shipboard-network.png`。
- **Studio**：默认 chrome 为 OXIDE；顶栏选择器切换 HARBOUR（`#8fd3ff`）、DRIFT（`#d8b36c`）、ORBITAL（`#9bcfeb`）后再回 OXIDE，断言 `data-skin`/`data-variant`/localStorage；外观页点击 SHIPBOARD 皮肤卡与 OXIDE 舰系卡后，live preview iframe 的 `.clt-root` 变为 `data-skin=shipboard`/`data-variant=oxide`；截图 `37-studio-shipboard.png`。9 张主题卡与 2 张皮肤卡渲染，11 张架构卡与旧测试继续通过。
- **AI 控制台**：Node 与 Rust 两个后端各运行一次 AI E2E；断言初始 `data-skin=shipboard`/`data-variant=oxide`/`--bg:#05090f`、HARBOUR `#030b14`、DRIFT `#0b0907`、ORBITAL `#030506`，localStorage `clt.ai.skin` 同步，1440px 无横向溢出；截图 `ai-10-console-harbour.png`、`ai-11-console-drift.png`。
- **测试稳定性加固（非产品行为）**：进程检查 E2E 改为优先选择在 live + display 快照中都存在且启动最久/常用（explorer.exe / Wallpaper Engine.exe / node.exe）的稳定进程作为 dry-run 目标，避免选中的瞬时 top-CPU 进程退出时取消按钮合法消失；产品逻辑未改，最终 Node 与 Rust 两轮均通过。
- **本机包体**：`wallpaper/` 14 个文件，合计 **1,094,803 bytes（约 1.04 MiB）**；`assets/app.js` **676,269 B**（约 660 KiB）；`assets/app.css` **132,999 B**（约 130 KiB，含 SHIPBOARD 皮肤）；`project.json` **140,557 B**；Studio `assets/app.js` 587,670 B、`assets/app.css` 66,435 B。
- **截图**：**55 张归档截图已刷新为 v2.3.0**：53 张从本轮最终 E2E 产物复制（新增 `shipboard-oxide/harbour/drift.png`、`shipboard-network.png`、`studio-shipboard.png`、`ai-console-harbour.png`、`ai-console-drift.png`），`architecture-gallery.png` 与 `neural-core-closeup.png` 由本轮原图重新合成。此前 46 张继续按原映射刷新。
- **WE 项目合并与同步（v2.3.0）**：用 `scripts/merge-we-project.mjs` 把新版 `project.json` 合入本机 WE 项目并保留旧文件备份；合并后 **80 properties（含 WE 自管 schemecolor）**、14 个本地化区域块、**113 个 `user_*` token**、`theme` 9 个选项（含 oxide/harbour/drift）、`skin` 2 个选项、11 个 layout options、`slot_preset` 4 项、`workshopid=3865674915`、`preview.jpg` 保留，默认仍 `theme=silver`、`skin=orbital`。`wallpaper/index.html` 与 `assets/` 共 **13/13 SHA-256 一致**（app.js 含 2.3.0 与 `--clt-sb-*`，app.css 含 `data-skin=shipboard` 规则）；未重启 Wallpaper Engine 或旧伴侣。
- **启用方式**：HUD 默认仍是经典 ORBITAL + silver；在 WE 侧栏选择「界面皮肤 = SHIPBOARD」与「配色主题 = OXIDE/HARBOUR/DRIFT」（或在 Studio 外观页点舰系卡片）即可。Studio 与 AI 控制台默认已为 OXIDE，可分别从顶栏「界面」下拉切换或回到 ORBITAL。

## v2.2.0 验证结果（历史基线）

最终完整验收命令：

```powershell
npm run verify
```

`npm run verify` 在 **2026-12-31** 一次完整运行、退出码 **0**；等价链为 `build → test:unit → test:ai → test:e2e → test:e2e:ai → rust:verify`，其中 `rust:verify = rust:check → rust:test → rust:build → rust:install → rust:e2e`。完整日志：[`verify-v2.2.0.log`](../tests/e2e/artifacts/verify-v2.2.0.log)（72,496 bytes）。

| 验证项 | 结果 | 本机实测 |
|---|---|---|
| Node/legacy 单元测试 `test:unit` | **91/91 通过** | 新增 `tests/unit/netAudit.test.ts`（结果清洗边界、proxy/env/tunnel/hosting/多出口/DNS ASN/路由源差异迹象、NextTrace 与质量结果裁剪、错误码映射） |
| Node/legacy AI 测试 `test:ai` | **37/37 通过** | 未受网络观测站影响 |
| Node/legacy 主 E2E `test:e2e` | **20/20 通过** | 13:46:40–13:49:00 UTC；新增的节点网络观测站步骤 5.842 s，Node legacy 下断言新标签锁定且不伪造 |
| Node/legacy AI E2E `test:e2e:ai` | **2/2 通过** | 13:49:18–13:49:32 UTC |
| Rust 编译 `rust:check` | **通过，无警告** | workspace check |
| Rust 测试 `rust:test` | **单元 132 通过 / 0 失败 / 15 ignored；集成测试 1 + 3 通过 / 0 失败** | 新增 `net_audit::tests`（6）与 `nexttrace::tests`（4）：provider 解析、DNS 报文、目标校验、NextTrace JSON/纳秒 RTT/Geo/停止原因/注入拒绝/DRY RUN |
| Rust 发布构建/安装 `rust:build` / `rust:install` | **通过** | `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`，6,405,120 bytes，`--version` 报告 `clt-backend 2.2.0` |
| **Rust 浏览器 E2E `rust:e2e`** | **AI/HUD 2/2 通过；WE/Studio 20/20 通过** | 直接用已安装的 v2.2.0 release：AI 13:49:58–13:50:12 UTC；主 E2E 13:50:13–13:52:25 UTC。网络观测站步骤 2.905 s：3 个 dry-run provider、DNS 出站、3 个质量采样目标、NextTrace 状态与 4 个 hop，DRY RUN 标记可见 |
| 全链 `npm run verify` | **退出码 0** | Node/legacy 与已安装 Rust release 均全绿 |

机器可读结果（最终写入 Rust 运行结果）：

- [`docs/e2e-results.json`](e2e-results.json)：根记录时间 `2026-12-31T13:52:25.696Z`，Rust 主 E2E 20 步全部 `ok:true`。
- [`docs/ai-e2e-results.json`](ai-e2e-results.json)：根记录时间 `2026-12-31T13:50:13.013Z`，Rust AI/HUD 2 步全部 `ok:true`。
- Node/legacy 的 20/20 与 2/2 保留在 `verify-v2.2.0.log` 的 L231 / L241。

### v2.2.0 新功能验证细节

- **Rust 单元测试**：`net_audit`：ipwho/ip.sb/ipip 三种响应解析与坏响应拒绝、DNS A 报文构造/解析与校验、目标校验拒绝空白/斜杠/选项注入、私网 DNS 过滤；`nexttrace`：按 TTL 聚合多条响应、纳秒 RTT→毫秒、丢包、Geo/ASN、`StopReason`、`TraceMapUrl` 不入契约、`bad-target` 与 DRY RUN 文档地址。Rust 单元总数由 122 增至 132。
- **前端单元测试**：`tests/unit/netAudit.test.ts` 5 项；结果清洗截断 8 providers/6 DNS/10 adapters/64 hops、proxy/tunnel/hosting/多出口/DNS ASN/路由差异信号、DNS 匹配与不匹配、错误码映射。总计 91 项。
- **浏览器 E2E（Node legacy）**：新标签页 `EXIT AUDIT` / `ROUTE` 被锁定；`audit-run` 按钮 disabled，文案要求 v2.2+ Rust；不发起新动作、不显示伪造数据。
- **浏览器 E2E（Rust dry-run）**：`net-audit` 返回 3 个 provider（3/3 ok）、DNS 出站条目、`dryRun=true`；`net-quality` 返回网关/公网/自定义 3 个样本；`nexttrace-status` 返回 `NextTrace dry-run`，`nexttrace-trace` 返回 4 个跳点、`destination_reached`；DOM 中 `DRY RUN` 标记、provider 卡片、signals、quality 卡片和 hop 行全部渲染。
- **真实网络手工 live 诊断（不在自动 verify 中，使用已安装的 2.2.0 release + 用户自行下载的 NextTrace v1.7.7；下载物只放 tests/e2e/artifacts，未进入产品）**：
  - 出口：ipwho.is / ip.sb 返回同一 IPv6 Cloudflare 出口，ipip.net 返回 IPv4 出口；三者均成功（3/3）；ASN `AS13335`、组织 Cloudflare、ipwho 分类为 `hosting`。
  - 本机：默认网卡 Realtek Ethernet、IPv4 `10.10.10.9`、网关 `10.10.10.254`；Windows 适配器枚举发现 `CloudflareWARP`（Cloudflare WARP Interface Tunnel，tunnel=true）；路由源 IPv4 `172.16.0.2`、IPv6 `2606:4700:cf1:1000::1`；DNS `127.0.2.2`/`127.0.2.3`；两个 DNS 的 whoami 解析器出口 IPv4 均为公网 Cloudflare 地址，经 ipwho 分类 AS13335 / Cloudflare HK。
  - 页面信号：隧道适配器、多出口差异、hosting、路由源与主网卡不同、DNS 与出口同 ASN；未出现“VPN 已确认”式结论，只显示本地证据与第三方分类。
  - 线路质量（10 次 ICMP，安装后的 Medium Integrity release）：网关 10/10、平均 0 ms；`223.5.5.5` 10/10、平均 3.3 ms、抖动 0.9 ms；自定义 `1.1.1.1` 10/10、平均 1.7 ms、抖动 1.2 ms；公网/自定义的路由源均为 `172.16.0.2`。结果与 WARP 路径一致；UI 明确提示“若加速器只接管指定进程/端口，本探测可能不经过加速隧道”。
  - NextTrace v1.7.7：状态 `available=true`；追踪 `1.1.1.1` 返回 2 跳，TTL1 超时，TTL2 `1.1.1.1` 2/2、平均 1.61 ms，`destination_reached`（未开启 GeoIP，因此无 ASN/地理位置字段）。
  - 真实 UI 截图保存于 `tests/e2e/artifacts/net-live-audit.png` / `net-live-route.png`（含真实出口 IP，不归档到公开 docs 截图；docs 使用 DRY RUN 截图）。
  - 备注：在带 Low Integrity 标签的工作区直接运行 debug 构建时，Windows ICMP API 返回超时（与既有 Low Integrity 平台限制一致）；复制到 `%LOCALAPPDATA%` 的安装版/Medium Integrity 运行时同一代码得到上述 0% 丢包结果。
- **截图**：**48 张归档截图已刷新为 v2.2.0**：46 张从本轮 v2.2.0 E2E 产物复制（含新增 `network-observatory.png` 对应 `31-network-observatory.png`、`nexttrace-route.png` 对应 `32-nexttrace-route.png`；它们显示 DRY RUN 数据），`architecture-gallery.png` 与 `neural-core-closeup.png` 按既有脚本由本轮原图重新生成。旧 46 张保持原映射。
- **本机 WE 同步（v2.2.0）**：v2.2.0 不新增 WE 属性、下拉选项或本地化 token（仍为 79 properties（含 schemecolor）、14 localization、107 token、11 layout options、`slot_preset` 4 项、workshopid 3865674915、preview.jpg 保留），因此不改写 WE `project.json`；仅把本轮构建的 `wallpaper/index.html` 与 `assets/` 共 13 个文件同步到本机项目并逐个 SHA-256 一致；`assets/app.js` 含 2.2.0 与 `net_signal_route_mismatch`。未重启 Wallpaper Engine 或旧伴侣。

## v2.1.0 验证结果（历史基线）

最终完整验收命令：

```powershell
npm run verify
```

`npm run verify` 在 **2026-12-31** 一次完整运行、退出码 **0**；等价链为 `build → test:unit → test:ai → test:e2e → test:e2e:ai → rust:verify`，其中 `rust:verify = rust:check → rust:test → rust:build → rust:install → rust:e2e`。完整日志：[`verify-v2.1.0.log`](../tests/e2e/artifacts/verify-v2.1.0.log)（69,946 bytes）。

| 验证项 | 结果 | 本机实测 |
|---|---|---|
| Node/legacy 单元测试 `test:unit` | **86/86 通过** | 新增 6 项 64 路全实时矩阵测试（唯一数据源/标签/短标签、14+16+34、无预留、Schema 与协议边界、强制 64 槽/关闭模拟、自定义 JSON 覆盖语义、Studio 完整预设）；WE token 107、版本 2.1.0 与文档链接守卫通过 |
| Node/legacy AI 测试 `test:ai` | **37/37 通过** | 厂商协议、AI 配置/流式聊天/助手/STT 契约；未受 64 路遥测字段影响 |
| Node/legacy 主 E2E `test:e2e` | **19/19 通过** | Playwright，13:02:14–13:04:28 UTC；包含新的 realtime64 离线（4.0 s）与在线（14.0 s）两步 |
| Node/legacy AI E2E `test:e2e:ai` | **2/2 通过** | Playwright，13:04:46–13:04:59 UTC |
| Rust 编译 `rust:check` | **通过，无警告** | workspace check |
| Rust 测试 `rust:test` | **单元 122 通过 / 0 失败 / 15 ignored；集成测试 1 + 3 通过 / 0 失败** | `assistant.rs` 的旧快照 fixture 通过 `#[serde(default)]` 兼容 `cpuCoreLoads`；新增字段与 Top 40 未破坏原有协议/遥测测试 |
| Rust 发布构建/安装 `rust:build` / `rust:install` | **通过** | `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`，6,209,536 bytes，`--version` 报告 `clt-backend 2.1.0` |
| **Rust 浏览器 E2E `rust:e2e`** | **AI/HUD 2/2 通过；WE/Studio 19/19 通过** | 直接用**已安装的 v2.1.0 release 可执行文件**运行 `tests/e2e/ai.mjs`（13:05:26–13:05:30 UTC）与 `tests/e2e/run.mjs`（13:05:31–13:07:35 UTC）；realtime64 离线 3.8 s、在线 9.2 s 均通过 |
| 全链 `npm run verify` | **退出码 0** | Node/legacy 与 Rust 默认后台均全绿 |

机器可读结果（覆盖为 Rust 运行结果）：

- [`docs/e2e-results.json`](e2e-results.json)：根记录时间 `2026-12-31T13:07:35.977Z`，Rust 主 E2E 19 步全部 `ok:true`。
- [`docs/ai-e2e-results.json`](ai-e2e-results.json)：根记录时间 `2026-12-31T13:05:30.962Z`，Rust AI/HUD 2 步全部 `ok:true`。
- Node/legacy 的 19/19 与 2/2 保留在 `verify-v2.1.0.log` 第 225/235 行；由于 Rust E2E 最后执行，JSON 文件最终写入 Rust 结果。

### v2.1.0 新功能（64 路全实时矩阵）验证细节

- **单元测试（`tests/unit/realtime.test.ts`）**：`realtime64Slots()` 恰好 64 槽：14 个系统指标（不含可能为空的温度/电池）+ 16 个逻辑核心 + 34 个进程排名；id、label、short 与 `slotSourceIdentity` 各 64 个唯一值；无 `bucket`/`process`/`reserve` 源；flowTarget 均指向本包槽位或 `core`。`validateSlots` 接受 `coreIndex` 1–64、`processRank` 1–40 并拒绝缺失/0/越界/非整数；无关字段被剥离。`mapWeProperties` 在 `slot_preset=realtime64` 时强制 `slotCount=64` 与 `fallbackSimulation=false`（即使输入 `slot_count=24`、`simulation_fallback=true`），其它预设保持原行为；自定义 `slots_json` 只覆盖绑定，仍固定 64 槽且严格无模拟，不足时补 `reserve`。协议 `cpuCoreLoads` 过滤非有限值、截断 64 并钳制 0–100。
- **离线 E2E（Node 与 Rust 两种后端）**：页面先运行默认模拟并确认存在 `origin=sim` 事件；随后设置 `slot_preset=realtime64`、`slot_count=24`、`simulation_fallback=true`、`companion_enabled=false`、`show_media=false`（关闭浏览器 shim 的演示媒体面板，使截图只含真实或缺失数据）。断言 64 槽、14/16/34、唯一的 id/label/short/`sourceType:sourceKey`、无 reserve；`badge=feedBadge=offline`、顶栏「无遥测 · 等待伴侣」、来源徽标「无遥测源」、DOM 无 SIM；全部槽位 `--`、快照无 `cpuCoreLoads`/进程行、`origin=sim` 事件清零；左侧遥测面板 CPU 大数字/说明、GPU/内存/磁盘副标题与数值、三枚小芯片（无任何数字）、右侧网络速率均为 `--`（物理内存等不能残留平滑中的旧模拟值）；打开网络详情弹窗后，RX/TX、延迟/抖动/丢包/链路速率/利用率/连接数、适配器/IP/网关/DNS、TCP 各状态、UDP、会话流量、包速率、错误/丢包、端口计数与链路质量均为 `--` 或纯标签（不含占位 0），Esc 可关闭；等待 2.6 s 后仍全部 `--` 且零模拟事件，帧计数仍在增长。保存 `30-realtime-64-offline.png`。
- **在线 E2E（Node 与 Rust 两种后端）**：启动新的测试伴侣（token 鉴权），设置 realtime64 并连接（同样隐藏浏览器 shim 演示媒体）。断言 live 模式、`source=live`、`badge=feedBadge=live`、64 槽无重复且全启用、无 `--`/`OFF`/`未运行`；宿主 16 线程 → `cpuCoreLoads` 长度 16，16 个 core 槽逐项等于最新快照值（`toFixed(1)%` 与紧凑取整）；伴侣输出 40 个进程，前 34 个 PID 互不相同，34 个 rank 槽逐项等于按 CPU 降序的进程值；0 个模拟事件、DOM 无 SIM、0 渲染错误。等待 2.6 s 拿到更新的宿主快照（时间戳前进、无 4 s 以上陈旧）后再次逐项验证。保存 `29-realtime-64-live.png`。杀掉测试伴侣后 `liveMode=false`，全部通道变为 `--`，badge/feedBadge=offline，零模拟事件，等待 2.6 s 仍保持；Node 端断连到离线约 4.14 s，Rust 端约 4.14 s（含 2.5 s 重连宽限，严格模式不进入模拟）。
- **截图**：**46 张归档截图已刷新为 v2.1.0**：42 张原有截图从本轮 v2.1.0 E2E 产物复制，新增 `realtime-64-live.png`（`29-realtime-64-live.png`）与 `realtime-64-offline.png`（`30-realtime-64-offline.png`），`architecture-gallery.png` 由本轮 11 张 2560×1440 架构原图按 4×3 网格重新合成（2008×1024，图片 478×269），`neural-core-closeup.png` 从本轮 `neural-core-detail.png` 中心裁出 1100×1100。
- **本机 WE 同步（v2.1.0）**：v2.1.0 新增 `slot_preset` 的 `realtime64` 选项与 `user_slot_preset_opt_3` token，因此运行了合并脚本更新本机 `project.json`。先创建完整 zip 备份 `D:\Projects\CLT-ORBITAL-backups\we-clt-integration-before-v2.1.0-20261231-205505.zip`（967,839 bytes）；合并脚本另在项目目录生成 `project.json.bak-20261231125505`。合并后本机项目为 **79 properties（含 WE 写入的 `schemecolor`）、14 localization、107 token、11 个布局选项、`slot_preset` 4 个选项**，`workshopid=3865674915`、`preview.jpg` 与 WE 其他字段保留。随后把本轮构建的 `wallpaper/index.html` 与 `assets/` 共 13 个文件同步到本机项目并逐个 SHA-256 比对一致；`assets/app.js` 含 2.1.0 与 `realtime64`。本次**没有重启 Wallpaper Engine 或旧 CLT Companion**；运行中的 WE 项目需重新打开/应用才能加载新资源，旧进程不会热加载新版本。

## v2.0.0 验证结果（历史基线）

最终完整验收命令：

```powershell
npm run verify
```

`npm run verify` 在 **2026-12-31** 一次完整运行、退出码 **0**；等价链为 `build → test:unit → test:ai → test:e2e → test:e2e:ai → rust:verify`，其中 `rust:verify = rust:check → rust:test → rust:build → rust:install → rust:e2e`。完整日志：[`verify-v2.0.0.log`](../tests/e2e/artifacts/verify-v2.0.0.log)（69,956 bytes）。

| 验证项 | 结果 | 本机实测 |
|---|---|---|
| Node/legacy 单元测试 `test:unit` | **80/80 通过** | API 契约、HUD/协议/渲染/Studio/隐私/版本与文档链接守卫等；03 静态检查现断言纯 VBS 调用已安装 Rust 启动器、不再调用 PowerShell/Node |
| Node/legacy AI 测试 `test:ai` | **37/37 通过** | 厂商协议、AI 配置/流式聊天/助手/STT 契约；保留作回退对照 |
| Node/legacy 主 E2E `test:e2e` | **17/17 通过** | Playwright，12:21–12:23 UTC |
| Node/legacy AI E2E `test:e2e:ai` | **2/2 通过** | Playwright；12:23 UTC |
| Rust 编译 `rust:check` | **通过，无警告** | workspace check |
| Rust 测试 `rust:test` | **单元 122 通过 / 0 失败 / 15 ignored；集成测试 1 + 3 通过 / 0 失败** | 真实二进制 wire 测试、`--once`、父进程看门狗、00/UI 参数校验；ignored 均为需要真实麦克风/音频/网络/权限的 `#[ignore]` live 诊断，不计失败 |
| Rust 发布构建/安装 `rust:build` / `rust:install` | **通过** | `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`，6,206,976 bytes，`--version` 报告 `clt-backend 2.0.0` |
| **Rust 浏览器 E2E `rust:e2e`** | **AI/HUD 2/2 通过；WE/Studio 17/17 通过** | 直接用**已安装的 v2.0.0 release 可执行文件**运行现有 `tests/e2e/ai.mjs` 与 `tests/e2e/run.mjs`；AI 12:24–12:25 UTC、主 E2E 12:25–12:27 UTC |
| 全链 `npm run verify` | **退出码 0** | Node/legacy 与 Rust 默认后台均全绿 |

机器可读结果（覆盖为 Rust 运行结果）：

- [`docs/e2e-results.json`](e2e-results.json)：根记录时间 `2026-12-31T12:26:53.921Z`，Rust 主 E2E 17 步全部 `ok:true`，末尾显式 `[rust-e2e] all native-backend browser suites passed.`。
- [`docs/ai-e2e-results.json`](ai-e2e-results.json)：根记录时间 `2026-12-31T12:24:56.379Z`，Rust AI/HUD 2 步全部 `ok:true`。
- 同一次运行的 Node/legacy E2E 结果也保留在 `verify-v2.0.0.log` 第 192–226 行（17/17 与 2/2）；由于 Rust E2E 最后执行，JSON 文件最终写入 Rust 结果。

### v2.0.0 迁移期间补充的 Windows live 诊断

这些诊断不属于默认 `npm run verify`；它们记录的是迁移期间在本机的实测证据，未覆盖的部分在下面明确标出：

- **Win32 Event Log**：直接调用 `EvtQuery`/`EvtRender`/`EvtFormatMessage` 的真实 probe 成功；System 与 Application 各读取最新 16 条记录并完成 16/16 消息格式化，启动基线等于各自最新 RecordId；原生 monitor 在不带 `--local-events-test` 的临时端口后台中报告 `Windows event log: live ... logs=2`，未查询 Security。
- **Windows Toast**：默认（Low Integrity）工作区测试对话中 `GetAccessStatus()` 返回 Denied；把同一构建复制到用户目录、以 Medium Integrity 启动后，live 基线成功（`Windows notifications: live (new toasts only) ignored=83`）。**新到 Toast 在启动后被实时读取为事件**未在自动化里额外制造通知，能力通告/基线/拒绝路径已验证。
- **原生语音**：独立的 live 诊断实际打开/播放过设备（受试内容无敏感信息）：SAPI summary 为 `zh-CN`、`1` 个识别器、`2` 个合成语音；本机 SAPI 合成 174,826 bytes WAV 并经 rodio 播放结束；Edge 朗读合成返回 48,384 bytes MP3、解码并播放成功；SAPI 对合成测试短句产生了真实识别事件（准确度有限且如实记录）；默认麦克风静默/云端录音路径返回诚实的 `no-match`/`no-speech`。这些 live 诊断不计入默认测试的通过数。
- **热键/托盘**：本机 `Ctrl+Alt+Space` 已被其他程序占用，`RegisterHotKey` 返回 1409；因此本机实测 `hotkeyRegistered=false`，托盘/HUD AI 入口仍可用。迁移环境的工作区 exe 还受 Low Integrity 影响，`Shell_NotifyIconW` 返回 Win32 error 5；复制到 `%LOCALAPPDATA%` 后托盘登记成功，且语音已把“仅托盘不可用”降级为继续运行（HUD/热键仍可用）。最终安装的 v2.0.0 release 另在临时 18890/18891 端口复测：`/api/assistant` 返回 `voiceReady=true`、`sttReady=true`、`edgeTtsAvailable=true`，日志无托盘登记警告。
- **原生启动器**：用仅存在于 debug 构建的 `CLT_LAUNCHER_SKIP_ELEVATION` 测试开关（release 不响应）在隔离互斥量与临时 18790/18791 端口做生命周期 smoke：启动器启动→子后台 AI Bridge `/api/status` 200、`voiceReady=true`、通知/事件日志源就绪→第二个启动器因单实例退出→终止父启动器后子后台被 watchdog 停止。**真实 UAC 同意与托盘菜单点击没有被自动化替代**。
- **AMD CPU 温度**：本机存在 AMD Ryzen Master CLI，`amd_temp` 的 Authenticode+AMD 签发者验证成功，解析器测试通过（含范围限制与格式对齐）；非管理员会话中未直接执行需要提升权限的 CLI，因此没有把 live 温度数值作为自动验证结论。

### v2.0.0 仍未自动化 / 需人工确认

1. 真实 03 启动时的 UAC 同意与桌面高完整性进程；托盘五项菜单的实际点击（`Open AI Console`、`Copy Shared Token`、`Open Logs Folder`、`Restart Companion`、`Quit CLT Companion`）以及从旧 Node 托盘升级切换流程。清单位于 [09 §7](09-rust-backend-migration.md#7-仍需人工或环境相关确认的项目)。
2. 真实人类语音下的 SAPI 中文准确率、云端 STT 实际账户/接口权限与准确率、真实麦克风权限拒绝路径；Edge 网络真实失败时的回退/冷却（单元与 mock 已覆盖，live 失败路径未强制制造）。
3. 真实新到 Toast 的即时事件链路、真实 WE 编辑器/桌面壁纸应用（延续原有自动化环境限制）。
4. 以管理员实际读取 AMD CPU 温度数值与 GPU 温度（后者在旧版与新版中均为 `null`）。

截图：**44 张归档截图已刷新为 v2.0.0**。42 张从本轮 v2.0.0 E2E 产物复制（AI 6 张、WE/Studio 36 张），`architecture-gallery.png` 由本轮 11 张 2560×1440 架构原图按 4×3 网格重新合成（2008×1024，图片 478×269），`neural-core-closeup.png` 从本轮 `neural-core-detail.png` 中心裁出 1100×1100；内容与上一版一致，仅版本字样与实时采样时间随本轮更新。

## v1.11.0 的复现命令（历史）

```powershell
npm install
npm run verify        # = build → test:unit → test:ai → test:e2e → test:e2e:ai
```

- `npm run build`：由 `src/shared/weProperties.ts` 生成 `project.json` 与 `schema/hud-config.schema.json`，构建 `wallpaper/` 与 `studio/`。
- `npm run test:unit`：80 个测试全部通过（0 失败）。
- `npm run test:ai`：37 项 AI Bridge/厂商适配器/桌面助手/运行时加固测试全部通过（0 失败；本机 mock，无真实厂商 API/Key）。
- `npm run test:e2e`：17 大步全部通过（Playwright，约 117 秒）。
- `npm run test:e2e:ai`：2 步 AI 集成 E2E 全部通过（真实伴侣 + AI Bridge + mock 厂商；Windows 上以 `--assistant` 启动并等待真实语音 helper 就绪；约 22 秒；临时 `CLT_AI_DATA_DIR`）。
- 机器可读结果：[`docs/e2e-results.json`](e2e-results.json)（主 E2E，根记录时间 `2026-12-31T10:58:06.702Z`）与 [`docs/ai-e2e-results.json`](ai-e2e-results.json)（AI 集成 E2E，`2026-12-31T10:58:29.654Z`）；本机浏览器路径已从结果中省略。每次测试同时写入 `tests/e2e/artifacts/`，本轮完整输出在 [`verify-v1.11.0.log`](../tests/e2e/artifacts/verify-v1.11.0.log)（32,514 bytes，退出码 0）。

> 环境说明：自动化主机未安装 Wallpaper Engine 本体。E2E 通过注入**假 WE 原生 API（不加载 shim）**验证了与 WE 的契约（顶层监听注册、属性/通用属性/媒体/暂停），并在真实 Chromium 中验证了 `file://` 离线加载、rAF 冻结与 FPS 节流。真实 WE 编辑器/桌面验收步骤见 [03 §9](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤)。

## v1.11.0 的 `npm run verify` 结果（历史）

| 步骤 | 时间（2026-12-31，UTC） | 结果 |
|---|---|---|
| 静态产物自检（仅相对路径、无自动外部资源请求、无 CDN、本地字体/固定文件名；仅允许 W3C 命名空间、模拟样例与支持链接的惰性字符串） | 10:56:09 | PASS |
| 离线 `file://` 运行时（音频 + 媒体 + 模拟遥测 + 离屏缓存；实时 shim 频谱触发 `spawnedAudio`、局部 `audioPeak` 与核心 `audioBreath`；无伴侣时媒体控制按钮禁用） | 10:56:16 | PASS |
| **神经连接与光丝**：`coreConnections=24`、`basalTrunks=12`、`coreContactGapPx=0`；环境自发信号；合成 critical 通知发出双脉冲，经 `notify → im → core` 级联，核心反馈提升；6 路 critical 并发时多个冲动/节点/树突同时点亮并生成截图 `neural-core-detail.png` | 10:56:21 | PASS |
| **逐帧平滑**：1000ms UI 节流下数值/表计/媒体进度仍在该快照间隙变化；CPU/网络示波器按帧重绘且轨迹移动 | 10:56:24 | PASS |
| 扇区 hover + 抽屉下钻（已读/复制/全部已读/静音/定位/关闭）；进程详情弹窗（模拟下字段、复制 PID、结束禁用、Esc 关闭）；网络诊断弹窗（示波器/KPI/链路信息/评分/TCP 状态/端口/五类探测按钮锁定与 Esc 关闭） | 10:56:31 | PASS |
| DND / 隐蔽 / 核心点击 / 黑名单清除 / 关键词打码 / 三档脱敏 | 10:56:36 | PASS |
| 全部 WE 属性实时生效（自定义主题 36 槽位/字体/模块/聚合/JSON 规则告警/无效 JSON 降级） | 10:56:41 | PASS |
| **11 套界面架构主题**：逐一切换 `layout_theme`；`clt-root[data-arch]`、六面板可见、2560×1440 无内容溢出、核心在屏内、11 个几何签名互不相同、11 张架构归档截图；`spine` 架构下 DND 按钮仍可点击；全部 11 套在 1920×1080 下也无面板溢出；新增 `fiber`：玻璃面板/徽记、纤维与珠链缓存、真实 critical 事件径向脉冲、抽屉 TRACE 四段拓扑与规则命中，以及切回 `orbital` 后关闭 | 10:57:02 | PASS |
| 原生 WE API 路径（无 shim、6 监听注册、媒体、真实暂停零 rAF、`ja/de/ru` 标记实时切换、未支持语言回退 English） | 10:57:09 | PASS |
| FPS 上限 20 / 性能档 eco 30 / static 15；static 下主画布与示波器均按需绘制 | 10:57:14 | PASS |
| 响应式 1920×1080、3440×1440、1080×1920、DPR=2 CSS 像素画布；所有测试布局侧栏不裁切；宿主面板 9 字段完整可见且无裁切 | 10:57:25 | PASS |
| **字号下限/多语言专项**：英文 + 64 槽位 + 0.8 缩放 + 抽屉 + 1.25 缩放侧栏；12 种语言在 1920×1080 逐一切换且 5 条信号行/6 面板齐全、侧栏与文档无溢出、所有可见文字 ≥12px；以 `ja-JP` 冷启动验证浏览器语言检测与新截图；Studio 1200×800 五个页面与 1:1 预览 | 10:57:36 | PASS |
| Preset Studio 加载（实时预览、5 个 Tab、无外网请求、无原生弹窗） | 10:57:37 | PASS |
| Studio 槽位拖拽（指标→槽位卡片、微信→扇区图、重排、检查器、预览同步） | 10:57:41 | PASS |
| Studio 外观/隐私/规则构建器（11 张架构卡片、点击「矩阵舱室」同步到预览 `data-arch=bento`、主题、模块、脱敏、关键词 chips、规则新增） | 10:57:49 | PASS |
| Studio 数据（快照、JSON/YAML 导出、内置预设、文件导入、复制、非法导入保护、刷新恢复；「支持作者」两个外链的 exact URL/target/rel 与截图） | 10:57:54 | PASS |
| Companion（错误 token 拒绝、正确 token 实时接管、**通知桶与实时本地事件通道（security）**、**媒体控制能力解锁与六动作 dry-run**、宿主 CPU/GPU/显存断言、**进程详情实时结束流程**、**网络诊断弹窗实时流程**（token 解锁五类探测、网关/HTTP dry-run、最新 4 条结果全部显示且无内层滚动、1366×768 下点击上下翻页到达全部结果、复制摘要、本地地址遮蔽）、恶意 Origin 不获 `process-controls`/`net-probes`、暂停断连、恢复重连、伴侣退出后回退模拟≈2.4 s（本次 2,462 ms）） | 10:58:06 | PASS |
| AI 控制台（token 门禁、密钥掩码不回显、保存 Key 自动刷新、手动刷新/当前模型选择、流式对话/停止、厂商文本安全渲染、标题旁版本号、解锁门与侧栏支持链接的 href/target/rel；Rajdhani/Orbitron/JetBrains Mono 实际加载、1440px 无横向溢出、解锁门与空状态截图；v1.7.0 起的桌面语音状态「语音待命」、语音播报/只读桌面状态开关的 UI 切换与 `/api/assistant` 持久化；v1.8.0 额外断言试听按钮在 helper 就绪后可用、“最近朗读”初始为“尚未朗读”、`edgeTtsAvailable` 依赖探针为 true；确认本地模式隐藏云端字段后，切换为云端并检查“OpenAI 兼容协议不等于支持转写”的提示，再切换为晓伊/明快活泼/云端识别/OpenAI/whisper-e2e-test/中文并逐一验证持久化（不触发麦克风、朗读或试听），1440×960 无横向溢出并保存 `ai-voice-settings.png`；随后在同一本机 mock 上先保存 DeepSeek Base URL 再保存测试 Key（避免访问官方端点），确认当前聊天厂商仍是 OpenAI；将转写厂商切到 DeepSeek 后断言预检 ready、转写模型/语言字段禁用、旧 `whisper-1` 不回显为 DeepSeek 要求、面板提示 `/v1/tools/asr` 与自动语种，并保存 `ai-09-console-deepseek-asr.png`） | 10:58:24 | PASS |
| AI HUD 集成（能力与自定义 aiPort、thinking/answering/done/error/idle、神经视觉冲动增加、stealth 隐藏字幕、字号下限 12px、无 Key/token 泄漏；Windows 真实语音 helper 就绪后 HUD AI 入口显示为 OFF，控制台对话不会误点亮，浏览器 `assistantAvailable/assistantActive` 状态正确） | 10:58:29 | PASS |

单元测试：`tests 80 · suites 0 · pass 80 · fail 0`；AI Bridge：`tests 37 · pass 37 · fail 0`；主 E2E：`17/17 steps passed`；AI 集成 E2E：`2/2 steps passed`。

> 稳定性注记：v1.10.0 交付过程中曾有一次全量运行在既有的 Companion dry-run 结束确认步骤等待 `processPanel === null` 超时 10 秒；当时单独重跑主 E2E 与后续全量验证均通过。本轮（v1.11.0）两次完整 `npm run verify`（新增 DeepSeek UI 检查前后各一次）均一次全绿，未复现该偶发超时；保留记录以便后续观察。

## 截图产物

归档到 `docs/screenshots/`（由 E2E / 采集脚本生成；运行时与 Studio 自身 UI 均为 12px 字号下限版本。Studio 截图中「适应窗口」的预览是等比缩略图，原始字号请见 `studio-1to1-1200.png` 或点击 Studio 的「1:1 原尺寸」）：

> v2.0.0 的截图刷新说明见本页开头的「v2.0.0 验证结果」；以下表格继续说明各截图的画面内容（其中提到的 v1.x 为对应功能首次引入的版本）。

| 文件 | 说明 |
|---|---|
| `wallpaper-2560x1440.png` | 默认银白主题 24 槽位（模拟遥测 + 模拟音频/媒体），2560×1440；内环含突触节点、树突末端微光与音乐驱动的局部亮度/动作电位；无伴侣时媒体控制按钮禁用；宿主信息含系统/处理器/显卡与显存；网络卡片含双通道示波器、延迟/抖动/丢包/速率与网络诊断入口 |
| `architecture-gallery.png` | 11 套界面架构总览（2008×1024）：由下面 11 张 2560×1440 E2E 原图以 478×269 缩略图按 4×3 索引网格重新合成，依次标注 `01 ORBITAL CORE` 到 `11 FIBER FIELD`；用于 README/上架材料快速展示“同样数据、不同结构” |
| `architecture-01-orbital.png` ～ `architecture-11-fiber.png` | 11 套架构的 2560×1440 运行时截图：轨道中枢、舰桥指挥、矩阵舱室、侧舷仪阵、幕场影院、舱盖全息、天穹天桥、双列机架、脊线终端、黑碑终端、纤维光场；每张均保留核心时钟、六个面板与底部状态条，布局几何在 E2E 中逐套验证互不相同 |
| `fiber-field.png` | v1.10.0 纤维光场（`layout_theme=fiber`、余烬配色）的 2560×1440 E2E 截图，来自 `27-fiber-field.png`：圆环增大、两侧玻璃仪舱、纤维束/珠链底图、六个扇区的 critical 合成事件径向脉冲与短数据块。事件为固定 E2E 合成数据，不代表真实通知或用户数据 |
| `fiber-trace.png` | 纤维光场抽屉中的真实信号因果条，来自 `28-fiber-trace.png`：`SOURCE 系统通知 → FILTER ANY → SECTOR 11 通知 → ROUTE 即时消息`，以及命中内置 “关键告警关键词” 规则的芯片（数字为真实 TriggerEngine 累计次数）。截图中的事件为 E2E 合成事件 |
| `hover-highlight.png` | 扇区悬停：高亮条码/标签/关联光丝 + tooltip（读数由叶节点绑定逐帧刷新） |
| `sector-drawer.png` | 点击「通知」扇区打开信息流抽屉，含事件卡片与动作按钮 |
| `stealth-mode.png` | 隐蔽 + 勿扰模式开启后的信息流 |
| `custom-theme-36slots.png` | 自定义暖金/青配色、Orbitron、36 槽位信号包、隐藏左栏、eco 档 |
| `native-we-bridge.png` | 假 WE 原生 API 路径（英文、金色、12 槽位、无 shim、模拟媒体；显示 12px 度数刻度） |
| `audio-neural.png` | v1.11.0 音频-神经耦合的 2560×1440 实机 Chromium 截图（离线 shim 频谱）：可呼吸的感受膜/纤毛、按频段局部唤醒的条码与光丝、正在沿神经链路移动的柔光动作电位，以及由低/中/高频驱动的核心呼吸光；E2E 同时断言 `spawnedAudio > 0`、`audioPeak > 0.1`、`audioBreath > 0.05` |
| `neural-core-detail.png` | v1.11.0 的连接几何与核心细节实机截图：24 条主轴突均贴合核心外环，12 条同时具有通向外侧目标的细侧支与通向核心的基底轴突；核心外圈可见多层游标/卡尺弧/珠点与慢速陀螺环，中央时钟与遥测文字保持清晰。对应 E2E 的 `coreConnections=24`、`basalTrunks=12`、`coreContactGapPx=0` 断言 |
| `neural-core-closeup.png` | 由上一张 2560×1440 实机截图中心裁出的 1100×1100 细节图，便于放大检查轴突终扣与核心多层刻度/珠点；不改动画面内容 |
| `live-companion.png` | E2E 测试伴侣的实时遥测接管；平滑数值/示波器；宿主信息完整显示系统、CPU 型号、GPU 型号与 VRAM、运行时间、架构、核心/线程、内存、IP、账户（隐私字段仍按设置脱敏）；通知与安全事件桶已声明（截图时尚未注入测试事件），信号流来源为「混合」；`controls` 能力解锁媒体面板六个按钮（普通权限下 CPU 温度/频率显示 `--`） |
| `realtime-64-live.png` | v2.1.0「全实时 64 路 · 无模拟」预设的实机在线截图（2560×1440，来自 `29-realtime-64-live.png`）：14 个系统指标 + 16 个逐核负载 + 34 个 CPU 排名进程，全部来自本机测试伴侣的真实快照；64 个槽位 id/标签/短标签/数据源身份全部唯一；顶栏与来源徽标为 live；E2E 逐项比对最新 `cpuCoreLoads` 与 CPU 降序进程排名。图中的本机主机名/进程名为测试时真实读数，不代表其他机器 |
| `realtime-64-offline.png` | 同一预设在无数据源时的截图（来自 `30-realtime-64-offline.png`）：64 个槽位全部显示 `--`，面板来源为「无遥测源」、顶栏为「无遥测 · 等待伴侣」；切换到严格模式时清除所有 `origin=sim` 事件，等待后仍无模拟值或模拟事件 |
| `network-observatory.png` | v2.2.0 网络观测站 EXIT AUDIT 标签页（来自 `31-network-observatory.png`）：出口 IP 多源卡片（ipwho.is / ip.sb / ipip.net）、LOCAL FACTS、PROXY / TUNNEL、DNS EGRESS、观察结论与 10 次线路质量采样。截图为 E2E `--dry-run-controls` 产生的 **DRY RUN 测试数据**（出口/质量/NextTrace 均为夹具；本地适配器/路由/DNS 为测试机真实值），用于展示布局与状态，不代表真实出口或真实网络质量 |
| `nexttrace-route.png` | v2.2.0 ROUTE 标签页（来自 `32-nexttrace-route.png`）：用户自装 NextTrace 的检测状态、目标输入、GeoIP 开关（默认关闭）、4 个跳点的 TTL/节点/丢包/RTT 条与停止原因；截图为 DRY RUN 测试数据，NextTrace 未随项目分发 |
| `process-inspector.png` | 模拟预览进程详情弹窗：内存占用/占比、PID、排名、运行时间、可执行文件、启动时间与采样时间；复制 PID/信息；模拟数据下不伪造路径，结束进程按钮禁用并提示需要已连接且带 token 与 `--allow-process-control` 的伴侣 |
| `network-inspector.png` | 等待 60 s 历史后的模拟网络诊断弹窗：大尺寸双通道吞吐示波器、延迟/抖动/丢包/速率/利用率/连接 KPI、适配器/IPv4/网关/DNS、链路质量评分环、TCP 状态条、累计流量/包速率/错误、端口排行、五类探测按钮（无 token 时禁用）与复制摘要。本图为结果为空且弹窗主体未溢出的状态；v1.5.1 的 4 条结果完整显示、无内层滚动与底部点击翻页在实时网络 E2E 中断言 |
| `neural-response.png` | E2E 注入 1 条 critical 验证通知 + 6 路 critical 并发测试事件后的神经响应（均为合成数据）：多条告警色冲动带彗尾沿光丝运动、突触节点/树突被逐级点亮、核心受击日冕与扩散环增强；可见核心时钟仍清晰。仅用于验证动态效果，不代表真实通知内容 |
| `ai-console.png` | v1.11.0 AI 集成 E2E 的本地 mock 厂商控制台截图（`ai-04-console-after-chat.png`）：与 HUD 同源的黑底银白/冰蓝方角细线面板、轨道背景、本地字体；24 个厂商入口列表、脱敏 Key 状态、来源为环境变量的 Base URL、自动/手动刷新后的模型目录（最新/当前标签）、流式对话与纯文本安全渲染；对话区顶部可见 `DESKTOP VOICE` 状态「语音待命」、`语音播报` 默认开启、`只读桌面状态` 未勾选、`语音设置` 按钮（截图中收起）、`清空语音上下文` 在无历史时禁用；左栏底部可见支持作者链接；模型与端口均为测试数据，不代表真实厂商的当前可用模型或账户配置 |
| `ai-console-gate.png` | v1.11.0 解锁门实机截图（1440×960）：本地轨道标记、同心刻度背景、共享令牌输入、半透明细线面板与支持作者按钮；门禁说明已更新为「语音与上下文」；使用测试令牌与环境，不含真实密钥 |
| `ai-console-empty.png` | v1.11.0 解锁后空状态截图：三栏细线面板、聊天区轨道核心与示例提示词、未选择模型时的禁用发送按钮；`DESKTOP VOICE` 区显示「语音待命」与本机测试时的快捷键提示 `Ctrl+Alt+Space（托盘）· HUD AI`，语音播报默认开、只读桌面状态默认关，并新增可展开「语音设置」入口（截图中收起）；顶栏版本号显示 `v1.11.0` |
| `ai-voice-settings.png` | v1.11.0 语音设置展开截图（1440×960，来自 `ai-08-console-voice-settings.png`）：测试中从默认的晓晓/温暖亲切/本机识别切换为「晓伊 · 活泼明亮（神经语音）」、回答语气「明快活泼」、语音识别「云端识别（更准，上传录音）」、识别语言「中文」、转写厂商 OpenAI、转写模型 `whisper-e2e-test`；同时可见默认开启的「语音播报」、关闭的「只读桌面状态」、测试时被占用的托盘热键提示，v1.8.0 新增的「试听当前音色」按钮与“尚未朗读”状态，以及面板内关于神经语音在线合成/失败回退本机、OpenAI 兼容协议不等于支持 `/audio/transcriptions` 与云端识别上传录音的说明。模型名与端口为测试数据，未触发真实录音、朗读或厂商请求 |
| `ai-deepseek-asr.png` | v1.11.0 DeepSeek 官方 ASR 分支的 AI 控制台截图（1440×960，来自 `ai-09-console-deepseek-asr.png`）：当前聊天厂商仍是 OpenAI（测试 mock），左侧选中 DeepSeek 并保存了本机 mock Base URL 与测试 Key；在「语音设置」切换为「云端识别」并选择 DeepSeek 后，识别语言与转写模型字段禁用，标签/占位显示“DeepSeek 自动检测 / 自动识别，无需模型”，底部说明使用官方 `/v1/tools/asr`；实测 `sttReady=true`。未触发真实录音、未调用真实 DeepSeek；端口/Key 均为测试数据 |
| `ai-hud.png` | 本地 mock 厂商驱动 HUD 进入「回答完成」阶段的截图（`ai-03-hud-done.png`）：舞台底部 AI 字幕浮层（≤3 行回答）、核心外侧 AI 光环、神经光丝视觉活动；顶部显示当前应用版本（本图为 `v2.1.0`）与 **AI OFF** 桌面语音入口（普通控制台对话不会点亮为 ON）；未开启隐蔽模式；截图帧使用了测试厂商与测试对话，不代表真实厂商或真实用户数据 |
| `localization-ja.png` | 以 `ja-JP` 冷启动的 1920×1080 日语截图：浏览器语言自动识别，六个面板与五条信号行均为日语本地化（仍保留 CLT / CPU / GPU / FPS 等品牌与技术缩写），顶栏/底栏显示当前版本 `v2.1.0`；用于 README 的 12 语言支持展示 |
| `studio-support.png` | Preset Studio「数据与发布 → 支持作者」区块：Buy Me a Coffee 与 Ko-fi 两个真实外链（`target="_blank"`、`rel="noopener noreferrer"`），说明完全自愿且不自动加载外部资源；截图为 E2E 实际渲染 |
| `resolution-1920x1080.png` / `resolution-3440x1440.png` / `resolution-1080x1920.png` | 16:9、21:9 超宽、9:16 竖屏；示波器在不同列宽下按 CSS 像素重采样；各布局侧栏滚动高度不超过可视高度 |
| `typography-64-slots-en.png` | 英文界面、64 槽位、0.8 缩放：Canvas 仅显示 64 个编号，侧栏不裁切 |
| `studio-appearance.png` / `studio-slots.png` / `studio-rule-builder.png` / `studio-data.png` | Preset Studio 四个核心界面；外观页顶部为 11 张界面架构卡片（带结构线框缩略图）与独立配色区；`studio-appearance.png` 对应 E2E 的 `11-studio-appearance.png`（外观页顶部，此时预览为默认银白/orbital）；E2E 另外生成 `13-studio-appearance-frost.png`，对应滚动到配色/字体/材质/模块区并切换为霜蓝/Orbitron/bento 后的状态，保存在 artifacts 中；SVG 扇区图按约 1:1 显示并带 12px+ 标注 |
| `studio-1to1-1200.png` | 1200px 窄窗口 Studio：1:1 原尺寸预览（无 transform，可滚动检查字体） |

工作台截图原始文件在 `tests/e2e/artifacts/`（被 `.gitignore` 忽略，不随壁纸发布）。

## 实测关键数据点

- 包体（v1.11.0）：`wallpaper/` 14 个文件，合计 974,447 bytes（约 0.93 MB；`app.js` 590,792 B，含 12 套语言包、音乐-神经耦合、基底轴突、核心细节、网络诊断翻页、HUD 桌面助手入口/`assistantActive` 状态与 `11 纤维光场` 主题分支；`app.css` 106,763 B；`studio/app.js` 521,391 B；`studio/app.css` 53,683 B；`project.json` 131,914 B；`studio/` 共 12 个文件 709,189 B）。`store-preview.png` 为 1024×1024、128 色 PNG、621,394 bytes（<1 MB）。商店预览以 `architecture-08-twinrack.png` 的 1440×1440 中心区域为源，Lanczos 缩放到 1024×1024 后做 128 色 Median Cut 量化（与原预览流程一致），因此展示的是「双列机架」架构的视觉状态。本地 AI 控制台另含 `ai/admin.css` 57,041 B、`ai/admin.html` 21,378 B、`ai/admin.js` 82,012 B，桌面助手另含 `ai/assistant.mjs` 12,931 B、`ai/assistantVoice.mjs` 20,631 B、`ai/assistant-voice.ps1` 21,284 B，启动器运行时依赖检查 `scripts/check-deps.mjs` 3,600 B，以及 `ai/assets/fonts/` 10 个文件 127,238 B（7 个 WOFF2 共 114,040 B、3 份 SIL OFL 许可证 13,198 B）和 `ai/vendor/msedge-tts/` 15 个文件 51,468 B（MIT）；这些资源不进入 `wallpaper/`。
- 属性：生成的 `wallpaper/project.json` 共 78 项 properties 条目；本机 WE 项目经编辑器导入后由编辑器另写入 `schemecolor`，共 79 项。v1.10.0 只在既有 `layout_theme` 的选项中加入 `fiber`；没有新增/重命名/删除 WE 属性，也没有新增或改变任何持久化 WE/HudConfig 字段。58 个输入属性（19 slider、9 combo、3 color、18 bool、9 textinput）、7 组、6 条说明（含 `support_note`）；14 个 WE 语言区域块 × 106 个 `user_*` token 全部本地化。`layout_theme` 为顶层 11 选 1 架构属性，`theme` 保持原配色主题语义不变。v1.11.0 同样不增加 WE 属性、选项或本地化 token，只在可选的 AI Bridge/控制台加入 DeepSeek ASR 路由与界面条件显示。
- **本机 WE 同步（v1.11.0）**：v1.11.0 无新增 WE 属性、布局选项或本地化 token，因此不运行合并脚本、不改写 WE 管理的 `project.json`；仅先创建完整 zip 备份（967,840 bytes），再把 `wallpaper/` 的 `index.html` 与 `assets/` 共 13 个文件同步到本机项目，逐一 SHA-256 全部一致，目标 `assets/app.js` 含 `1.11.0`。同步时本机 `project.json` 仍为 79 个 properties、14 个 localization、106 token、11 个布局选项（最后 `fiber`）、`supportsaudioprocessing=true`、`workshopid=3865674915`，`preview.jpg` 保留。**没有重启 Wallpaper Engine 或 CLT Companion**；运行中的壁纸需重新打开/应用项目才能加载新版资源，旧伴侣需从托盘退出并用 03 重启才能获得 v1.11.0 的 DeepSeek ASR。
- **连续显示**：`TelemetrySmoother` 以 `1 - exp(-dt / 0.42s)` 把连续数值推向最新采样；首帧、静态档直接吸附，空传感器立即变 `--`，恢复时从真实读数开始。示波器以 4 Hz 采样显示值，最多 240 点（60 s）；启动时按已有样本铺满，满 60 s 后按时间滚动，扫描头每帧连续延长并保留渐隐余辉。`HudRenderer`、`TelemetryScopes`、DOM 叶节点绑定共用唯一 rAF；没有新增定时器或 React 全量刷新。
- **平滑 E2E**：把 `ui_throttle_ms` 提到 1000ms 后，使用 2560×1440 视口间隔 60ms 采样 24 次：两个示波器 Canvas 与 CSS 像素等尺寸，`scopeDraws` 与 `displayUpdates` 随绘制帧增加，两路 `toDataURL()` 在帧间均变化；`lastUiAt` 不变的相邻采样中，主数值/进程读数、三路表计与媒体进度条多次变化；至少一个采样中显示 CPU 与原始快照不相等。自动化阈值为每类 ≥4 次同 UI 间隙变化，且 `displayUpdates`/`scopeDraws` 增量各 ≥40。
- **静态模式**：`FPS` 步骤确认 `motion_level=static` 时 `draws ≤ ticks` 且新增的 `scopeDraws ≤ ticks`；平滑层改为吸附，示波器不逐帧重绘。
- **神经光丝**：默认 24 槽位、`full + balanced` 下渲染器报告 48 个突触节点、36 条树突、并发冲动上限 28；`calm` 降至 18，`eco` 为 14（`calm` 还关闭额外树突、64 槽位每槽节点上限为 2）。E2E 注入合成 critical 通知后立即观测到 `spawnedEvents` 增加且至少 2 个冲动同时存在（主脉冲 + 延迟回声）；等待中观测到 `eventPropagations > before`、`eventCoreHits > before`、`coreHits > before` 且 `coreSurge > 0.05`。单测以 3 槽 `a → b → c → core` 链路确定性验证 `eventPropagations=2`、`eventCoreHits=1`，并验证重复时间戳不重放、`sleep()` 清空冲动且累计计数保留、新时间戳可再次触发。环境自发信号跳过静音槽位与停用槽位。2560×1440 headless 连续 3 s 实测约 60 FPS（185 ticks / 185 draws），主画布单帧耗时峰值为 1.5 ms；该数值只代表本机 Chromium，真实 WE 仍按 [03 §9](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 人工确认。
- **连接完整性与核心细节**：默认 24 槽位的 `flowTarget` 拓扑为 12 条直达核心、12 条指向其他槽位。E2E 在 2560×1440 加载后断言 `neural.coreConnections=24`、`neural.basalTrunks=12`、`neural.coreContactGapPx=0` 与 `nodes=48 / branches=36`，并在注入事件前保存 `neural-core-detail.png`。实现上，所有核心型 flow 的 `endR` 由 `0.462R` 改为 `0.438R`，贴着 `0.441R` 的核心外环并绘制每槽的突触终扣；12 个指向其他槽位的槽位新增独立基底轴突（同样到 `0.438R`），原 flow 作为细侧支保留；软底只沿每槽的核心根轴绘制。核心静态缓存新增多层外圈、96/24/12 级刻度、8 段卡尺弧、32 条微刻度、48 颗珠点、8 颗菱形珠、0.349/0.357/0.366R 的虹膜弧与珠点、0.386R 虚线内环及 4 个锁桥；动态层新增 3+2 段慢速陀螺弧。它们全部位于中央 DOM 文本区之外，static 冻结、无新分配路径。
- **音乐 → 神经律动**：`AudioAnalyzer` 的 64 段频谱/能量/低中高能量在每帧先交给 `NeuralNetwork.updateAudio()`：按环旋转把频段映射到对应角度的扇区，向邻域扩散并采用快激活/慢释放包络；正谱通量触发独立的 `audio` 动作电位，强音头产生延迟邻域回声，强波可在下一突触中继一次；持续音由轻柔电流维持。单测验证低频侧的感受响应高于远端至少 2 倍、音乐冲动能到核心并提升 `audioCore`、`spawnedEvents/eventPropagations/eventCoreHits/coreSurge` 始终为 0；同时验证 static 冻结、静音扇区不产生响应、静音后 `audioPeak` 归零且音频冲动清空。E2E 离线预览在 1.9 s 窗口内实测 shim 频谱触发 `spawnedAudio > 0`、`audioPeak > 0.1`、`audioBreath > 0.05` 与 `audioActive=true`；截图 `audio-neural.png` 记录局部神经元被唤亮的画面。实现只用现有 rAF、预分配 TypedArray 与既有 sprite/ramp；无新增 WebAudio、定时器或事件协议。
- **界面架构主题**：11 套架构在 `src/shared/architecture.ts` 中各有唯一 id/中英文名称/结构说明；`architecture` 与 `theme` 独立并通过 JSON Schema 和 WE `layout_theme` 映射。E2E 依次切换 11 套后检查：根节点 `data-arch` 与配置一致；6 个面板全部可见且有标题；2560×1440 下每个面板 `scrollHeight - clientHeight ≤ 3`；核心舞台与时钟均在屏内；11 套的「舞台 + 顶栏 + 六面板」几何矩形签名互不相同；11 个场景截图归档。`spine` 竖脊布局下点击 DND 按钮后 `dndActive` 正确在 `true/false` 间切换。随后把视口切到 1920×1080 再逐套检查，所有面板无溢出（阈值 ≤4）。竖屏 1080×1920 及不符合 ≥1700×900 / 横屏比例条件的窗口经 CSS 媒体查询自动回退到原有堆叠布局；预设/旧配置缺少 `architecture` 时由验证器补入默认 `orbital`。
- **Windows 系统通知（本机真实接口验证）**：当前 Windows 11 上 `UserNotificationListener` 访问状态为 `Allowed`；启动时存在的活动通知被用作身份基线并忽略（未读取正文）。用 PowerShell 的 Windows Toast API 生成临时合成通知后：直接运行 `notifications.ps1` 和经 `companion/server.mjs --notifications` 两条链路均收到了对应的事件（应用名、标题、正文与时间正确）；测试通知随后被移除。自动化 E2E 不访问真实 Windows 通知，而用 `--notifications-test` 验证服务端能力、事件包络、壁纸端接收/展示、旧模拟通知清理与墙上时间戳；`--notifications` 打开真实 helper 的路径由本轮人工/本机探针验证。
- **通知 E2E**：伴侣启动时带 `--notifications-test`；`hello` 通告 `notifications` 能力与 `["notification"]` 事件桶，连接后壁纸 `feedBadge=mixed`、面板徽标「混合」、旧模拟通知事件数为 0。测试客户端发送 `CLT E2E 系统通知` 后，事件以 `origin=companion` 进入 EventStore、在 `.sig-row` 中显示并带「宿主」来源，`ts` 与当前墙上时间相差 <60 秒（覆盖事件时间戳从 `performance.now()` 改为 `Date.now()` 的修复）。未注入测试通知前采集的截图如 `live-companion.png`。
- **通知 helper 单测**：`notifications.ps1 -SelfTest` 不调用 Windows API；验证只输出 `notification` 桶、控制字符清理、标题/正文分别截断到 200/500 字符、空应用名回退 `Windows`、事件 ID 唯一。控制台/日志不出现真实通知正文。
- 字号：单测守卫静态检查两份样式表的每一条 `font-size`（必须为 `max(12px, …)` 或 ≥12px 的固定值）。E2E 对可见文字节点逐项读取 computed font-size（SVG 乘以屏幕 CTM），在 1080p/超宽/竖屏、英文、64 槽位、0.8 缩放、12 种语言的 1080p 切换、`ja-JP` 冷启动与 5 个 Studio 页面中均得到 0 个低于 12px 的节点。Canvas 标签在 64 槽位 / 0.8 缩放时 `code=label=scale=12.0px`、`value≈12.01px`；Studio 的 280 单位 SVG viewBox 以 19rem 显示，屏幕字号最低仍 ≥13.3px（1200–1920px 宽时为 13.3–14.25px）。
- 字号与布局：`font_scale` 0.75–1.35 在 1920×1080、2560×1440、3440×1440、1080×1920、1366×768、1280×720、1920×1200 的 77 组组合逐档检查，侧栏 `scrollHeight ≤ clientHeight + 1`、文档无溢出；≥1.19 时自动收起宿主/媒体链路/前台窗口，竖屏 >1.0 时收起媒体链路。高密度环形标签在 24/36/64 槽位下均不重叠（36 槽位单行、64 槽位编号、悬停补全）。
- **媒体控制**：Wallpaper Engine Web 媒体监听只读。媒体面板的六个按钮由本地伴侣的 `controls` 能力解锁；无伴侣时 E2E 验证六个按钮全为 `disabled`。E2E 用 `--dry-run-controls` 运行测试伴侣（不注入键），点击六个按钮并确认伴侣日志分别收到 `prev`、`playpause`、`next`、`voldown`、`mute`、`volup`；单测验证 helper 只接受六个白名单动作、非法动作返回 `err`。helper 的 Windows 媒体键/音量键注入本身未在自动化中实际按下，以避免改变测试机当前播放/音量（见下）。音量按钮是系统音量键步进，UI 不读取绝对音量。
- CPU 温度排查（本机）：非管理员运行 `companion --once` 得到 `cpuTemp=null`、`gpuTemp=null`、`cpuFreqGhz=null`；`MSAcpi_ThermalZoneTemperature` 返回“不支持”，`Win32_PerfFormattedData_Counters_ThermalZoneInformation` 实例数为 0。本机已安装 AMD Ryzen Master SDK CLI（3.0.0.3620，Authenticode 有效，签发者 Advanced Micro Devices），但非管理员运行会被 CLI 拒绝。管理员模式下实测到 CLI 的真实返回：`GetCurrentTemperature ... Deprecated API. Use GetPMTableData`；现已改为调用 `--api GetPMTableData` 并从其 stdout 解析函数名后带点号/空格填充的 `<数值> Celsius`（5 秒超时、-20–150°C 范围）。解析器有单测覆盖，并用临时 stub CLI 验证了 telemetry → JSON 快照链路（连续两帧 `cpuTemp=51.3`）；改用新接口后的真实 UAC 数值还需在重启伴侣后确认（见下）。无传感器时核心显示 `THERMAL // --`，不伪造读数。
- 暂停（Native）：暂停 900 ms 期间浏览器 rAF 回调计数不变、主 Canvas `toDataURL()` 完全相同、DOM 时钟文本不变；恢复后 rAF 计数继续增长。平滑绑定与示波器没有独立 rAF，因此一并停止。
- FPS：WE 上限 20 → 1 s 内约 20 次 tick；上限 60 + eco → 约 30；上限 60 + quality + static → 约 15 且 draws/scopeDraws ≤ ticks。
- **宿主信息面板**：`HostFrame` 现在按 9 个字段重新排满：系统、处理器、显卡、运行时间、架构、核心/线程、内存总量、本地 IP、账户；OS/CPU/GPU 为整行宽字段，其余 6 项填满两列，不再留下空白格。E2E 在 1920×1080 和 3440×1440 下断言 9 个 `.host-cell`、3 个宽字段、CPU 标签存在、GPU 含 `VRAM`、所有标签/数值均无 `scrollWidth/clientWidth` 或 `scrollHeight/clientHeight` 裁切；1080×1920 竖屏仍按既有优先级隐藏宿主面板。连接真实测试伴侣的步骤还断言页面 CPU 型号与快照 `host.cpuModel` 完全一致、GPU 字段从 `host.gpuModel` 开始并在有显存数据时以 `VRAM` 结尾。
- Companion：错误 token 不进入 live；正确 token 后实时遥测接管；通知桥与本地事件测试模式下 `notification`/`security` 事件桶与能力即时生效，对应桶旧的模拟事件被清除；媒体面板控制按钮在收到 `controls` 能力后启用；网络诊断在 `net-probes` 能力下解锁并完成网关 Ping/HTTP dry-run；暂停→服务端 `client disconnected`；恢复→重新 `client connected`；伴侣退出后约 2.5 s 回退模拟遥测（本次实测 2.462 s），按钮重新禁用。
- **进程详情与结束控制**：模拟遥测下点击 `.proc-row` 打开 `.proc-dialog`，9 个统计/说明字段（含处理器占用、内存、PID、可执行文件、启动时间、采样时间）完整显示、复制 PID 可用、结束按钮禁用且提示需要 `--allow-process-control` 与 token、Esc 可关闭。实时测试伴侣带 `--allow-process-control --token e2e-local-secret --dry-run-controls` 启动，`process-controls` 能力解锁按钮；点击结束出现含目标名称与 PID 的二次确认，取消后服务端日志无结束请求；确认后伴侣日志收到 `process control kill-process <pid> (<name>) ok (dry-run)`，弹窗关闭并出现成功 toast。另以 `Origin: https://untrusted.example` 连接测试伴侣：`hello` 不含 `process-controls`，发送结束请求得到 `forbidden-origin`。`--dry-run-controls` 下 helper 也会校验实时进程名/保护名单但不结束进程。单测另外验证：无 token 时即使带 `--allow-process-control` 能力仍缺失且请求返回 `disabled`；路径 `\Users\<账号>` 脱敏与关键词打码；进程控制 helper dry-run 不终止一次性子进程。真实 `Stop-Process` 路径另用**一次性 `node -e "setInterval(...)"` 子进程**做过手动冒烟（helper 返回 `ok`，子进程已退出），未针对任何用户应用执行；测试命令与结果不包含真实进程数据。
- **网络监控与按需诊断**：实时采样在本机验证到适配器 `Realtek PCIe 5GbE`、IPv4/前缀、网关、DNS、1000 Mbps 协商速率、累计字节/包（单播计数）、TCP 连接状态计数、UDP 端点与包速率；`--once` 首帧 `rxPps/txPps` 为 0，连续 3 帧后递增到非零（约 20–37 pps）。模拟预览在等待 64 s 后截取 `network-inspector.png`：60 s 历史 240 点已铺满，弹窗零 Console 错误、可见文字均 ≥12 px；提示不能把模拟 2.5 Gbps 与实际适配器混淆。实时测试伴侣（带 token、`--dry-run-controls`）启动后 `net-probes` 能力解锁五个按钮；E2E 点击网关 Ping 与 HTTP 探测，结果卡片显示 `接收 4/4…` 与 `HTTP 200…`，复制摘要进入剪贴板/内存缓冲；`mask_account` 开启时弹窗不出现原始本地 IPv4。另以 `Origin: https://untrusted.example` 连接测试伴侣：`hello` 不含 `net-probes`。非 dry-run 集成验证中，真实运行 `ping-gateway` 收到 4/4、`dns example.com` 返回解析地址、`tcp example.com:443` 连接成功、`http https://example.com/` 经系统 `curl` 返回 HTTP 200 与 TLS/TTFB/总耗时；单测只对 `127.0.0.1` 发两次本地 Ping。`--dry-run-controls` 下探测返回固定合成数据且不发起网络请求。
- **AI 接入（自动）**：37 项 AI 测试验证 5 类厂商协议（OpenAI-compatible / Anthropic Messages / Gemini / DashScope 模型列表 / Ollama）的模型列表与流式解析，以及 token/Origin/CSP、环境变量 Key、`CLT_AI_DATA_DIR` 隔离、保存密钥触发刷新、失败保留列表并脱敏、重启持久化、单流互斥/停止、presence/idle 和定时自动刷新；v1.7.0 新增语音设置默认值/白名单/重启持久化、神经音色与回答语气选择、云端转写 OpenAI 兼容 `/audio/transcriptions` multipart（Bearer Key、模型、语言、RIFF 音频）mock、未配置厂商时预检不启动录音、上传取消，以及成功/失败/取消后的临时 WAV 清理；v1.11.0 增加 DeepSeek 用例：仅配置 DeepSeek 时可预检 ready，向 mock `/v1/tools/asr` 发送仅含 `file` 的 multipart（不带 `model`/`language`），返回文本进入助手回合，旧 `sttModel` 保留但忽略，默认 `sttEngine` 仍为 local；v1.8.0 增补试听接口成功/失败/405、`lastSpeech` 与 `edgeTtsAvailable`、单回合音色/语气/已解析转写厂商快照、非法 WAV/4 MiB+1 文件拒绝、辅助程序上报路径不可信、过期临时文件清理、神经冷却与试听绕过、运行时依赖检查（含 `file:` 链接包）；静态控制台测试另校验两个支持链接的 URL/target/rel、HUD 同源 CSS 的银白/冰蓝/珊瑚令牌、Rajdhani/Orbitron/JetBrains Mono 的本地 `@font-face`、7 个 WOFF2 的 MIME/文件头/`font-src 'self'` 与无远程样式资源。AI 集成 E2E 两步均通过：① 控制台错误/正确 token、解锁门两个支持链接、Key 掩码且不回显、保存 Key 自动刷新、手动刷新发现新模型、不静默切换当前模型、点击选择、流式回答与停止按钮、厂商回答中的 `<img onerror>` 文本不执行、解锁后侧栏支持链接，以及三套本地字体的实际加载、1440px 无横向溢出和 `ai-console-gate.png` / `ai-console-empty.png` / `ai-console.png` 截图；v1.7.0 还通过真实 UI 切换「语音播报」「只读桌面状态」并轮询 `/api/assistant` 验证保存/回滚与持久化，随后展开「语音设置」确认本地模式隐藏云端字段，切换为晓伊/明快活泼/云端识别/OpenAI/whisper-e2e-test/中文并逐一验证 `/api/assistant` 持久化（不触发麦克风或朗读），保存 `ai-voice-settings.png`；v1.11.0 还通过真实 UI 在本机 mock 上配置 DeepSeek Base URL/Key、切换转写厂商到 DeepSeek，断言 `sttReady=true`、语言/模型字段禁用、旧模型字段清空、DeepSeek 标签/说明以及 `ai-09-console-deepseek-asr.png`；v1.8.0 另断言试听按钮在 helper 就绪后可用、“最近朗读”初始为“尚未朗读”、神经语音依赖探针为 true，云端模式提示“OpenAI 兼容协议不等于支持转写”；② 真实伴侣通告 `ai-bridge` 与自定义 `aiPort`、HUD 依次显示 thinking/answering/done、AI 字号下限 12px、回答阶段 `spawnedAi` 增加（本次 16 个视觉冲动）、页面不含 Key/token、`stealth` 隐藏对话、错误状态可显示、presence idle 后浮层隐藏；Windows 上以 `--assistant` 启动真实语音 helper 并等到 `/api/assistant` 的 `voiceReady=true`，控制台显示「语音待命」，HUD 顶栏出现 AI 入口且为 OFF，普通控制台对话后仍保持 OFF。AI E2E 截图与结果在 `tests/e2e/artifacts/ai-*`，并归档为 `docs/screenshots/ai-console.png`（来自 `ai-04-console-after-chat.png`）、`ai-console-gate.png`、`ai-console-empty.png`、`ai-voice-settings.png`（`ai-08-console-voice-settings.png`）、`ai-deepseek-asr.png`（`ai-09-console-deepseek-asr.png`）与 `ai-hud.png`（`ai-03-hud-done.png`，为模拟厂商的调试截图）。
- **桌面 AI 助手（v1.6.0 起；v1.7.0 语音升级；v1.8.0 可靠性收尾；v1.11.0 增加 DeepSeek ASR）**：`ai/assistant.mjs` 提供只读白名单上下文、语音优先系统提示、六种 Edge 神经音色与本机音色、五种回答语气及 prosody，并对本地同音误识增加上下文容忍；`ai/assistantVoice.mjs` 的 `DesktopVoice` 编排热键/托盘 helper 与一次性 `listen`/`record`/`speak`/`playaudio` 子进程：默认朗读先经 vendored MIT `msedge-tts` 2.1.1 合成 24 kHz MP3，再由 WPF `MediaPlayer` 播放，失败回退本机 `System.Speech`；`ai/assistant-voice.ps1`（Windows PowerShell 5.1）模式为 `hotkey|listen|record|speak|playaudio|selftest`，内嵌 C# 录音器使用 `winmm` `waveIn` 生成 16 kHz 单声道 16-bit PCM WAV（设备不接受时回退 44.1/48 kHz），内嵌播放器使用 WPF `MediaPlayer`，`selftest` 输出 `recognizers=1 (zh-CN)`、`voices=2 (zh-CN,en-US)`、`recorders=1`。Bridge 新增 `/api/assistant/settings`、`voice`/`persona`/`stt*` 字段与回显、云端识别（DeepSeek 官方 `/v1/tools/asr` 与 OpenAI 兼容 `/audio/transcriptions`；复用所选厂商 Key/Base URL，60 s 超时、≤4 MiB，空/超限/400/401/403/404/405/408/413/429/503/504 转为中文错误）、上传中取消、`assistant-command` 和 `desktop-voice` 能力，并保留热键 helper 在本机无识别器/合成语音时仍可启动。37 项 AI 测试用 fake voice + mock 厂商覆盖：WS toggle/热键开始与取消、识别文本→内部 `/api/chat`、语音回合记忆上限与重置 409、语音播报/只读上下文默认值及持久化、白名单上下文与主机名/IP/适配器/账户/硬件标识排除、思考中第二次热键取消回 idle、音色/语气/语音识别设置校验与持久化、朗读选项与提示词、multipart 云端转写（Bearer Key、模型、语言、RIFF 音频；识别文本进入回合、音频不进入聊天）、未配置厂商时预检、上传取消及临时 WAV 清理；DeepSeek ASR 路径验证当前厂商解析、官方端点、仅 `file`、自动语种与旧模型字段忽略。**自动化未真实打开麦克风或播放声音**；专项烟测见下一条，真实口述/听感与云端转写见“未自动化”第17–18项。AI E2E 在 1440×960 验证 `DESKTOP VOICE`、语音播报/只读上下文开关、默认识别本地、默认音色/语气，并展开「语音设置」切换/回读/持久化保存 `ai-voice-settings.png`；本地模式隐藏云端字段。新面板在 760px 采用单列规则、1250px 换行规则，但未逐窄宽截图验收；v1.8.0 新增的试听/冷却/设置快照/路径边界/依赖检查见下一条。
- **v1.7.0 神经语音与云端识别专项烟测**：本机用真实 `msedge-tts` 以 48 kbps 合成晓晓/晓伊/云希/云健/云扬/云夏六种中文音色，全部成功，另成功合成晓晓 96 kbps；播放侧通过 `DesktopVoice` + mock playback 验证真实神经合成→`speak-end` 与临时目录清理（未出声），并用 WPF `MediaPlayer` 静音播放生成的 MP3 探测到 `ended`；录音侧以短暂真实设备探针（约 0.7 s 录音/0.3 s 起始超时）只验证设备打开/关闭路径并返回 `no-speech`、未创建文件。`hotkey` 模式曾真实注册 `Ctrl+Alt+Space` 与托盘图标并正常退出。以上不等同于完整人声采集、可听质量或真实厂商转写，也不以 mock 成功推断 Microsoft 服务或目标厂商端点长期可用。`msedge-tts` 2.1.1 以 MIT 许可 vendored 于 `ai/vendor/msedge-tts/`（15 个文件 51,468 B），仅移除上游 npm `preinstall`/开发脚本，dist 运行时与上游一致。
- **v1.8.0 语音可靠性收尾（自动 + 静态检查）**：新增 `scripts/check-deps.mjs`，比对直接运行时依赖的安装版本与 lockfile（含 `file:` 链接 vendor）并由 03 在缺失/过期时执行 `npm install`；单测覆盖缺失、版本不匹配与链接包。AI 测试在 v1.7.0 的 30 项基础上新增 6 项（共 36 项）：试听接口成功/502/405 与 `lastSpeech`/`edgeTtsAvailable`/`sttReady`；录音期间切换当前厂商、音色、语气仍只用触发时设置；非法 WAV/超过 4 MiB 在读取前拒绝且零上传；辅助程序上报路径不会进入上传/删除流程；仅清理 24 小时前匹配命名的临时文件；神经冷却（测试用 60 s 注入时钟，默认 2 分钟）下立即本机回退、到期重试、显式试听绕过。`check-deps` 及两个 PowerShell 语音/启动脚本经 Windows PowerShell 解析器检查；`03` 批处理分支为静态核对（真实 UAC 启动/停止旧进程列入人工验收第19项，不在自动测试中触发）。`npm run test:unit` 新增 README/docs 本地链接与截图引用存在性守卫，共 80 项（v1.9.0 增加 5 项，见下一条）。AI E2E 2 步通过，断言试听按钮可用、“尚未朗读”初始状态、依赖探针与云端转写警示；不点击试听/朗读/语音输入，不实际发声。
- **v1.9.0 托盘伴侣与本机真实事件（自动 + 静态检查）**：新增 5 项单元测试——`localEvents.test.ts` 覆盖真实快照的持续阈值（CPU 负载/温度、内存、磁盘）、释放/锁存/冷却、60 秒间隙重置、四条规则事件与英文、忽略模拟快照；`eventlog.ps1 -SelfTest` 验证只输出 ready + 2 条 security 事件且不访问真实日志；`companion --local-events-test` 验证 hello 的 security 桶、local-events 能力与 `test-local-event` 的 security-only 转发；托盘启动器检查纯 ASCII、PowerShell 语法、03/VBS 的 `-Tray`/`-Sta -WindowStyle Hidden`/`exit /b 0`、菜单文本、`--local-events`、日志轮转、`--parent-pid` 与日志目录。主 E2E 的伴侣启动带 `--local-events-test`，断言 `security` 桶被通告、旧安全模拟事件清零、本地测试事件以「宿主 / CLT E2E Monitor / warning」进入 EventStore 与 `.sig-row`、时间正确且模拟安全事件不再出现；原有通知通道与其余步骤保持通过。`eventlog.ps1` 与 `start-elevated.ps1` 均通过 Windows PowerShell 解析器。当前自动化会话非管理员，**没有自动触发真实 UAC、没有向真实事件日志写入事件、没有制造真实阈值条件**；真实托盘/真实事件日志/真实阈值列入“未自动化”第20项。本机开发期烟测以 `--local-events` 启动真实伴侣并出现 `Windows event log: live`，`eventlog.ps1` 实际读到 System/Application 的错误级 RecordId 基线（只作为忽略旧记录的依据，不输出旧事件）；E2E 仍只用测试模式。最终 `npm run verify` 退出码 0，单元 80/80、AI 36/36、主 E2E 17/17、AI E2E 2/2。
- **v1.10.0 纤维光场主题（自动 + 静态检查）**：`ARCHITECTURES` 扩为 11 项，`layout_theme`/Schema/Studio 卡片与 `ARCHITECTURE / 11 LAYOUTS` 标题同步；`project.json` 现在有 78 个 properties、11 个布局选项、14 个区域块 × 106 token（增加 `user_layout_theme_opt_10` 与全部非中英翻译）。单元测试更新为 11 个唯一架构枚举与 WE 映射（总数仍 80）；主 E2E 的 Architecture 步骤验证 11 个布局签名互不相同、2560×1440 与 1920×1080 无溢出，并对 `fiber` 断言：`data-arch` 与配置一致、缓存已构建，默认 24 槽下路由束 ≥24、每束 ≥2 股纤维、珠链 >100，六个面板都用玻璃背景且面板 code 获得徽记底色；注入 6 路 critical 后 `burstFrames`/`spikes` 增加并保存 `27-fiber-field.png`；打开通知抽屉后看到 4 个 `fiber-trace` 节点和至少 1 个命中规则的芯片并保存 `28-fiber-trace.png`；切回 `orbital` 后 `fiberDiagnostics().active=false` 且不渲染 `.fiber-trace`。`spine` DND、Studio 11 张架构卡片和其余属性/伴侣/AI 步骤继续通过。本主题没有新增 WE 属性：只追加现有 `layout_theme` 的第 11 个选项；默认仍为 `orbital`。**没有对真实 WE 中纤维模式的长时间 GPU/CPU 或主观观感做自动测量**，列入“未自动化”第21项。
- **v1.11.0 DeepSeek 云端语音识别（自动 + UI/浏览器检查）**：问题定位为本机 `System.Speech`（本机 selftest：1 个 zh-CN 识别器、1 个录音设备），用户截图中的错误文本是识别器返回值，不是聊天模型编造；默认 `sttEngine=local` 仍未改变。`ai/providers.mjs` 为 DeepSeek 增加 `sttKind: 'deepseek'`，`ai/bridge.mjs` 的 `assistantSttKind`/`deepseekAsrEndpoint`/`resolveAssistantSttTarget` 识别该能力：直连 `<baseUrl>/v1/tools/asr`（默认 Base URL 已含 `/v1`，不会重复拼接），请求仅 `file`、不带 `model`/`language`，响应读取 `text`；OpenAI 兼容厂商仍走 `/audio/transcriptions`（`file`/`model`/可选 `language`）。控制台通过 provider snapshot 的 `sttKind` 在 DeepSeek 下禁用语言与模型输入并显示自动检测/无需模型提示；预检 `sttReady=true`、旧 `sttModel`（`whisper-1`）保留但不发送。AI 测试总数增至 37（新增 DeepSeek mock 用例，默认仍 local）；AI 集成 E2E 在既有步骤内通过真实 UI 配置本机 mock 的 DeepSeek Base URL/Key 并验证字段/提示，保存 `ai-09-console-deepseek-asr.png`。**自动化未调用真实 DeepSeek、未打开真实麦克风、未验证真实识别准确率/账户 ASR 权限**；手动验收见未自动化第23项与 03 §9 第19步。v1.11.0 不新增 WE 属性、HudConfig 字段或持久化设置，也不改动壁纸前端。
- **多语言与支持链接（自动）**：4 个新增单测断言 12 语言集合、WE/navigator 代码映射（含 `es-MX`、`zh-TW`、`ar-sa` 回退等）、10 个非中英语言包与英语源目录 616 个字符串的键/数组长度/占位符完全一致且真实翻译比例 >55%、模拟事件从语言包读取并替换 `{version}`、每个 WE 区域块覆盖 106 个 token、14 个区域块的支持说明均含两个精确 URL/Markdown，以及 README/Studio/AI 控制台链接安全属性。主 E2E 校验 12 种语言实时切换后 6 面板/5 条信号行、左右栏高度、文档横向溢出、字号下限与冷启动 `ja-JP` 的 `lang=ja-JP`；Studio 数据页与 AI 控制台实际渲染的四个外链均为精确 URL、`_blank`、`noopener noreferrer`。全部 12 语言 JSON 另经命令行逐键比对与 `npm run locales:source` 源目录回归（哈希不变）。相关文件：`src/locales/`、`tests/unit/localization.test.ts`。
- **网络诊断结果与无滚轮访问（v1.5.1）**：探测历史上限仍为 4 条；移除 `.net-probe-log` 的 `max-height` 与 `overflow-y:auto` 后，结果区 computed `overflow-y` 为 `visible`，E2E 在真实伴侣 dry-run 下依次执行 5 类探测，断言最新 4 条顺序为 `ping-public → tcp → dns → http`、结果区无裁剪且全部可直接渲染。为弹窗主体（`.net-body`）加入 `ResizeObserver` 驱动的底部上/下翻页按钮：在 1366×768 下按钮自动出现，点击向下后 4 条结果全部进入主体可视区域，向上按钮恢复可用且向下按钮再次可用；整个流程不依赖滚轮。新结果抵达时主体会自动滚到结果处；按钮复用既有“上一页/下一页”本地化标签，不新增 WE 属性、事件、定时器或 rAF。
- **AI 控制台 HUD 同源视觉（v1.5.0 起，v1.8.0 延续）**：本地控制台重新实现为近黑底、银白主墨、冰蓝强调、琥珀提示与珊瑚告警的仪表风格；3 个 `@font-face` 家族共 7 个 WOFF2 以固定白名单路由从 AI Bridge 同源提供，CSP 维持 `font-src 'self'`/`style-src 'self'`。浏览器实测三套字体均为 `loaded`；1440×960 下 `documentElement.scrollWidth = innerWidth = 1440`、三栏满高 896px；独立 Chromium 探针在 1180（三栏）、1080（两栏 + 对话跨栏）、760 与 390（单列）宽度下均无横向溢出；390 宽解锁门输入框修复为 46px 高且完整页面可滚动。支持链接与既有选择器保持；`prefers-reduced-motion` 规则仍将轨道旋转与状态脉冲压到近零时长。v1.6.0 在对话区顶部加入 `DESKTOP VOICE` 状态与三个助手控件；v1.7.0 新增可展开的「语音设置」，包含六个神经音色与本机音色、五种回答语气、本机/云端识别、识别语言、转写厂商和转写模型，本地模式隐藏云端字段；v1.8.0 在面板加入“试听当前音色”按钮与“最近朗读”状态、云端转写兼容性提示和依赖/回退提示；v1.11.0 在 DeepSeek 转写厂商下禁用语言/模型字段并提示自动检测，OpenAI 兼容分支仍显示模型与语言。AI E2E 在 1440×960 下验证显示/切换/持久化、`/api/assistant` 回显与无横向溢出，保存 `ai-voice-settings.png` 与 `ai-deepseek-asr.png`；面板另有 1250px 与 760px 响应式规则，未逐窄宽截图验收。
- **版本显示**：版本唯一来源为 `package.json`（本轮 `v1.11.0`），`package-lock.json` 同步更新；单测断言两者一致且 HUD 顶栏/底栏、Studio、模拟 CI 事件、伴侣与 AI Bridge 都读取/显示该版本。主 E2E 断言 HUD 顶栏、底栏和 Studio 顶栏实际渲染 `v1.11.0`；AI 集成 E2E 断言控制台标题旁显示 `v1.11.0`。AI Bridge 单测断言控制台 HTML 注入版本、`/api/status` 和 `clt-ai hello` 的 `version` 都等于 `AI_BRIDGE_VERSION`（由同一个 package 版本读取）。以后每次更新先按 README 的版本规则递增，再构建与验证。
- 离线：fallback 运行全程 0 个外部 HTTP(S)/WS 请求（Playwright `request` 过滤非 `file://`）；Studio + iframe 预览仅请求本地静态服务器资源。
- 布局：1920×1080、3440×1440、1080×1920 的左右仪表栏均 `scrollHeight ≤ clientHeight + 2`；所有测试分辨率 `scrollWidth ≤ innerWidth + 1`、`scrollHeight ≤ innerHeight + 1`；核心 DOM 与舞台完全位于视口内；DPR=2 时 Canvas 宽高等于 CSS 尺寸。
- 隐私：三档脱敏、关键词「设计评审」修改后整个 DOM 不再出现该词；黑名单「微信」使已缓存微信事件被清除且 blockedCount 增加；隐蔽模式下 `.sig-body` 不包含原始消息片段；复制走脱敏文本（无法使用 Clipboard API 时保存到内存缓冲并 toast 提示）。
- 非法输入：`slots_json="{broken"`、`rules_json="[broken"` → toast 警告、无异常、无原生弹窗；回退到当前槽位包与内置 4 条规则。

## 未自动化 / 需人工确认的项

1. 在真实 Wallpaper Engine 编辑器中导入/合并 `project.json`、保存项目与音频标记、应用到桌面（步骤见 [03 §2.2、§9](03-wallpaper-engine-integration.md)）。
2. **AMD Ryzen CPU 温度**：E2E 以普通权限运行，无法批准 UAC，也无法自动化读取管理员模式下的真实传感器值。请从旧 `CLT Companion` 托盘菜单退出，直接双击桌面 `CLT ORBITAL` 快捷方式或已安装的 `clt-backend.exe`（兼容的 `03-启动完整功能伴侣.cmd` / `.vbs` 亦可）并在 UAC 允许后确认左侧「温度」/核心 `THERMAL //` 出现真实摄氏度；完整功能入口会同时启用通知、本地事件、媒体控制、进程控制与网络诊断。若仍为 `--`，按 [04 §7](04-companion-daemon.md#7-故障排查) 排查。GPU 温度与 CPU 频率仍为 `--`。
3. **媒体控制真实按键**：E2E 只验证到“壁纸按钮 → WebSocket → 伴侣 dry-run 日志”，没有实际注入媒体/音量键，以免影响测试机当前播放和音量。请在真实桌面连接本地伴侣后手动确认上一首、播放/暂停、下一首、音量−、静音、音量+；自动化的 helper 白名单/dry-run 单测已通过。
4. 真实 WE 音频监听在桌面层的表现（编辑器预览始终有音频数据；桌面层需 `supportsaudioprocessing:true` 且开启 Audio recording）。
5. 真实媒体播放器集成（依赖系统媒体叠加与 WE Media integration support 设置）。
6. 真实 WE 暂停策略触发与任务管理器 CPU/GPU 占用实测（本报告以浏览器 rAF 冻结 + 伴侣断连验证了停机路径）。
7. 多显示器缩放/热插拔与真实桌面图标点击体验；代码已按 WE 文档与断点测试，但仍需实机确认。
8. 可选伴侣在目标机器上的实际 CPU 占用随硬件/Windows 版本而异；建议用 3000–5000 ms 周期或 `--latency-host none` 以降低开销。管理员模式还会增加每 4 拍一次的 AMD SDK CLI 调用。
9. 演示平滑效果的真实桌面视觉验收：E2E 已在 Chromium 中验证逐帧更新与像素变化，但不同 WE 纹理分辨率、刷新率与 `performance_tier`/`motion_level` 组合下的最终观感仍需在目标机确认；采样周期（如伴侣 2 秒）决定真实数据更新率，平滑只负责展示间过渡，不产生未来数据。
10. Windows 通知桥的真实系统验证已在本机用**合成 Toast** 完成；不同第三方应用的通知模板（多 binding、仅图片、进展条、原地更新等）可能表现不同，启用 `--notifications` 后请用你常用的应用在实际桌面再确认。若目标 Windows 环境返回 `Denied`/`Unspecified`，通知将保持模拟；这不影响其他功能。
11. 进程结束的真实桌面验收：E2E 与单测只使用 dry-run；本轮仅对测试自建的一次性进程做过真实 `Stop-Process` 冒烟。请用完整功能入口（直接双击已安装的 exe/快捷方式，或兼容的 `03-启动完整功能伴侣.cmd`）启动伴侣，从 `CLT Companion` 托盘菜单 `Copy Shared Token` 复制并填入 WE 侧栏 `companion_token`，先对一个**可丢弃的测试进程**确认二次确认、成功弹窗/关闭与失败原因显示；完整功能伴侣以管理员权限运行，可结束的非保护进程范围更大，请务必确认目标并避免用未保存工作的应用验证，也不要公开 token 或 `.clt-process-token`。
12. 网络诊断的真实桌面验收：E2E 使用 dry-run 合成结果；非 dry-run 的 helper/curl 协议链路已在本机通过真实网关 Ping、DNS、TCP 与 HTTP 请求验证，但「在真实 Wallpaper Engine 中点击五项探测按钮、观察结果卡片与弹窗滚动」仍需人工确认。默认公网探测目标为 `223.5.5.5` 与 `example.com`/`https://example.com/`，如你的网络策略禁止出站 ICMP/DNS/HTTP，请预期相应项返回 `timeout`/`dns-failed`/`connect-failed`/`http-failed`，或改用 `--probe-host`/`--probe-dns`/`--probe-url`。请把 `.clt-process-token` 视为本机凭据，不要截图或公开。
13. 神经光丝的真实桌面观感：E2E 在 Chromium 中验证了自发信号、事件双脉冲、`notify → im → core` 级联、核心反馈的门限/诊断，并保存了多回路并发画面；不同 WE 纹理分辨率、刷新率、主题（银白/霜蓝/余烬等）与自定义 `flowTarget` 下的亮度、色偏和主观节奏仍需按 [03 §9 第12步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤)人工确认。E2E 的 `neural-response.png` 使用合成测试事件，不代表真实通知内容。v1.5.0 的轴突终扣、核心刻度/珠点/卡尺弧与慢速陀螺环也应按 [03 §9 第12步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤)在真实 WE 的纹理分辨率与 DPI 下放大确认；几何诊断只保证连接与覆盖关系，最终观感仍以桌面实际缩放为准。
14. 界面架构主题的真实桌面验收：E2E 已在 Chromium 中验证 11 套布局的结构、数值区域与无溢出（含 `fiber` 的纤维/珠链缓存、真实事件脉冲与抽屉因果追踪，详见第21项）；真实 Wallpaper Engine 的纹理分辨率/字体渲染差异、不同 DPI/刷新率下各主题的观感、鼠标悬停与 DND 在 `spine` 竖栏中的操作手感仍需按 [03 §9 第13步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤)人工确认。尤其请在编辑器预览中确认 `03 矩阵舱室`、`05 幕场影院`、`06 舱盖全息`、`08 双列机架`、`09 脊线终端` 的模块开关行为符合预期。
15. AI Bridge 的真实厂商与浏览器语音：自动化只用本机 mock 厂商和临时 `CLT_AI_DATA_DIR`，未调用真实厂商 API、真实 API Key 或真实浏览器麦克风；不同厂商的模型目录、地区/额度、错误码和限流仍以你实际账户为准。请按 [03 §9 第14步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤)用测试 Key、无敏感内容的短问题在控制台验收；浏览器语音识别可能使用浏览器厂商的联网服务，麦克风权限/系统语音包需在真实浏览器和桌面确认。不要把真实 Key、聊天正文、`.clt-process-token` 或含这些内容的截图提交到仓库或创意工坊。完整功能入口通过托盘宿主以管理员权限运行 AI Bridge；若不希望 AI Bridge 继承管理员权限，请按 [08 §2.2](08-ai-bridge.md#22-手动启动部分功能) 手动只用普通权限启动所需能力。
16. **音乐神经律动的主观自然度与真实音乐同步**：自动化在 Chromium 中用确定性合成频谱与浏览器 shim 验证了频段空间响应、音头触发、一次中继、核心呼吸、静音消退、静态冻结与事件计数隔离，并保存了 `audio-neural.png`。但“像活的神经一样自然”带有主观审美，且不同音乐风格（强鼓点、纯人声、长音铺底、高频噪声）、系统音量、自动增益、`audio_reactivity` 1/2、WE 的音频回调时序与真实刷新率都会影响节奏密度/亮度。最终阈值与视觉强度应在真实 Wallpaper Engine 桌面播放你常听的音乐后按 [03 §9 第3步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤)确认；若需要更克制或更明显，可只调整 `updateAudio()` 的阈值/冷却与 `HudRenderer` 的 `audioReaction`/`audioCore` 权重，无需改动事件协议或语言包。
17. **桌面 AI 助手的真实口述、神经朗读听感与系统集成（v1.7.0 起；v1.8.0 复验）**：自动化验证了真实 `msedge-tts` 到文件的合成、mock 播放、WPF 静音播放探针、录音器无语音短探针、`selftest`（1 个 zh-CN 识别器、2 个合成语音、1 个录音设备）、`hotkey` helper 的热键/托盘启动退出、控制台「语音设置」真实 UI 与持久化、HUD AI 入口（AI OFF）及 37 项 fake-voice/mock 转写与语音可靠性测试；**没有真实打开麦克风完成一句人声识别，也没有真实出声播放神经朗读**。请按 [03 §9 第15步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤)在真实桌面从旧 `CLT Companion` 托盘菜单退出后，用新版完整功能入口（exe/快捷方式；03 兼容）重启伴侣并验收：① 在「语音设置」点击“试听当前音色”，分别试听默认晓晓「温暖自然」与另外一两个神经音色（如云希、晓伊），切换回答语气确认语速/音高变化；断网或令合成失败，确认自动回退本机 Windows 朗读且有日志警告、自动回合冷却期内立即走本机、状态显示回退原因，手动试听仍可强制重试神经；切到「本机 Windows」确认完全离线朗读和试听；试听不应创建对话历史或改变 HUD 阶段。② 用默认本机识别口述一句无敏感内容的问题，确认只打开一次默认麦克风、识别一句后关闭、HUD 依次聆听→思考→回答→播报→完成、字幕与朗读一致；关闭「语音播报」后不发声，开启「只读桌面状态」后回答可引用白名单读数且不含主机名/IP/账户等敏感字段，再次热键可取消/打断，从 `CLT Companion` 托盘菜单退出后 helper/麦克风/朗读子进程全部退出。`Ctrl+Alt+Space` 可能被其他应用占用，可右键 AI 助手的托盘图标选 `Talk to AI` 或点击 HUD AI 按钮；不同 Windows 版本的语音包/麦克风隐私设置与远程桌面/锁屏会话的音频设备可用性不同，可先运行 `ai/assistant-voice.ps1 -Mode selftest`。不要把真实识别文本、音频、API Key、`.clt-process-token` 或含这些内容的截图提交到仓库或创意工坊。
18. **OpenAI 兼容云端语音识别的真实厂商/模型可用性（v1.7.0 起；v1.8.0 复验；v1.11.0 明确与 DeepSeek 路径区分）**：自动化只用 mock 验证 `/audio/transcriptions` 的 multipart 请求、识别文本进入助手回合、预检、取消、非法/超大 WAV 拒绝、路径不可信与临时 WAV 清理；AI E2E 只配置设置/界面，不发起真实转写。真实使用前必须在「语音设置」选择「云端识别」和已配置 Key/Base URL 且支持 `/audio/transcriptions` 的 OpenAI 兼容厂商与模型（`sttProvider` 留空则固定为触发时解析出的当前厂商），并先用无敏感内容的中文短句手动试一次。若返回 401/403/404/405 或模型不存在，多表示凭据、Base URL 或该厂商/模型不支持转写（例如只提供文本对话的入口不能用同一模型转写），请换厂商（如 OpenAI、Groq、硅基流动等实际支持者）或模型；本版不内置现代本地语音识别模型，如果无法使用云端识别，可保留本机识别并安装对应 Windows 语音识别语言包。验收时确认：只有显式选「云端识别」才上传触发后的一句 WAV；成功后转写文本进入当前对话厂商、原始音频不进入聊天/壁纸/日志；成功、超时、失败或取消后系统临时目录不残留该 WAV；录音期间切换当前厂商或设置不应改变本次上传/朗读目标，下一回合才生效。DeepSeek 的自动语种/无模型字段路径另有第23项。
19. **v1.8.0 启动器的依赖补装与旧 CLT AI Bridge 端口处理（人工验收）**：为不触发 UAC/重启你当前的伴侣，自动化只运行依赖检查单测、当前目录 `scripts/check-deps.mjs` 和 PowerShell 语法解析；03 启动器的真实交互仍需手动确认。验证：① 在测试副本（或临时改名一个直接依赖）模拟缺失/版本过期的 `node_modules`，运行 `03-启动完整功能伴侣.cmd`，应自动执行 `npm install` 并在完成后启动，而不是带着缺失的 `msedge-tts` 启动；离线且装包失败应有明确中文提示。② 保持正确版本占用 17891 的旧 CLT AI Bridge 运行，再运行 03：应提示旧 CLT AI Bridge 的 PID 并询问是否停止，拒绝时应退出且不修改它；停止后才启动新 AI Bridge。③ 让一个非 CLT 程序占用 17891：03 应报端口占用并退出，绝不停止该进程。若当前机器不需要重复启动，至少静态核对文件中“仅匹配 CLT AI 进程才提供停止选项”的逻辑，并记录未实测。
20. **v1.9.0 托盘伴侣、日志轮转与真实本机事件（人工验收）**：自动化仅验证了脚本 ASCII/PowerShell 语法、菜单/入口/参数静态断言、合成阈值快照、`eventlog.ps1` 自检、测试模式事件链路，以及独立的 WinForms 托盘图标/Timer/剪贴板/互斥量小烟测；**没有真实批准 UAC、没有实际点击 03 托盘菜单的重启/退出、没有向真实事件日志写入事件并等待其展示、也没有制造真实 CPU/温度/内存/磁盘阈值**。请按 [03 §9 第16–17步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 验证：① 03/VBS 的真实 UAC、无常驻 CMD/PowerShell 窗口、托盘图标、菜单项、单实例、日志目录与轮转、`Restart Companion`/`Quit CLT Companion`、宿主异常退出后 Node 的 `--parent-pid` 看门狗；② 在愿意写入测试记录的测试机用管理员终端执行 `eventcreate /T ERROR /ID 900 /L APPLICATION /SO "CLT Manual Test" /D "CLT manual acceptance event"`，确认新 Application Error 在几秒内以 `Windows Event Log` 进入 security 桶、来源「宿主」、不重放旧记录、不读 Security 日志、不读聊天/邮件/剪贴板；③ 只有实际持续命中阈值时才验证 `CLT Monitor` 告警、释放后重新布防与冷却，勿为验收制造高温或占满磁盘；④ 确认 IM/邮件/日历/剪贴板仍为模拟且整体标记「混合」；⑤ 验证 `Copy Shared Token`、`Open AI Console`、`Open Logs Folder` 可用，且日志/截图不含 token。若发现托盘初始化或 UAC 问题，记录 Windows 版本、是否管理员与 `companion.err.log`（不要附 token/个人正文）再修复。当前环境未执行这一步，`npm run verify` 的全部通过不等价于该人工验收通过。
21. **v1.10.0 纤维光场主题的最终观感与真实性能（人工验收）**：自动化只在 Chromium 中验证第 11 个架构选项的布局几何、玻璃面板/徽记 CSS、离屏纤维/珠链缓存计数、真实 `slot.pulse` 驱动的径向脉冲诊断计数、抽屉四段追踪与规则匹配高亮，以及切回 `orbital` 后这些分支关闭；**没有在真实 Wallpaper Engine 中评估其视觉强度、字体清晰度或长时间 GPU/CPU 占用**。请按 [03 §9 第18步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 在 WE 侧栏选择 `11 · 纤维光场`：分别用银白/余烬配色观察；等待或注入一条真实 warning/critical（勿用真实账号数据）检查爆发是否符合预期；悬停扇区检查局部纤维透镜；点击扇区检查 `TRACE` 与规则芯片；在 `static`/`eco`/`balanced` 与 10–20 秒持续运行下观察帧率和功耗；最后切回 `01 · 轨道中枢` 确认旧的布局/环样式与无追踪条恢复。若观感不理想或机器性能不足，保留默认主题并反馈具体场景即可；`fiber` 不改变默认值，也没有需要清理的数据。
22. **v1.10.0 的 WE 项目元数据同步（人工/安装检查）**：第 11 个主题需要既有 `layout_theme` 的选项和本地化文本一起更新；只覆盖 `wallpaper/assets` 会让 WE 侧栏仍只显示 10 个架构选项。本机 `project.json` 已用合并脚本更新并验证（79 properties、14 localization、106 token、11 个布局选项、Workshop/音频字段保留）。请在 WE 编辑器中重新打开/应用项目（必要时从托盘完全退出后重开），确认侧栏能看到 `11 · 纤维光场 / FIBER FIELD` 且切换到它后为新的宽环布局；若仍只看到 10 项，关闭编辑器后重新运行合并脚本再打开。旧主题和默认 `01 轨道中枢` 不需要迁移。v1.11.0 只同步壁纸运行资源，不改变 WE 元数据。
23. **v1.11.0 DeepSeek ASR 的真实识别与账户权限（人工验收）**：自动化只用 mock `/v1/tools/asr` 与浏览器 UI，**没有调用真实 DeepSeek，也没有打开真实麦克风完成人声转写**。请按 [03 §9 第19步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 在重启旧 `CLT Companion` 并加载 v1.11.0 后，使用当前已配置的 DeepSeek 厂商，把识别切为「云端识别」并保持“当前厂商”，确认自动语种/无模型提示与字段禁用；口述“你好，你叫什么名字”等无敏感短句，确认转写正确、回答针对该句、临时 WAV 删除，并自行留意 DeepSeek 按其官方时长计费与账户 ASR 权限。如返回 400/401/403/404/429/503/504，按 [08 §9.2](08-ai-bridge.md#92-常见问题) 排查 Base URL、Key/ASR 权限、限流与网络；切回「本机 Windows」确认不再上传。若真实云端质量仍不理想，记录原句/结果以评估本地 Whisper/SenseVoice 方案；不要把 API Key、真实口述或临时音频附到仓库/工单。
