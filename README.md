# CLT // ORBITAL — Live HUD Desktop

**黑底银白科幻圆环 · 条形码矩阵槽位 · 内环光丝流转 · 本地优先的 Wallpaper Engine Web 壁纸**

> 最终形态：**Wallpaper Engine Web 壁纸（Windows）**，纯前端静态资源、离线零构建依赖；真实系统遥测由**可选的本地 Companion Daemon**（`ws://127.0.0.1`）提供；复杂预设编辑由独立的 **Preset Studio** 离线完成。纯壁纸端不假设任何原生桌面权限，不包含任何可执行文件。

> **当前版本：v3.0.0**（单版本来源为 [package.json](package.json)）。本版把 Rust 伴侣升级为可执行本地动作的桌面助手：新增 10 类白名单动作（音量/静音/媒体键/电源计划/打开网址/Windows 设置/锁定/白名单应用与脚本）、原生确认框、审计日志与手动配置的自动化规则；**语言模型本身没有执行权限**，桌面语音与对话中的严格本地命令会先经过动作路由并要求原生确认。另新增可选原生 **Mini HUD**（380×92，置顶/鼠标穿透/全屏隐藏/可拖动；托盘与 Companion Center 均可开关）、开始菜单快捷方式与可用的卸载脚本、托盘菜单中的登录自启动选项，以及 `--check-update` 显式版本检查与 Releases 页面入口。v2.6.0 的独立 GUI 可执行入口、v2.5.0 的单进程/单托盘、v2.4.0 的 Companion Center 与所有 Wallpaper Engine HUD/AI 功能保持不变。动作与自动化见 [docs/13](docs/13-native-actions.md)，迷你 HUD 与桌面应用化见 [docs/14](docs/14-native-hud-and-desktop.md)。
>
> **v2.6.0 历史说明：**（单版本来源为 [package.json](package.json)）。本版把正式入口改成**独立的 Windows GUI 可执行文件**：release 构建为 GUI 子系统，直接双击 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`（或安装器创建的桌面 **`CLT ORBITAL`** 快捷方式）就会请求 UAC、打开 Companion Center 与托盘并启动单进程本地服务，**不再需要点击 cmd/VBS**。无参数启动等价于 `--tray`；安装器在 exe 旁与 `%LOCALAPPDATA%\CLT-ORBITAL\` 写入经过校验的 `project-root.txt`，所以从桌面/任意位置双击都能定位项目资源。`03` 脚本仅保留兼容；`--version`、`--help`、`--once` 与手动服务模式仍可在终端/管道中使用。v2.5.0 的**单进程、单托盘图标、同 PID 重启服务**，v2.4.0 的原创品牌图标与原生 Companion Center、v2.3.0 的 **SHIPBOARD 舰载终端主题**（OXIDE / HARBOUR / DRIFT）、v2.2.0 的**网络观测站**、v2.1.0 的 **64 路全实时矩阵**与 v2.0.0 的**原生 Rust 单可执行后台**全部保留。入口、窗口与权限边界见 [原生伴侣界面（v2.6.0）](docs/12-companion-ui.md)。

![CLT // ORBITAL 默认 2560×1440 画面](docs/screenshots/wallpaper-2560x1440.png)

| 64 路全实时矩阵 · 本地伴侣在线（实机数据） | 64 路全实时矩阵 · 无数据源（全部 `--`） |
|---|---|
| ![64 路全实时矩阵实机连接](docs/screenshots/realtime-64-live.png) | ![64 路全实时矩阵离线](docs/screenshots/realtime-64-offline.png) |

| 网络观测站 · 出口审计（DRY RUN 示例） | NextTrace 路径追踪（DRY RUN 示例） |
|---|---|
| ![](docs/screenshots/network-observatory.png) | ![](docs/screenshots/nexttrace-route.png) |

| SHIPBOARD · OXIDE（HUD） | SHIPBOARD · HARBOUR（HUD） | SHIPBOARD · DRIFT（HUD） |
|---|---|---|
| ![SHIPBOARD OXIDE](docs/screenshots/shipboard-oxide.png) | ![SHIPBOARD HARBOUR](docs/screenshots/shipboard-harbour.png) | ![SHIPBOARD DRIFT](docs/screenshots/shipboard-drift.png) |

| SHIPBOARD OXIDE · 网络观测站（DRY RUN） | SHIPBOARD · Preset Studio | AI 控制台 · HARBOUR / DRIFT |
|---|---|---|
| ![SHIPBOARD 网络观测站](docs/screenshots/shipboard-network.png) | ![SHIPBOARD Studio](docs/screenshots/studio-shipboard.png) | ![AI 控制台 HARBOUR](docs/screenshots/ai-console-harbour.png) ![AI 控制台 DRIFT](docs/screenshots/ai-console-drift.png) |

| Companion Center · 单进程服务运行中（v3.0.0） | Companion Center · 服务失败/停止（v3.0.0） |
|---|---|
| ![Companion Center 运行中](docs/screenshots/companion-center.png) | ![Companion Center 离线](docs/screenshots/companion-center-offline.png) |

| 动作中心 · 原生动作与自动化（v3.0.0，dry-run 演示） | 原生迷你 HUD · 实时遥测摘要（v3.0.0） |
|---|---|
| ![动作中心](docs/screenshots/actions-console.png) | ![原生迷你 HUD](docs/screenshots/companion-mini-hud.png) |

## 版本与更新

- **当前版本：`v3.0.0`**。版本号由 [package.json](package.json) 统一提供，显示在 HUD 顶栏与底栏、Preset Studio 顶栏、AI 控制台顶栏、Companion Center，并写入伴侣 / AI Bridge 的日志与 `hello`。
- **每次用户可见的更新都必须递增版本号**，不能只改代码：修复用 `npm run version:patch`，新功能用 `npm run version:minor`，不兼容变更用 `npm run version:major`。这些命令会同步 [package.json](package.json) 与 [package-lock.json](package-lock.json)，不自动创建 Git 提交或标签。
- 版本递增后必须重新执行 `npm run build` 和 `npm run verify`，再同步本机 WE 项目资源；交付说明、验证报告与带版本的截图应写明对应版本。进入下一轮更新前先递增版本，用户即可从 HUD 顶栏/底栏直接确认是否已更新。

### v2.0.0 默认入口与升级前必读

- **默认运行方式**：直接双击安装目录 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`，或双击桌面 **`CLT ORBITAL`** 快捷方式。release 是 Windows GUI 子系统，双击没有控制台窗口、无参数即完整 Companion（等价于 `--tray`），首次启动自动请求 UAC，随后打开 Companion Center 并驻留托盘。v2.5.0 起托盘宿主与本地服务在**同一个进程**内运行（界面主线程 + 服务线程和独立 Tokio runtime），不再拉起第二个 `clt-backend.exe`。`03-启动完整功能伴侣.cmd` / `.vbs` 仍可启动同一程序，但仅保留为兼容入口。运行时不需要 Node.js、PowerShell、WinForms、Python 或外部语音 helper 进程。
- **首次或重建后安装**：在项目目录运行 `npm run rust:build` 与 `npm run rust:install`。安装脚本把 release 可执行文件复制到 `%LOCALAPPDATA%\CLT-ORBITAL\bin\`（避免工作区若带 Low Integrity 标签时影响托盘/UIPI），写入两层 `project-root.txt` 提示（exe 同目录与 `%LOCALAPPDATA%\CLT-ORBITAL\`），创建桌面与开始菜单 `CLT ORBITAL.lnk`、开始菜单 `Uninstall CLT ORBITAL.lnk`，复制 `uninstall.ps1`，并验证已安装程序能报告当前版本。卸载用开始菜单入口或 `npm run rust:uninstall`（默认保留 `%APPDATA%\CLT-ORBITAL` 的用户配置，`-Purge` 才删除）。已安装的 exe 因此可从任意位置双击；若移动了项目目录，重新运行 `npm run rust:install` 刷新提示（或设置 `CLT_PROJECT_ROOT`）。不需要 Rust 工具链即可运行已安装的 exe，只在重新构建时需要。
- **先退出旧托盘**：升级时先从旧 `CLT Companion` 托盘菜单选 `Quit CLT Companion`，再双击新版 exe/快捷方式（或兼容的 03）启动。v3.0.0 安装器遇到仍在运行的已安装 Rust exe 时，会先把旧文件重命名为 `clt-backend.old-<时间戳>.exe` 再安装到稳定路径；旧进程继续运行，退出旧托盘后重新双击新快捷方式即加载新版。旧 Node 托盘和 Rust 启动器共用同一个单实例互斥量；若旧托盘仍在运行，新启动实例会按设计直接退出，不会热替换或自动杀掉旧进程。旧 Node/PowerShell 后台不会被本版安装或验证自动停止。
- **配置与 token 不迁移**：继续使用项目根目录的 `.clt-process-token`，AI 配置/模型缓存仍为 `%APPDATA%\CLT-ORBITAL\ai-config.json` 与 `ai-models.json`，日志仍为 `%LOCALAPPDATA%\CLT-ORBITAL\logs\companion.log` / `companion.err.log`（宿主每次启动轮转，各保留 5 份；同一次运行内的“重启服务”追加到当前日志）。已有 DeepSeek/其他厂商 Key 与语音设置保持原值。
- **Node/PowerShell 源保留为回退**：`companion/` 与 `ai/*.mjs` 仍可手动运行用于对照或回滚；下文凡提到 WinForms/PowerShell helper/Node 的段落是保留下来的 legacy 行为说明，默认 Rust 伴侣已不使用它们。原生实现、功能映射、验证证据和已知限制见 [docs/09](docs/09-rust-backend-migration.md)。

### v2.1.0 新增：64 路全实时矩阵（无模拟）

- **在哪里选**：Wallpaper Engine 侧栏 →「槽位映射 → 槽位预设」选择 **全实时 64 路 · 无模拟**（`slot_preset=realtime64`）；Preset Studio 的槽位页有「全实时 64」按钮，完整预设里也有「64 路全实时矩阵 / REALTIME MATRIX 64」。
- **64 个通道怎么组成（互不重复）**：14 个系统指标（CPU/GPU/显存/内存/磁盘容量/磁盘读/磁盘写/下行/上行/延迟/抖动/进程数/端口数/在线时间）+ 16 个逻辑处理器逐核负载（`CORE 01…16`）+ 34 个 CPU 耗尽排名进程（`RANK 01…34`）。通道 id、标签、短标签与真实数据源身份在构建时和单元测试中逐一验证唯一；不使用预留/待命通道，也不使用温度、电池等在本机可能不存在的传感器。
- **实时性**：遥测仍由本地伴侣通过 `ws://127.0.0.1` 推送；Rust 与 Node 回退都新增 `metrics.cpuCoreLoads`（按逻辑处理器的即时负载）并把 Top 进程从 28 行扩展到 40 行，前端对每 2 秒的新快照刷新。逐核/进程排名只接受 `source=live` 的快照，模拟快照不含这些字段。
- **强制性**：选定 `realtime64` 后即使 `slot_count` 填 24 或 `simulation_fallback` 为真，也固定显示 64 槽并强制 `companion.fallbackSimulation=false`。自定义槽位 JSON 仍可覆盖绑定内容，但不会解除 64 槽/无模拟约束。
- **离线和断连行为**：未启用本地伴侣、token 错误或连接断开后，64 个通道全部显示 `--`；面板来源显示「无遥测源」，顶栏为「无遥测 · 等待伴侣」，不会显示 `0%`/`0 B/s` 等占位读数，也不会启动模拟器或保留模拟事件。严格模式切换时会立即清除已有 `origin=sim` 历史事件。
- **使用前提**：通过完整功能入口（直接双击已安装 exe / `CLT ORBITAL` 快捷方式，或兼容的 03）启动已安装的 Rust 后台，并在 WE 侧栏开启 `companion_enabled` 并填入同一个共享 token（托盘菜单 `Copy Shared Token`）。本机 16 线程主机可填满 16 个逐核通道；如果目标机逻辑处理器少于 16 个，多出的核心通道会诚实显示 `--`，不会伪造读数。
- **升级当前运行中的后台**：v2.1.0 之前的伴侣不提供 `cpuCoreLoads` 且只发送 28 行进程，也**不会热加载**新代码；请先从旧 `CLT Companion` 托盘菜单退出，再启动新版（双击 exe/快捷方式；03 仍兼容）加载 v2.1.0 Rust 后台，然后在 Wallpaper Engine 中重新打开/应用项目以加载新资源和侧栏选项。旧进程存在时本项目的脚本不会自动结束或替换它。
- **数据真实性边界**：64 个通道显示的是本机采集值或「无数据」；没有模拟值。系统的通知/IM/邮件等事件桶不包含在此预设中（本预设 64 槽全部是遥测/进程源）。

### v2.2.0 新增：网络观测站（EXIT / ROUTE）

- **入口**：打开右侧「网络流量 → 网络诊断与详情」，弹窗顶部新增 `LINK / EXIT AUDIT / ROUTE` 三个标签页。旧的链路诊断、五个即时探针与结果历史保持不变。
- **出口审计（EXIT AUDIT）**：点击后才查询固定的三个出口 IP 服务 `ipwho.is`、`ip.sb`、`myip.ipip.net`，同时读取本机网卡/默认路由源地址/DNS、环境变量代理、WinINET 系统代理、PAC 与隧道适配器；对每个系统 DNS 服务器向 `whoami.akamai.net` 发送一次 DNS 出站查询，并用返回的解析器出口 IP 比对 ASN。界面给出 IPv4/IPv6、多源出口是否一致、hosting 类型、路由源是否与主网卡不同、DNS 是否与出口同网等**证据信号**。
- **真实性边界**：出口审计不会宣称“已确认 VPN”。不同网站/游戏使用不同 IP 库与检测策略；本工具展示的是第三方 IP 库分类与本地网络事实，`net_audit_not_verdict` 明确说明。DNS 出站是针对性检查，不等同于完整浏览器 DoH/DNS 泄漏审计。
- **线路质量**：EXIT 标签页可发起 10 次采样，分别测默认网关、`CLT_NET_PROBE_HOST`（默认 `223.5.5.5`）与可选自定义目标，显示真实 RTT/丢包/抖动/源地址；若加速器只接管指定进程/端口，本探测可能绕过加速隧道，界面会明确提示。
- **NextTrace（可选外挂）**：用户自行安装 NextTrace 后，Rust 后台在启动时通过 PATH/常见安装位置检测（也可用 `--nexttrace-bin` 或 `CLT_NEXTTRACE_BIN` 指定）；ROUTE 标签页显示版本、目标输入与 GeoIP 开关，执行 `--json` 传统 traceroute 并解析跳点、ASN、地理、RTT/丢包。**不随项目分发或自动下载 NextTrace**（上游为 GPL-3.0 且 Windows 支持实验性）；仅传 ICMP 参数，不自动安装 WinDivert 或提升权限；GeoIP 默认关闭，开启时明确提示会向 NextTrace 相关服务发送跳点 IP。
- **隐私与权限**：所有新动作都需要已连接、带共享 token 且 Origin 可信的本地伴侣；仅 Rust v2.2+ 后台提供，Node legacy 回退的新标签页会如实显示不可用，不会伪造结果。结果只在内存中显示，不落盘、不写日志；代理 URL 中的凭据在 Rust 端脱敏；不读取浏览器历史/剪贴板/抓包。
- **升级提示**：旧伴侣不会热加载 v2.2.0。先从旧 `CLT Companion` 托盘退出，重新启动已安装的 v2.2.0 Rust 后台（直接双击 exe/快捷方式；03 仍兼容）；如果新装 NextTrace，需再重启一次后台完成检测，并在 Wallpaper Engine 中重新打开/应用项目以加载新前端资源。详细说明见 [docs/10-network-observatory.md](docs/10-network-observatory.md)。

### v2.3.0 新增：SHIPBOARD 舰载终端主题（三端 × 三舰系）

- **两套皮肤、三套舰系**：`appearance.skin` 在原有 `orbital`（经典银白）之外新增 `shipboard`；`appearance.theme` 在原有 silver/frost/gold/ember/violet 之外新增 **OXIDE 绛红舰系**、**HARBOUR 冷蓝旗舰**、**DRIFT 橙棕货船**。皮肤决定结构与材质，配色仍是独立轴；两轴可以自由组合。默认值不变：HUD 仍是 `silver + orbital`。
- **HUD**：六块面板改为深色 MFD 板 + 舰系识别色标题带 + 切角细框 + 方形状态灯；顶栏/底栏变成命令与状态轨；主圆环仍保留，配色随舰系切换。11 套布局架构、全部槽位/数据绑定、静态档与 FPS 预算保持不变。网络观测站（LINK / EXIT AUDIT / ROUTE）的标题、卡片、出口状态、信号与质量块同步换装，**DRY RUN 标记与“不是 VPN 最终判定”的边界文案原样保留**。
- **Preset Studio**：顶栏新增独立的「界面」下拉（`ORBITAL / OXIDE / HARBOUR / DRIFT`，本地保存，默认 OXIDE，不影响导出）；外观页新增「界面皮肤」两卡片与三张舰系配色卡（点击舰系自动切到 SHIPBOARD）；新增完整预设 **舰载终端 · OXIDE / HARBOUR / DRIFT**；HUD 预览 iframe 实时显示皮肤与舰系。
- **AI 控制台**：默认 OXIDE；顶栏「界面」下拉可切换 `OXIDE / HARBOUR / DRIFT / ORBITAL` 并本地持久化（≤760px 自动收起）。解锁门、Provider/模型/流式对话、桌面语音与所有 API 不变；主题不修改配置、Key、模型或聊天内容。
- **配色与可读性**：舰系识别色（标题带/选中态/环）与语义状态色（绿=正常、琥珀=注意/不确定、红=严重告警）分离；三套舰系的主文字/面板、次级文字与状态色都通过对比度单测。字体继续使用本地 Rajdhani / JetBrains Mono（DRIFT 预设用 Share Tech Mono），不新增字体、图片、依赖或外部请求。
- **WE 与配置**：新增 WE 属性 `skin`；主题选项顺序为 `silver, frost, gold, ember, violet, oxide, harbour, drift, custom`；生成源 **79 个属性条目 / 59 个可交互输入 / 10 个 combo**，本机 WE 合并后含 `schemecolor` 共 80 个属性；14 个语言区域块、**113 个 `user_*` token**；全部 10 个翻译包已补齐新标签。升级必须重新合并 `project.json`（[03](docs/03-wallpaper-engine-integration.md) 有步骤）。
- **升级提示**：前端主题只需同步 `wallpaper/` 与新 `project.json`；AI 控制台与 Rust 后台的 `2.3.0` 版本仍需重新安装/启动后台后才一致。旧伴侣不会热加载；先在旧托盘退出，再启动新版 exe/快捷方式（03 仍兼容）。本机已安装 `clt-backend 2.3.0`。完整设计、令牌、扩展规则与限制见 [docs/11-shipboard-theme.md](docs/11-shipboard-theme.md)。

### v3.0.0 新增：原生动作、自动化、迷你 HUD 与正式桌面应用化

- **原生动作层（`actions.rs`）**：新增白名单动作目录 `setVolume`、`setMute`、`toggleMute`、`mediaKey`、`setPowerPlan`、`openUrl`、`openSettings`、`lockWorkstation`、`openApp`、`runScript`。每个请求按固定字段校验；`openApp`/`runScript` 只能引用本机 `actions.json` 的 `apps`/`scripts` 白名单，API 与 AI 不能新增白名单项；`runScript` 仅允许 `.ps1` / `.exe`，并继承伴侣管理员权限、每次执行都显示危险提示。
- **原生确认与审计**：控制台按钮、`POST /api/actions/run`、聊天命令和桌面语音命令在真正执行前都弹出真实 Windows `MessageBoxW`（默认“否”），共享 token 不能绕过；同一时刻只允许一个待确认动作。接受、取消、成功、失败全部写入本地 `%APPDATA%\CLT-ORBITAL\actions-audit.log`（JSONL，约 2 MB 轮转为 `.1`）；`openUrl` 的审计摘要会移除查询串与 fragment。`--dry-run-controls` 下动作只做无副作用演练并标注 `DRY RUN`。
- **自动化规则**：`%APPDATA%\CLT-ORBITAL\actions.json`（`CLT_ACTIONS_CONFIG` 或 `--actions-config` 可覆盖）可配置 12 个遥测指标或 `processRunning` 条件、`forMs` 持续窗口、`cooldownMs` 冷却与白名单动作。规则只有同时打开 `automationEnabled` 与自身 `enabled` 才运行；默认示例全部停用。规则是用户手动编辑配置的预授权自动化，**AI、动作中心和 HTTP API 都不能创建或启用规则**。API 提供 `GET /api/actions`、`POST /api/actions/run`、`POST /api/actions/reload`，均沿用回环、Origin 过滤与共享 token。
- **AI / 语音可以发起动作，但模型没有权限**：`POST /api/chat` 在调用语言模型之前先匹配严格本地指令，例如“把音量调到 35”“静音”“切换到节能模式”“锁定电脑”“打开 https://example.com”“打开应用 notepad”“运行脚本 cleanup”。匹配后由动作引擎确认并执行，不依赖 API Key；结果以正常 NDJSON `delta`/`done`（`provider=local`）返回，控制台/HUD/语音播报状态不变。未匹配的文本才发给所选语言模型，模型本身不能执行系统动作。云端 STT 设置仍按识别设置决定转写阶段是否上传临时录音。
- **动作中心（AI 控制台内）**：Companion Center 新增“动作中心”按钮、托盘新增 `Open Actions Center`，打开本地 AI 控制台的 `#actions` 动作面板，提供音量/静音/媒体/电源计划/设置页/URL/锁定、白名单应用与脚本按钮、规则状态、最近审计、配置路径与命令示例。默认关闭的“动作中心”面板只在 Rust 后端且已启用动作时显示操作控件；legacy Node 后端会明确显示不支持。截图见上方与 [docs/13](docs/13-native-actions.md)。
- **原生迷你 HUD（`CltMiniHud`）**：同一 `clt-backend.exe` 的 Win32 主线程绘制，默认 380×92 px（100% DPI），显示 CPU、MEM、GPU 与下行网速；`WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE`，可置顶、可鼠标穿透，关闭穿透后可拖动并记住位置，全屏前台窗口覆盖所在显示器时自动隐藏（排除桌面/任务栏 Shell 类）。偏好存于 `%LOCALAPPDATA%\CLT-ORBITAL\ui.json`，默认 `miniHud=false`。Companion Center“迷你 HUD”按钮或托盘菜单可切换，并可从托盘调整穿透/置顶/全屏隐藏。截图见上方与 [docs/14](docs/14-native-hud-and-desktop.md)。
- **正式桌面应用化**：`npm run rust:install` 现在同时创建桌面 `CLT ORBITAL.lnk`、开始菜单 `CLT ORBITAL.lnk` 与 `Uninstall CLT ORBITAL.lnk`，并复制 `uninstall.ps1`。`npm run rust:uninstall` 或开始菜单卸载入口会先检查正在运行的进程；默认移除 `%LOCALAPPDATA%\CLT-ORBITAL\` 与快捷方式，保留 `%APPDATA%\CLT-ORBITAL\` 的 AI/动作配置与审计，`-Purge` 才删除用户配置。**升级正在运行的旧版**时，安装器把旧 exe 重命名为 `clt-backend.old-<时间戳>.exe` 后把新版本写入稳定路径，旧进程不会被结束；退出旧托盘后重新双击快捷方式即可加载新版本。
- **登录自启动与版本检查**：托盘菜单 `Auto-start at logon` 在确认后创建/删除计划任务 `CLT ORBITAL Companion`（当前用户、`ONLOGON`、`HIGHEST`，以无 UAC 的 `--tray` 启动已安装 exe；仅 release 开放；默认关闭）。`clt-backend.exe --check-update` 是唯一的 GitHub 联网检查入口（显式运行，打印当前/最新 Release；不会自动下载）；托盘 `Open Releases Page` 只打开发布页。本机实测该命令时仓库尚无已发布 Release，因此如实输出“未找到已发布的 GitHub Release”。
- **升级**：先退出旧 `CLT Companion` 托盘再运行 `npm run rust:build && npm run rust:install` 并重新双击快捷方式（若旧进程仍在运行，安装器会安全替换文件但不会结束它）。本版不新增 WE 属性；同步构建后的 `wallpaper/` 静态资源即可。完整动作/自动化说明见 [docs/13](docs/13-native-actions.md)，迷你 HUD、安装/卸载/自启动/更新检查与人工确认项见 [docs/14](docs/14-native-hud-and-desktop.md)，验证结果见 [docs/07](docs/07-verification.md)。

### v2.6.0（历史）：独立 GUI EXE，直接双击启动

- **release 即 GUI 程序**：`rust/clt-backend` 只在 release 使用 `windows_subsystem = "windows"`（GUI 子系统）；调试构建仍是 console 子系统供测试。release 的 PE 子系统实测为 **2 (GUI)**，双击不会闪出控制台窗口。
- **无参数 = 完整 Companion**：直接双击已安装的 `clt-backend.exe`，不传任何参数，即自动走 `--tray`：按需请求 UAC、单实例检查、显示 Companion Center、注册唯一一枚品牌托盘图标并启动同进程本地服务。显式 `--tray`（`03`、VBS、UAC 自我提升）仍是同一条路径。
- **安装器提供定位提示与桌面快捷方式**：`npm run rust:install` 在 `%LOCALAPPDATA%\CLT-ORBITAL\bin\project-root.txt` 与 `%LOCALAPPDATA%\CLT-ORBITAL\project-root.txt` 写入项目根，并在当前用户桌面创建 **`CLT ORBITAL.lnk`**（目标 = 已安装 exe、工作目录 = 项目根、图标 = exe）。启动器按 `CLT_PROJECT_ROOT` → 工作目录 → exe 目录 → exe 旁的 hint → exe 祖先 → 用户级 hint 的优先级寻找项目根，并校验 `ai/admin.html` 与 `ai/admin.js`；移动项目后重新运行安装即可。`CLT_SKIP_SHORTCUT=1` 可跳过快捷方式。
- **`03` 只保留兼容**：`03-启动完整功能伴侣.cmd` / `.vbs` 继续以无窗口方式调用已安装 exe 的 `--tray`，功能和单进程架构不变。推荐入口改为 exe/快捷方式。
- **CLI 仍可用**：`--version`、`--help`、`--once` 和手动服务模式在 release GUI 构建中通过管道/重定向输出正常；从已有终端直接运行时附着到父控制台。PowerShell 的 GUI 程序命令替换不会自动等待，脚本中请用 `& exe --version | Out-String`、`Start-Process -Wait -RedirectStandardOutput` 或 `npm run rust:run -- --version`。
- **升级**：先退出旧托盘，运行 `npm run rust:build && npm run rust:install`（会打印桌面快捷方式路径），然后直接双击 **`CLT ORBITAL`** 快捷方式或已安装 exe。本版不新增 WE 属性；同步构建后的 `wallpaper/` 静态资源即可。完整入口、限制与验证见 [docs/12](docs/12-companion-ui.md)。

### v2.5.0 新增：一个 EXE、一个进程、一枚托盘图标

- **真正的单进程**：`clt-backend.exe --tray` 同时承载 Win32 消息循环/Companion Center 主线程与本地服务线程（本地 WebSocket、AI Bridge、遥测、通知、事件日志、语音）。不再创建子进程；任务管理器只显示一个 `clt-backend.exe`，`SERVICE LINK` 卡显示同一个 PID 并标注“同进程”。
- **同一进程内重启**：`重启服务` 会取消旧服务的取消令牌，关闭 WebSocket/HTTP、AI Bridge 与语音线程，回收遥测/通知/事件日志线程，然后在同一进程/同一 PID 下重新启动服务并重新绑定端口。正在连接的 HUD WebSocket 会收到 `1001 companion restarting` 关闭帧。端口冲突等启动失败会进入 `OFFLINE`、禁用 AI 控制台按钮，修复冲突后再次点击“重启服务”即可恢复。
- **一枚托盘图标**：Rust 伴侣只注册一枚品牌图标（Companion Center 的托盘宿主）。v2.4.0 仍然存在的独立 AI 语音托盘图标不再由默认 Rust 伴侣创建；`Ctrl+Alt+Space` 全局热键、HUD 的 **AI OFF/ON** 按钮、AI 控制台的语音设置与试听仍然全部可用。legacy Node 回退的 PowerShell 语音 helper 仍保留自己的托盘图标，但默认 Rust 伴侣（含 v2.6.0 独立 exe 入口）不使用它。
- **关闭、退出与日志**：关闭窗口只隐藏；托盘单击/双击或右键 `Open Companion Center` 可重新打开。退出伴侣会取消服务并结束这一个进程。日志在宿主每次启动时轮转一次（每个流保留最近 5 份）；同一次运行内重启服务继续追加当前 `companion.log`，`companion.err.log` 保留 panic 诊断。
- **升级**：先退出旧 `CLT Companion` 托盘，运行 `npm run rust:build && npm run rust:install`，再启动新版（v2.6.0 起直接双击 exe/快捷方式；03 仍兼容）。本版不新增 WE 属性；同步构建后的 `wallpaper/` 静态资源即可。完整界面与限制见 [docs/12](docs/12-companion-ui.md)。

### v2.4.0（历史）：品牌图标与 Companion Center 首次引入

> v2.4.0 采用“托盘宿主 + 后台服务子进程”的双进程宿主设计；**v2.5.0 已改为单进程**。以下条目中关于两个进程、子进程和控制台清理的描述仅作历史对照。

- **原创图标**：[`clt-orbital.ico`](rust/clt-backend/assets/clt-orbital.ico) 含 16–256 px 九种尺寸，由 `build.rs` 通过 `winresource` 嵌入 EXE（资源 ID 1）并写入版本信息；EXE、托盘、任务栏和窗口共用同一枚舰载仪表图标，旧的默认 “i” 图标不再使用。
- **可见的原生窗口**：`--tray` 启动器现在会自动打开 **Companion Center**（Win32/GDI 自绘，不引入 WebView/Electron）。关闭按钮只隐藏窗口，伴侣继续驻留托盘；再单击/双击托盘图标，或从右键菜单选 `Open Companion Center` 即可打开。面板固定使用 OXIDE 配色的 SHIPBOARD 视觉，不会改变 HUD 的皮肤/主题。
- **窗口内容（v2.4.0 历史）**：`SERVICE LINK` 卡显示后台服务运行状态与 PID、`ws://127.0.0.1:17890` / `http://127.0.0.1:17891`、共享令牌掩码和“仅本机回环 / 不发云 / 令牌鉴权”边界；当时下方解释宿主与服务两个进程的分工。服务停止时卡片变为 `OFFLINE`、状态提示、AI 控制台按钮禁用。
- **五个操作（v2.4.0 历史）**：打开 AI 控制台、复制共享令牌、打开日志、重启服务、退出伴侣。复制令牌只在用户点击时写入系统剪贴板，面板不显示明文、不写日志；v2.4.0 时退出伴侣会停止服务子进程并释放端口，与“关闭窗口”明确区分；v2.5.0 起改为结束唯一的进程。
- **不再默认露出控制台（v2.4.0 历史）**：`03` / VBS 仍以 `wscript` 无窗口启动；`--tray` 进程在独自拥有控制台时自动隐藏它，v2.4.0 的后台服务子进程用 `CREATE_NO_WINDOW` 启动。直接运行 `clt-backend.exe`（不带 `--tray`）仍是手动诊断控制台模式。
- **v2.4.0 的双进程实现（历史）**：当时宿主进程负责窗口、托盘、单实例和子进程看护；后台服务是同一个已安装 EXE 的子进程，负责遥测、AI Bridge、语音与事件采集。**v2.5.0 已改为单进程**，当前版本不再有第二个 `clt-backend.exe`，也不再为托盘后台服务使用 `--parent-pid` 看门狗。
- **仍然需要 UAC，仍未签名**：完整模式继续请求管理员权限，release 没有 Authenticode 证书，Windows 可能显示“未知发布者”；SmartScreen 的提示不会被本应用绕过。安装位置仍在 `%LOCALAPPDATA%\CLT-ORBITAL\bin\`（若从带 Low Integrity 标签的目录直接运行调试产物，托盘注册会被 Windows 以错误 5 拒绝）。详细限制见 [docs/12](docs/12-companion-ui.md)。
- **升级**：先退出旧 `CLT Companion` 托盘，运行 `npm run rust:build && npm run rust:install`，再运行 `03`。本版不新增 WE 属性；同步构建后的 `wallpaper/` 静态资源即可。

## 语言支持

- 壁纸运行时、WE 侧栏属性与模拟事件支持 **12 种语言**（采用 Wallpaper Engine 官方翻译指南列出的 Steam 前 12 大语言）：English、简体中文、Русский、Español、Português、Deutsch、日本語、Français、Polski、한국어、Türkçe、繁體中文。
- **切换方式**：在 Wallpaper Engine 的 `Settings → General → Language` 选择语言后，壁纸会通过 `applyGeneralProperties({ language })` 实时更新；侧栏属性标签则由 WE 根据同一个设置自动选择 `general.localization` 中的译文。浏览器离线预览跟随 `navigator.language`；自动测试可通过 `__CLT_WE__.applyGeneralProperties({ language })` 指定语言。
- 未在本次 12 种语言内的 WE 语言代码按官方建议回退到 English。玩家在 Preset Studio 或 `slots_json` 里自定义的名称、真实通知/媒体原文不会被自动翻译；预置槽位标签、指标/事件桶名称、UI、内置规则名、告警提示和模拟事件内容均有本地化。
- 本次多语言范围是**壁纸本体与 WE 侧栏**。Preset Studio、AI 控制台和 Rust 伴侣托盘菜单的自身界面仍以中文为主；AI 回答会遵循用户语言。品牌名、CPU/GPU/FPS 等缩写与科幻装饰标记保留原文。

![日语界面示例：1920×1080，6 个面板与 5 条信号行](docs/screenshots/localization-ja.png)

## 支持作者

CLT // ORBITAL 的壁纸本体、Preset Studio、本地伴侣与 AI 接入都可以完整使用，不设付费墙。如果这个项目对你有帮助，可以选择性支持后续开发：

- ☕ [Buy Me a Coffee](https://buymeacoffee.com/gugugubear)
- [Ko-fi](https://ko-fi.com/gugugubear)

这些链接**只会在你明确点击后**打开：WE 会把它显示在右侧栏顶部的支持说明中，并在打开浏览器前要求确认；壁纸页面自身不会打开浏览器或请求外链。README、Preset Studio 和 AI 控制台中的链接同样在新标签页打开，并带 `rel="noopener noreferrer"`；不点击不会产生任何外部网络请求。

## 交付地图

| 交付 | 位置 |
|---|---|
| **1. 总体架构**（壳层 / 采集 Adapter / 事件总线 / Ring Buffer / 渲染引擎职责） | [docs/01-architecture.md](docs/01-architecture.md) |
| **2. 自定义配置 Schema**（配置字段、校验、WE 属性映射、导入导出） | [docs/02-config-schema.md](docs/02-config-schema.md) · [schema/hud-config.schema.json](schema/hud-config.schema.json) |
| **3. 可运行核心原型** | [wallpaper/](wallpaper/)（WE 运行时）· [studio/](studio/)（Preset Studio）· 本 README 的“快速开始” |
| **4. 平台接入与坑点** | [docs/06-platform-pitfalls.md](docs/06-platform-pitfalls.md) · [docs/03-wallpaper-engine-integration.md](docs/03-wallpaper-engine-integration.md) |
| WE 项目目录结构、完整 `project.json`、监听与降级核心代码 | [docs/03-wallpaper-engine-integration.md](docs/03-wallpaper-engine-integration.md) · [project.json](project.json) |
| **v2.0.0 默认原生 Rust 后台**（架构、安装、功能等价、验证与限制） | [docs/09-rust-backend-migration.md](docs/09-rust-backend-migration.md) · [rust/README.md](rust/README.md) · [rust/](rust/) |
| **网络观测站（v2.2.0）**：出口 IP / 代理 / DNS 出站审计、线路质量与 NextTrace 可选外挂 | [docs/10-network-observatory.md](docs/10-network-observatory.md) |
| **SHIPBOARD 舰载终端主题（v2.3.0）**：两套皮肤、三套舰系、三端换装、配置/WE/测试与边界 | [docs/11-shipboard-theme.md](docs/11-shipboard-theme.md) |
| **原生伴侣界面（v2.6.0 起；v3.0.0 扩展）**：独立 GUI exe/快捷方式、项目根 hint、单进程 Companion Center（7 按钮）、迷你 HUD、权限与限制 | [docs/12-companion-ui.md](docs/12-companion-ui.md) |
| **原生动作与自动化（v3.0.0）**：10 类白名单动作、原生确认/审计、规则引擎、AI/语音本地命令路由与 API | [docs/13-native-actions.md](docs/13-native-actions.md) |
| **迷你 HUD 与桌面应用化（v3.0.0）**：380×92 原生悬浮 HUD、开始菜单/卸载脚本、登录自启动、版本检查 | [docs/14-native-hud-and-desktop.md](docs/14-native-hud-and-desktop.md) |
| 本地伴侣协议、运行、安全与扩展（默认 Rust；Node/PowerShell 回退说明保留） | [docs/04-companion-daemon.md](docs/04-companion-daemon.md) · [companion/](companion/) |
| 本地 AI Bridge：多厂商密钥、模型列表自动刷新、语音控制台与 HUD 状态（默认 Rust；网页与 API 保持） | [docs/08-ai-bridge.md](docs/08-ai-bridge.md) · [ai/](ai/) |
| 创意工坊上架自检清单 + 中英文描述文案 + 缩略图 | [docs/05-workshop-checklist.md](docs/05-workshop-checklist.md) · [store-preview.png](store-preview.png) |
| 自动化验证报告（命令、结果、数据点、未自动化项） | [docs/07-verification.md](docs/07-verification.md) · [docs/e2e-results.json](docs/e2e-results.json) · [docs/ai-e2e-results.json](docs/ai-e2e-results.json) |
| 功能截图 | [docs/screenshots/](docs/screenshots/) |

## 它是什么（以及不是什么）

**是**：一个可导入 Wallpaper Engine 的完整 Web 壁纸原型（WE 侧栏 **59** 个实时生效的输入属性，另有支持说明等分组/说明项，共 **79** 个属性条目；原有 ORBITAL 与新增 SHIPBOARD 皮肤、OXIDE/HARBOUR/DRIFT 三套舰系）、一个可离线运行的 Preset Studio 预设编辑器、以及一个可选的本地真实遥测伴侣。

**不是 / 不做假设**：

- 网页沙盒里**没有** CPU/GPU/内存/进程/通知/剪贴板的原生读取 API。因此默认开箱即用状态使用 **音频频谱 + 媒体信息 + 明确标注为「模拟」的系统遥测与消息流**；连接可选伴侣后，CPU/GPU/显存/内存/磁盘/网络/端口/进程/前台窗口切换为**真实遥测**。Windows 系统通知默认仍为模拟信号；只有用伴侣的 `--notifications`（或会自动带上它的完整功能启动器）显式开启、并授予 Windows 通知访问权限后，才会把启动后新到的 Toast 通知作为真实事件送入信号流。v1.9.0 起，显式启用 `--local-events`（完整功能启动器会自动带上）还会把真实遥测阈值告警与启动后新到的 System/Application 严重/错误事件日志送入 `security` 桶；这不需要账号，不读取 Security 日志。启动前已存在的通知/事件日志会被忽略；IM、邮件、日历和剪贴板仍为模拟，伴侣始终不读取剪贴板内容。
- 壁纸本体不包含任何 `.exe/.dll/.ps1`，也不需要管理员权限；伴侣是独立目录、由用户按需在本地运行，**不随壁纸发布**。
- 当前自动化环境未安装 Wallpaper Engine 本体：我们用真实的离线 `file://` 加载、注入假 WE API 的原生监听路径（不安装 shim）以及 Playwright 完成了可自动化的契约验证；真实 WE 编辑器/桌面上的最终人工验收步骤见 [03 §9](docs/03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤)。

## 核心特性

- **独立 GUI 伴侣（v2.0.0 原生；v2.5.0 单进程/单托盘；v2.6.0 独立 GUI 入口）**：直接双击桌面 **`CLT ORBITAL`** 快捷方式或 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`（无参数）即可；release 是 Windows GUI 子系统，只请求一次 UAC，随后在同一个进程内运行界面与本地服务，**不保留常驻 CMD 窗口，也不启动 PowerShell/WinForms、Node 或第二个 `clt-backend.exe`**。`03-启动完整功能伴侣.cmd` / `.vbs` 仅保留为兼容入口。v2.4.0 起首次启动会自动显示原生 **Companion Center**；v2.5.0 起任务管理器只有一个进程、托盘只有一枚品牌图标，进入“重启服务”后 PID 保持不变。关闭窗口会隐藏到托盘，单击/双击托盘图标或右键选 `Open Companion Center` 可再次打开。旧右键菜单 `Open AI Console`、`Copy Shared Token`、`Open Logs Folder`、`Restart Companion`、`Quit CLT Companion` 全部保留，面板里也有同样五个操作（AI 控制台、复制令牌、日志、重启、退出）。日志写入 `%LOCALAPPDATA%\CLT-ORBITAL\logs\`，宿主每次启动时轮转，每个流保留最近 5 份旧日志；同一次运行内的服务重启追加到当前日志。原生后台仍以同一管理员令牌运行遥测、AI Bridge 与内置语音线程；后续若要进一步最小化权限，应把遥测/通知与 CPU 温度、结束进程等按需能力拆开。
- **本机真实事件源（v1.9.0，无需账号）**：启用 `--local-events` 后，`HealthEventMonitor` 只为真实遥测快照生成持续阈值告警——CPU 负载 ≥90% 连续 3 个采样、CPU 温度 ≥88°C 连续 2 个采样、内存 ≥92% 连续 3 个采样、磁盘已用 ≥95% 连续 2 个采样；各有释放阈值、锁存和冷却，模拟快照与遥测间隔超过 60 秒后的旧计数均不会触发。v2.0.0 默认 Rust 后台用原生 Win32 Event Log API（legacy Node 回退使用 `eventlog.ps1`），只读取 **System/Application** 日志 Level 1(Critical)/2(Error)：启动时已有记录仅用于建立 RecordId 基线，只转发之后的新记录；不读取 Security 日志。两类真实告警都进入现有 `security` 事件桶（应用名分别为 `CLT Monitor` / `Windows Event Log`），可在信号流/抽屉中查看；启用后壁纸会清除旧的安全桶模拟事件，但通知、IM、邮件、日历、剪贴板等其余桶仍按来源分别处理。不新增 WE 属性或事件桶，不抓取微信/QQ 数据库、邮箱、日历或屏幕。
- **视觉**：中心银白刻度圆环、24/36/64 等可变槽位、每个扇区独立的条形码光条矩阵（按活动度、事件率、规则加权与局部音频感受响应）、内环汇聚/互联光丝 + 树突分枝 + 突触节点 + 流动粒子、可呼吸的音频感受膜与纤毛、告警/脉冲环、外环旋转扫描弧、核心时钟（日期/星期/UTC 偏移/CPU·GPU·MEM/热感）。
- **音乐是神经系统的感受**：64 段频谱映射到圆环上对应角度的神经元，并向邻近节点轻微扩散；鼓点/音头造成的正谱通量会触发视觉专用的动作电位，从被点亮的扇区沿光丝向核心传播，强音头会分裂出更轻的邻域回声，较强的波可在下一级突触中继一次。持续的低音铺底/长音会生成缓和的“神经电流”，让网络在无鼓点段落也持续起伏；低频、中频、高频分别汇成核心的温和呼吸光环，音头抵达时绽放为柔和的纤毛与光点——**不套用告警的冲击环，也不计入事件、规则或 AI 计数**。静音后感受响应自然消退，自发的静默神经活动重新接管；`static` 档完全冻结，`calm`/`eco` 与 FPS 预算限制节奏密度。全部复用现有 rAF 与预分配缓冲，不新增 WebAudio、定时器或每帧对象。
- **12 种主流语言**：HUD 文案、指标/事件桶名称、预置槽位标签、内置规则与告警、模拟事件、WE 侧栏 **113 个**标签/选项 token 与 14 个 WE 语言区域块全部本地化；WE 切换语言时侧栏与壁纸同时更新，未知语言安全回退 English。语言包位于 `src/locales/`，单测强制检查键完整、占位符一致、真实翻译比例和支持链接。
- **11 套界面架构主题**：界面结构主题与配色完全解耦，不是换色。WE 侧栏「界面架构主题」或 Studio 外观页可切换：`01 轨道中枢`（均衡三栏）、`02 舰桥指挥`（左全高控制台＋右上主幕＋右下控制坞）、`03 矩阵舱室`（主舞台 2×2 大格＋马赛克面板）、`04 侧舷仪阵`（左主幕＋右侧 2×3 仪表阵）、`05 幕场影院`（上宽幅主幕＋底部六联坞）、`06 舱盖全息`（全幅 HUD＋悬浮侧席）、`07 天穹天桥`（上三联＋横向主幕＋下三联）、`08 双列机架`（中央门户＋两侧三层面板）、`09 脊线终端`（左侧竖向指挥脊）、`10 黑碑终端`（左侧 3×2 面板墙＋右侧通高门户）、`11 纤维光场`（收窄两侧玻璃仪舱、放大中央圆环并启用专属纤维/因果追踪渲染）。每套会真正重排主舞台与六个面板；窄屏、矮窗口和竖屏自动回退到可读的堆叠布局，模块开关、交互与全部数据绑定保持不变。
- **纤维光场（v1.10.0，独立 opt-in 主题）**：选择 `11 · 纤维光场` 后，舞台获得更大画幅，两侧面板收窄并改用低边框玻璃仪舱与点线刻度。圆环额外叠加一条**离屏缓存的纤维场**：真实 `flowTarget`/基底轴突变成多股近并行纤维束，环上有四层开/闭珠链和小针状蕾丝；悬停扇区会出现局部纤维透镜。事件到达时，同一份真实扇区脉冲会触发白热针束与短径向数据块，warning/critical 使用琥珀/告警色且随脉冲衰减，不制造无事件的高能循环。抽屉里新增 `TRACE` 因果条：读取槽位真实来源、关键词/正则过滤条件、扇区、实际流向以及能指向该槽位的已启用规则（利用真实规则引擎计数）；只有最新事件确实满足条件时才高亮规则芯片。该追踪不展示虚构的 AI 思考图。切回 `01 轨道中枢`（或任何旧主题）即可回退；默认值、已有预设和旧主题的布局/绘制路径不变。
- **动态神经光丝**：内环光丝构成会「活着」的神经网络。常态下，弱信号冲动自发沿已启用链路传递，节点呼吸/闪烁、树突末端微光、核心轨道点缓慢环绕；当事件、规则或指标触发扇区脉冲时，信号会从命中扇区沿 `flowTarget` 自动发出，强事件双脉冲，并继续级联最多两跳，点亮沿途节点与终末；抵达核心时触发核心边缘日冕、径向火花、扩散环与轨道点增强。不同严重度会使用主色/强调色/告警色的彗尾与核心反馈；悬停/聚焦继续只高亮关联回路。`static` 档冻结冲动与核心反馈；`eco`/`calm` 档降低节点、树突与冲动预算；全部复用唯一 rAF，无新增定时器、事件协议或逐帧对象分配。
- **完整连接与机械核心**：24 个默认神经元全部拥有接入核心的轴突，终点落在 `0.438R` 并叠加突触终扣，贴合核心 `0.441R` 外环；`flowTarget` 指向其他扇区的神经元会额外获得一条永久基底轴突，原互连链路保留为较细的侧支，因此不再有浮在外圈、够不到核心的主光丝。核心外圈新增 96 条发丝刻度、24 条次级刻度、12 条主游标、8 段卡尺弧、32 条微刻度、48 颗珠点、8 颗菱形标记、内层低对比虹膜弧和 4 个锁桥，另有慢速陀螺弧绕行；中央时钟区域留空以保证 12px 字号的清晰度。以上全部进入既有静态缓存/单 rAF，不增加属性或事件；诊断新增 `basalTrunks`、`coreConnections` 与 `coreContactGapPx`。
- **原生动作与自动化（v3.0.0）**：同一 Rust 进程新增 `actions.rs` 本地动作引擎：10 类白名单动作（系统音量/静音/媒体键/电源计划/打开 http(s) 网址/Windows 设置页/锁定/白名单应用与脚本），固定字段校验，API/AI 不能修改白名单。每次交互执行都会弹出真实 Windows 原生确认框（默认“否”），共享 token 不能绕过；结果写本地 `actions-audit.log`（JSONL，约 2 MB 轮转），可在动作中心查看最近审计。`actions.json` 可手动配置 12 项遥测指标或进程运行条件、持续 `forMs`、冷却 `cooldownMs` 与动作规则；默认示例停用，规则必须由用户手动打开 `automationEnabled` 与规则自身 `enabled`。AI 与桌面语音的严格本地命令（如“静音”“把音量调到 35”“打开记事本”“锁定电脑”）在调用语言模型之前被 Rust 拦截并走同一确认/审计；语言模型本身没有系统执行权限。详见 [docs/13](docs/13-native-actions.md)。
- **原生迷你 HUD（v3.0.0）**：可选的 `CltMiniHud` 窗口（同一进程的 Win32 主线程，默认 380×92 px@100% DPI），以 CPU/MEM/GPU/下行网速四项摘要提供不依赖 Wallpaper Engine 的常驻读数；可置顶、默认鼠标穿透、关闭穿透后可拖动并记住位置，前台窗口覆盖所在显示器全屏时自动隐藏（排除桌面/任务栏 Shell）。偏好保存在 `%LOCALAPPDATA%\CLT-ORBITAL\ui.json`（默认 `miniHud=false`），Companion Center 的“迷你 HUD”按钮或托盘菜单可切换，托盘菜单还可调整穿透/置顶/全屏隐藏。详见 [docs/14](docs/14-native-hud-and-desktop.md)。
- **正式桌面应用化（v3.0.0）**：安装器创建桌面与开始菜单 `CLT ORBITAL`、开始菜单 `Uninstall CLT ORBITAL`，并复制卸载脚本到 `%LOCALAPPDATA%\CLT-ORBITAL\uninstall.ps1`。`npm run rust:uninstall`（或开始菜单卸载）默认删除本机安装/快捷方式并保留 `%APPDATA%\CLT-ORBITAL` 用户配置，`-Purge` 才删除配置；旧版正在运行时安装器通过重命名旧 exe 完成安全升级且不结束旧进程。托盘菜单可确认后启用/禁用登录自启动计划任务（当前用户、`ONLOGON`、`HIGHEST`、`--tray`；仅 release；默认关闭）。`--check-update` 是唯一显式 GitHub 版本检查入口，不会自动下载；托盘 `Open Releases Page` 只打开发布页。详见 [docs/14](docs/14-native-hud-and-desktop.md)。
- **可选 AI Bridge（本地）**：伴侣带 `--ai-bridge` 启动后，同进程运行本地 `127.0.0.1:17891` 控制台（默认端口 = 伴侣端口 + 1，可由 `--ai-port` 覆盖）。内置 **24 个厂商/区域/协议入口**：OpenAI、Anthropic Claude、Google Gemini、xAI Grok、Cohere、Cerebras、NVIDIA NIM、DeepSeek、Mistral AI、Groq、OpenRouter、Together AI、SiliconFlow、智谱 BigModel/Z.ai、MiniMax、Moonshot Kimi、阿里百炼、本地 Ollama 及任意 OpenAI 兼容服务；支持厂商各自的模型列表、流式文本对话、停止生成、浏览器语音输入与朗读。模型列表在启动、保存密钥/地址、手动刷新和每 6 小时自动刷新，保留上次成功列表，失败原因可见；密钥只保存在本机或由环境变量提供，**不进入壁纸、预设、Studio 或创意工坊**。带 `--assistant`（`03` 启动器自动）时再启动桌面语音助手；模型调用共用控制台的当前厂商/模型与本地凭据。
- **AI 控制台与 HUD 同源视觉（v1.5.0）**：`http://127.0.0.1:17891/` 使用与动态桌面一致的近黑底、银白主墨、冰蓝强调、珊瑚告警、细线方角面板、轨道与条形码式刻度背景；标题与正文使用本地 Rajdhani，版本号与序号使用本地 Orbitron，状态码/模型 ID/时间使用本地 JetBrains Mono。字体文件随 AI Bridge 从同源 `/assets/fonts/*` 提供，继续保持严格 CSP、无 CDN、无远程字体与无内联脚本。解锁门、厂商/模型列表、流式对话、语音控件和支持作者链接全部保留；1440×960、1180×860、1080×900、760×1100、390×844 视口均完成布局检查，窄屏自动单列。
- **桌面驻留型 AI 助手（v1.6.0 起；v2.0.0 原生 Rust 运行时）**：通过完整功能入口（直接双击已安装 exe/快捷方式，或兼容的 03；也可手动 `--ai-bridge --assistant --token`）启动后，全局 **`Ctrl+Alt+Space`** 或 HUD 顶栏 **AI** 按钮会触发一次语音提问。v2.5.0 起默认 Rust 伴侣只保留一枚托盘图标，语音不再占用独立托盘项；运行时在同一进程内用热键窗口线程（Ctrl+Alt+Space）、WinMM 录音、SAPI COM 与 Edge 朗读协议完成原 PowerShell helper 的工作，不再启动 PowerShell 或外部语音进程；legacy Node 回退的 `Talk to AI` 托盘项仍保留在回退实现中。识别与朗读仍是一次性任务，麦克风只在主动触发后打开、说完/取消/超时后关闭。**没有唤醒词，也不会持续监听**；再次按热键可取消聆听、取消正在思考的语音回合，或在朗读时打断并开始下一次提问。识别文本发往控制台当前选定的厂商/模型，回答同时显示在 HUD 字幕中；助手另有一份仅存在 Bridge 内存中的会话（最多 12 条、24,000 字符，重启即清空），与浏览器控制台对话历史互不混用。控制台 `DESKTOP VOICE` 区显示待命/聆听/思考/播报/错误状态，管理 `语音播报`（默认开）、`只读桌面状态`（默认关）、`语音设置` 与 `清空语音上下文`；HUD 的 AI 按钮只在语音运行时就绪时出现，且只在桌面语音活动时显示 ON。桌面语音需要 Windows 10/11、默认麦克风与麦克风权限；默认识别仍使用 Windows 本机 SAPI 听写，朗读与识别的升级见下一条。浏览器语音仍是备用入口。
- **语音质量升级（v1.7.0 起；v1.11.0 增加 DeepSeek ASR）**：朗读默认使用微软 Edge 在线神经语音「晓晓 · 温暖自然」；控制台「语音设置」可切换六种中文神经音色（晓晓、晓伊、云希、云健、云扬、云夏）或回退本机 Windows 离线语音，并选择回答语气（温暖亲切、自然随和、明快活泼、平静沉稳、专业利落）。语气会进入助手系统提示，并在神经朗读时微调语速/音高；神经合成只发送准备朗读的回答文本（≤1,200 字），不发送系统提示、只读上下文或浏览器历史；联网失败自动回退本机语音。识别默认为 Windows 本机方式；在「语音设置 → 语音识别」选择「云端识别」后可走两条路径：**DeepSeek** 使用官方 `/v1/tools/asr`，复用当前 DeepSeek Key，自动识别语种，不需要转写模型或单独选语言；**其他 OpenAI 兼容厂商**使用 `/audio/transcriptions`，须提供支持转写的模型（如 `whisper-1`、`gpt-4o-transcribe`、`whisper-large-v3-turbo`）并可选择自动/中文/English。只有显式选择云端识别后，触发的一句 WAV 录音才会上传；默认识别不上传。临时 WAV/MP3 在回合结束后删除，不进入壁纸包。热键 helper 可在没有本机识别器/本机合成语音时启动，控制台会按实际情况提示本地能力缺失。
- **语音可靠性与诊断（v1.8.0 起；v2.0.0 原生等价实现）**：Node legacy 启动器会在启动前比对全部运行时依赖与锁文件（缺失/过期时执行 `npm install`）；默认 Rust 03 不再需要这些运行时依赖，`rust:install` 负责安装原生可执行文件。启动器也会检查 17891：如果旧的 CLT AI Bridge 仍占用该端口，会先询问是否结束旧进程；非 CLT 进程即使占用端口也不会被结束。一次语音提问在触发时固定当时的音色、回答语气和已解析转写厂商/模型/语言；中途修改设置只影响下一回合，转写厂商选择“当前厂商”时使用触发时解析出的具体厂商。语音设置内新增“试听当前音色”按钮（使用固定短句，不进入对话、不改变 HUD 阶段；声音会实际播放，神经试听会把该短句发送给 Microsoft Edge 在线语音）。界面还会显示神经语音依赖是否可用、最近一次朗读使用的是 Edge 神经语音还是本机回退，以及回退原因是合成失败、播放失败还是冷却。神经合成失败后进入 2 分钟冷却：自动回复期间直接使用本机语音，冷却结束后自动重试；手动“试听”仍可立即重试神经语音。录音路径由本地 Bridge 生成并校验，服务端读取前检查类型、大小与 WAV 头；启动时清理 24 小时前且符合本程序命名规则的临时音频/TTS 目录。
- **HUD AI 视觉反馈**：AI 控制台的文本或桌面语音回合通过本机 AI Bridge 以短状态同步到壁纸；核心外缘出现聆听/思考/回答/播报/完成/错误光环，思考与回答阶段向现有神经冲动池注入视觉冲动，完成后约 10 秒自动回到待机。`stealth` 会隐藏对话字幕，`static` 档不新增神经冲动也不启动持续 HUD 动画；不增加壁纸的 rAF、定时器或 WE 属性。
- **实时系统遥测**：左侧「核心遥测 / 热进程 / 宿主信息」，右侧「网络流量 / 信号流 / 媒体链路」；选择伴侣后切换为真实主机数据，默认预设断线自动平滑回退模拟；选择「全实时 64 路 · 无模拟」后断线则全部显示 `--`，绝不回退模拟（详见上方 v2.1.0 说明）。
- **完整宿主信息**：显示系统、处理器型号、显卡型号与显存总量、运行时间、架构、核心/线程、内存总量、本地 IP 与账户；OS/CPU/GPU 各占整行，长文本自动换行不截断，IP/账户/主机名仍遵循现有脱敏开关。
- **进程详情与安全结束**：点击「热进程」任意一行弹出详情窗口，查看 PID、排名、CPU、内存占用与占比、已运行时间、可执行路径、启动时间和采样来源；支持复制 PID/信息/路径。结束进程默认关闭：需同时以 `--allow-process-control` 和共享 token 启动伴侣（完整功能入口——直接双击已安装 exe/快捷方式，或兼容的 03——会一次启用全部功能，自动生成本地 token；右键托盘图标选 `Copy Shared Token`，粘贴到 Wallpaper Engine 侧栏的 `companion_token`）。启用后还需在弹窗中二次确认才会强制结束非关键进程；未启用时按钮禁用。Windows 关键系统进程、伴侣自身以及名称与 PID 不匹配的目标会被拒绝，远端网页来源无法请求结束进程。
- **网络实时监控与诊断**：右侧网络面板新增丢包率、协商速率与「网络诊断与详情」入口；详情弹窗包含更大的 RX/TX 双通道示波器、延迟/抖动/丢包/利用率/活动连接指标、链路评分环、适配器/IPv4/网关/DNS、TCP 状态分布、累计流量/包速率/错误与活动端口排行。设置共享 token 的本地伴侣还会解锁按需诊断：网关 Ping、公网 Ping、DNS 解析、TCP 443，以及 HTTP(S) 探测（v2.0.0 默认 Rust 后台使用原生 HTTPS 客户端；Node legacy 回退使用系统 `curl.exe`）；探测只在你点击后发送。模拟或未配置 token 时按钮禁用。**兼容 WE 无滚轮输入（v1.5.1）**：探测历史最多保留 4 条并全部直接展示，结果区不再有内层滚动；弹窗主体内容超出视口时，底部提供可点击的上/下翻页按钮；新探测结果出现时自动滚动到结果位置。
- **可选真实系统通知**：通过完整功能入口（直接双击已安装 exe/快捷方式，或兼容的 03）启动伴侣后，信号流中的新到 Windows Toast 通知来自真实系统；面板来源显示「混合」，未被真实来源覆盖的事件桶仍标注「模拟」。真实通知源启用时会清除旧的同桶模拟通知，避免真假混杂。完整功能入口同时开启本地事件等其他功能；如只需部分功能，也可用下方手动命令分别启用。
- **本机真实事件**：v2.0.0 默认 Rust 后台使用原生 Win32 Event Log API 与遥测健康告警；legacy Node 回退可用 `npm run companion -- --local-events` 启用同样的遥测阈值告警，并启动 `eventlog.ps1` 只读取启动后新到的 System/Application 日志 Level 1/2 记录；`--local-events-test` 仅用于自动化测试。两类事件共用 `security` 桶，不读取 Security 日志、不需要账号、不抓取 IM/邮件/日历/剪贴板内容。完整功能启动器默认启用；只想要基础遥测时不要带它。
- **连续示波器读数**：遥测数值在快照之间按真实帧时间平滑插值，CPU/网络轨迹在 Canvas 上逐帧滚动并带扫描头，环形标签/条码活动度、面板数值、进度条与媒体进度同步连续变化；静态动效档改为直接吸附。平滑层只影响展示，触发器/告警仍使用原始采样。
- **媒体播放控制**：媒体链路面板提供上一首、播放/暂停、下一首、音量−、静音、音量+。Wallpaper Engine 的媒体监听只读；这些按钮经本地伴侣向 Windows 发送媒体键/音量键。未连接支持控制的伴侣时按钮禁用并有提示；音量按系统音量键步进，不是绝对音量滑块。
- **交互（WE 左键友好）**：悬停扇区高亮关联光丝并显示数据 tip；点击扇区打开右侧即时信息流抽屉（全部/仅未读、标为已读、全部已读、复制脱敏文本、定位并高亮来源扇区、静音/解除静音、上一页/下一页分页、关闭）；点击核心或顶栏 STEALTH 切换隐蔽；顶栏 DND 切换临时免打扰。
- **规则与防过载**：指标/事件（关键词、应用、正则、桶）触发器，`forMs` 持续条件、冷却、脉冲/加权/置顶/告警级别；免打扰（手动/时段）抑制非关键项，`critical` 永远保底；黑名单在入库前丢弃事件；滑动窗口事件率 + 结构 UI 快照节流 + 数值/曲线逐帧平滑 + 有界环形缓冲。
- **隐私**：默认本地、不上传遥测；`full/partial/masked` 三档通知脱敏、剪贴板摘要、主机/账号/IP 掩码、应用黑名单、关键词强制打码、轻量敏感模糊；复制只得到脱敏后的文本；已读/静音/隐蔽/DND 仅写 `localStorage`。AI 只会在你主动触发时发送数据：① 在浏览器控制台发送文本或使用浏览器语音；② 按桌面助手热键或 HUD AI 按钮后的语音回合（legacy Node 回退还提供 AI 助手托盘项）。桌面识别默认为 Windows 本机方式、不上传音频；**仅当你把语音识别显式切换为「云端识别」**并触发时，才把这一句临时 WAV 录音发送给所选转写厂商（DeepSeek 官方 ASR，或支持 `/audio/transcriptions` 的 OpenAI 兼容厂商），识别后删除临时文件；**语音朗读默认为微软 Edge 在线神经语音**，发送的只是准备朗读的回答文本，不包含系统提示、只读上下文、浏览器历史或麦克风音频；可在「语音设置」切回本机 Windows 语音（会恢复机械音质但完全离线）。对话文本/识别文本会发往所选厂商，是否附带只读桌面状态仍由该开关控制（默认关闭）：开启时仅附带时间、CPU/GPU 负载与温度、内存/磁盘/电池数值、进程数量、网络模式/链路状态/协商速率/上下行/延迟/抖动/丢包/TCP/UDP 计数；**不发送**主机名、IP、DNS/网关、适配器名、账户、路径、进程名、硬件型号、通知正文、剪贴板、屏幕或文件。浏览器语音识别仍可能使用浏览器厂商的联网服务；云端转写/神经朗读厂商对其收到的文本/音频适用各自的数据政策。
- **字号下限**：所有可见文字——运行时 DOM、Canvas 圆环标签、Studio 自身界面与 SVG 扇区图——实际渲染值均不低于 **12px**；高密度槽位自动收缩为短标签/编号，悬停时补全读数；界面缩放 ≥1.19 时自动收起次要面板以避免任何裁切。
- **自定义双层**：
- WE 侧栏 59 个可调输入属性（界面皮肤/界面架构主题/配色主题/自定义三色、字体/缩放、环径、偏心、转速/方向、槽位 12–64、矩阵/光丝密度、扫描线/颗粒/暗角/面板磨砂、动态/性能档、8 个模块开关、隐私、4 类阈值规则、免打扰、聚合、伴侣、槽位 JSON、触发器 JSON），以及顶部的自愿支持说明和 5 条内置说明；均可携带 12 语言本地化（14 个 WE 语言区域块），全部通过 `applyUserProperties` 实时生效。
  - 独立 **Preset Studio**（离线浏览器工具）：11 套界面架构卡片与 11 张结构缩略图（点击即同步实时预览）、配色/字体/材质/动效全量编辑、三列拖拽槽位绑定（指标/事件桶/应用通知源/进程/64 个逻辑核心/40 个 CPU 排名 → 槽位卡片或 SVG 扇区图）、唯一信号源计数与重复警告、交换顺序、槽位检查器、隐私实时预览、规则构建器、全量预设（含 64 路全实时矩阵）、JSON/YAML 导入导出、本地快照/恢复、WE 侧栏建议值。
- **Wallpaper Engine 规范**：`project.json` 只含允许键；`type:"web"`、`file:"index.html"`、单一分类 `Sci-Fi`、`Everyone` 分级；`general.supportsaudioprocessing:true`；挂载全部 6 个事件/音频/媒体监听（模块顶层一次注册）；应用用户 FPS 上限；`setPaused` 暂停时取消 rAF + 关闭 WS；无 `shadowBlur`/每帧滤镜；离屏缓存静态圆环与矩阵；Canvas 不乘 DPR；`ResizeObserver` 适配任意长宽比；不依赖键盘/滚轮/右键、无原生弹窗。

### 体验与回退：纤维光场（v1.10.0）

1. 在 Wallpaper Engine 右侧栏把 **界面架构主题** 切到 `11 · 纤维光场`（值 `fiber`）；不要改 `01 轨道中枢` 的默认值。想看到参考图那种橙白冲击，可另把配色主题切到「余烬」，但配色与主题相互独立。
2. 观察：圆环更大、两侧仪舱更窄且像层叠玻璃；内环真实流向变成多股纤维束，带开/闭珠链与小针状蕾丝；触发 warning/critical 时出现径向针束和短数据块；点击任一扇区后，抽屉顶部出现 `TRACE` 因果条和规则芯片。悬停扇区会显出一簇更亮的局部纤维。
3. **回退**：把界面架构主题切回 `01 轨道中枢`（或任意旧主题）即可恢复原有布局与经典渲染路径；纤维缓存不再绘制、抽屉因果条消失。没有新增 WE 属性或持久化字段，也没有改默认值或旧预设，因此不需要手动迁移或清理。
4. 本主题适合愿意尝鲜的人；如果觉得视觉密度或性能不合适，继续用旧主题即可。静态/ECO 档会减少纤维与珠链开销，WE 的 FPS 上限仍然生效。

### 语音识别怎么选（v1.11.0）

1. 从旧 `CLT Companion` 托盘菜单选 `Quit CLT Companion`，再启动新版已安装 exe/`CLT ORBITAL` 快捷方式（03 仍兼容），让本地后台加载当前版本（v3.0.0，Rust 原生实现）；旧进程不会热加载新代码。然后从自动打开的 Companion Center 点击“打开 AI 控制台”，或直接打开 `http://127.0.0.1:17891/`，输入共享 token。
2. 在控制台 `DESKTOP VOICE` 区展开「语音设置」。识别下拉有「本机 Windows（离线，准确度有限）」与「云端识别（更准，上传录音）」。默认是本机；它使用 Windows 旧式 `System.Speech` 听写，适合必须离线时，但中文短句准确度有限。
3. 选择「云端识别」并保持「转写厂商」为「当前厂商」。如果你的当前厂商是 **DeepSeek**，界面会显示“DeepSeek 自动识别，无需模型”，语种自动判断，直接使用已保存的 DeepSeek Key，不需要再配 Whisper 厂商。选其他厂商时，则只能选支持 `/audio/transcriptions` 的 OpenAI 兼容厂商，并需填写该厂商实际支持的转写模型；语言可选自动/中文/English。
4. 保存后从下一句起生效。只在你主动按热键/托盘/HUD AI 并开始云端识别时，这一句临时 WAV 才会上传；识别完成、失败或取消后会删除。若识别质量仍不理想，可再换 DeepSeek/OpenAI 兼容厂商；错误会在 HUD/控制台显示 HTTP 状态和脱敏后的提示。

## 快速开始

前置（默认产品）：Windows 10/11 x64 与已安装的 Rust 后台（`npm run rust:install`，本版已安装为 v3.0.0）；可选安装 Wallpaper Engine（Windows）。构建壁纸/Studio/文档与运行 legacy Node 回退才需要 Node.js ≥ 20、npm；legacy PowerShell 启动器/helper 需要 Windows PowerShell 5.1。Rust 从源码重建需要稳定版 Rust 工具链与 Windows SDK `rc.exe`（用于嵌入图标和版本资源）。

### 启动完整伴侣：直接双击独立 EXE（推荐）

v3.0.0（自 v2.6.0 起）的正式入口是独立的 Windows GUI 可执行文件，不再需要先点 cmd/VBS：

1. 在项目目录运行一次 `npm run rust:install`（本机已运行）。它安装 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`、写入项目根 `project-root.txt`（exe 同目录与 `%LOCALAPPDATA%\CLT-ORBITAL\` 两层），创建桌面与开始菜单 **`CLT ORBITAL`** 快捷方式、开始菜单 **`Uninstall CLT ORBITAL`**，并复制卸载脚本；
2. 双击桌面 **`CLT ORBITAL`**，或直接双击已安装的 exe（从桌面、运行框、其他目录等任意位置均可）；在 UAC 中允许；
3. 首次启动自动打开 **Companion Center**，任务管理器只有**一个** `clt-backend.exe`、托盘只有**一枚**品牌图标；关闭窗口只隐藏，彻底退出用面板“退出伴侣”或托盘 `Quit CLT Companion`；
4. 按 `Ctrl+Alt+Space` 或点击 HUD 的 AI 按钮触发桌面语音；面板/托盘按钮打开 AI 控制台（`http://127.0.0.1:17891/`）；用面板或托盘的“复制共享令牌”把 token 填入 WE 侧栏；
5. v3.0.0 的 Companion Center 新增 **“动作中心”** 与 **“迷你 HUD”** 按钮：动作中心在 AI 控制台 `#actions` 提供原生动作/规则/审计；每次动作执行都会弹出 Windows 原生确认框，默认“否”。托盘菜单可切换迷你 HUD、鼠标穿透、置顶、全屏隐藏，也可开启登录自启动；
6. 卸载：使用开始菜单 `Uninstall CLT ORBITAL` 或在项目目录运行 `npm run rust:uninstall`（先退出托盘；`-- -Purge` 才删除 `%APPDATA%\CLT-ORBITAL` 用户配置）。

移动项目目录后重新运行 `npm run rust:install` 刷新项目根提示（或设置 `CLT_PROJECT_ROOT`）。`03-启动完整功能伴侣.cmd` / `.vbs` 仍可启动同一个程序，但仅是兼容入口。

> **自启动与版本检查：** 托盘菜单 `Auto-start at logon` 会在确认后创建计划任务 `CLT ORBITAL Companion`（当前用户、最高权限、`--tray`；默认关闭）。`clt-backend.exe --check-update` 显式检查 GitHub Releases（不会自动下载）；托盘 `Open Releases Page` 打开项目发布页。动作/规则/审计说明见 [docs/13](docs/13-native-actions.md)；迷你 HUD、安装/卸载/自启动/更新检查与已知限制见 [docs/14](docs/14-native-hud-and-desktop.md)。

### 其他快捷脚本：壁纸预览 / Studio / WE 属性合并

| 双击这个文件 | 作用 |
|---|---|
| `01-预览壁纸.cmd` | 直接用默认浏览器离线打开 `wallpaper/index.html`，立刻看到 HUD（浏览器内为模拟遥测 + 模拟音频/媒体）。 |
| `02-打开预设编辑器.cmd` | 自动检查依赖/构建、启动本地服务器并打开 Preset Studio（会弹出一个保持运行的命令行窗口，关掉或 Ctrl+C 即停止）。 |
| `03-启动完整功能伴侣.cmd` | **兼容入口（v2.6.0 起推荐直接双击已安装 exe 或桌面 `CLT ORBITAL` 快捷方式）。** 它先检查 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`，再由纯 ASCII 的 VBS 启动该可执行文件的 `--tray` 模式；启动器请求一次 UAC 管理员授权；v2.5.0 起托盘宿主与本地服务在同一个 Rust 进程内运行（界面主线程 + 服务线程），不拉起第二个 `clt-backend.exe`，不保留常驻 CMD 窗口（批处理本身会极短闪一下），不启动 PowerShell 或 Node。v2.4.0 起宿主使用原创品牌图标，并在首次启动时自动打开 **Companion Center**：其中显示服务状态/PID/本地端口/隐私边界，并提供打开 AI 控制台、复制共享令牌、打开日志、重启与退出；关闭窗口不会退出伴侣，单击或双击托盘图标可再次打开。一次启用当前全部本地能力：原生系统遥测、AMD Ryzen Master SDK CPU 温度读取尝试（仅管理员且 AMD 签名的 CLI 存在时）、启动后新到的 Windows Toast 通知、本机遥测阈值与原生 Windows Event Log 新记录、媒体/音量控制、受保护的进程结束、按需网络诊断、**本地 AI Bridge 控制台**（`http://127.0.0.1:17891/`）与**桌面 AI 助手语音**（全局 `Ctrl+Alt+Space` 或 HUD 的 AI 按钮触发，默认本机 SAPI、默认朗读走 Edge 在线神经语音，可在「语音设置」切换云端识别与本机音色；v2.5.0 起不再有独立 AI 语音托盘图标）。右键 `CLT Companion` 托盘图标可复制共享 token（同一 token 填入 WE 侧栏的 `companion_token` 与 AI 控制台）、打开控制台或日志目录、重启/退出。日志在 `%LOCALAPPDATA%\CLT-ORBITAL\logs\`；若旧 CLT 进程占用 17890/17891，会先确认是否停止。**升级前先退出旧 `CLT Companion` 托盘；旧进程不会热加载新版本。** |
| `03-启动完整功能伴侣-托盘.vbs` | 兼容的无 CMD 闪现启动方式（v2.6.0 起正式入口已改为直接双击 exe/快捷方式）：内容与 `03` 等价，调用同一个已安装 Rust 启动器，不弹出批处理窗口。部分安全软件会询问是否允许运行 `.vbs`，请只运行本项目自带的这一份。 |
| `04-导入后合并WE属性.cmd` | 在 Wallpaper Engine 里用 **Create Wallpaper** 导入 `wallpaper\index.html` 并关闭编辑器后，双击它自动把 59 个输入属性、支持说明与全部 12 语言 WE 标签合并进刚导入的项目。 |

> 如果双后缀被资源管理器隐藏，实际文件名是 `01-预览壁纸.cmd` 等 `.cmd` 批处理文件。它们只调用本机已安装的 Rust 后台、legacy Node、浏览器与 `scripts/` 下的脚本，不联网下载任何东西。

> v2.6.0 的正式启动入口是已安装的独立 GUI exe 与桌面 `CLT ORBITAL` 快捷方式。根目录仍包含 `01`–`04` 四个 `.cmd` 快捷脚本，以及可选的 `03-启动完整功能伴侣-托盘.vbs`；旧版 `03`、`05`、`06`、`07` 已合并到 `03-启动完整功能伴侣.cmd`。`03` 仍调用同一个已安装的 Rust 启动器处理 UAC、单实例、日志与托盘，不启动 PowerShell/WinForms/Node；它不会降低管理员权限。不想请求管理员权限、或只想启用其中部分能力时，请使用下面的命令行方式：直接以服务参数运行已安装的 `clt-backend.exe`（不带 `--tray`；此时 CPU 温度可能为 `--`，通知/本地事件/进程控制/AI Bridge/网络诊断也需按需加参数）。

### 或者用命令行

```powershell
npm install
npm run build        # 生成 project.json / schema，并构建 wallpaper/ 与 studio/
npm run studio       # 本地静态服务器（仅 127.0.0.1；端口被占用会自动 +1）
                     # 打开终端输出的 http://127.0.0.1:<port>/studio/index.html
npm run companion    # legacy Node/PowerShell 回退（ws://127.0.0.1:17890）；默认入口是已安装的 Rust exe
npm run companion -- --ai-bridge --assistant --token "<同一共享 token>"  # legacy Node 手动启用 AI Bridge 与桌面语音
npm run ai -- --token "<同一共享 token>"  # legacy Node 仅启动 AI Bridge 控制台
npm run rust:build && npm run rust:install  # 构建并安装；创建桌面/开始菜单快捷方式与卸载入口
npm run rust:uninstall                      # 卸载（保留 %APPDATA%\CLT-ORBITAL 用户配置；加 -- -Purge 才删除）
%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe --check-update  # 显式检查 GitHub Releases
npm run rust:run -- --once                 # 原生后台打印一帧真实遥测 JSON（不需要管理员）
npm run rust:verify                        # Rust check + 测试 + release 构建/安装 + 两套浏览器 E2E
npm run verify       # 构建 + Node 单元/AI 测试 + 两套 Node E2E + rust:verify（默认与回退都验证）
npm run version:patch  # 修复更新：自动递增补丁版本（不提交、不打 Git 标签）
npm run version:minor  # 功能更新：自动递增次版本（不提交、不打 Git 标签）
npm run locales:source # 改完界面文案后重建 src/locales/source.en.json 翻译源目录
```

- **只想看壁纸**：直接用浏览器离线打开 [`wallpaper/index.html`](wallpaper/index.html)（无需服务器）；浏览器中会启用开发 Shims（模拟音频频谱、模拟媒体 `Aurora Drift`、模拟系统流），视觉效果与 WE 中一致。WE 中 Shims 永不启用。
- **只想试预设编辑器**：`npm run studio` 后打开打印的 Studio 地址；右侧是真实运行时预览 iframe（16:9 / 21:9 / 16:10 / 9:16 虚拟视口）。默认「适应窗口」为等比缩略，点「1:1 原尺寸」可用滚动条按原始 12px+ 字号检查。
- **想使用真实伴侣（推荐）**：先从旧伴侣托盘菜单选 `Quit CLT Companion` 退出，或准备好在端口被占用时确认停止旧 CLT 进程；双击桌面 `CLT ORBITAL` 快捷方式或已安装的 `clt-backend.exe`（兼容入口 03/VBS 也可）并在 UAC 中允许。它在管理员权限下由同一个原生 Rust 进程运行界面与本地服务，并一次启用真实遥测、AMD CPU 温度读取尝试、新到通知、本机阈值/事件日志、媒体控制、受保护的进程结束、按需网络诊断、本地 AI Bridge 和桌面语音助手；**首次启动会自动打开带品牌图标的 Companion Center（本版显示 v2.6.0）**（关闭后可从托盘单击/双击再次打开）；在面板点击“复制共享令牌”（或右键托盘的 `Copy Shared Token`）并粘贴到 WE 右侧栏的 `companion_token`（只需一次）。日志在 `%LOCALAPPDATA%\CLT-ORBITAL\logs\`，可从面板“打开日志”或托盘 `Open Logs Folder` 打开；同一个面板/托盘菜单可打开 AI 控制台、重启或退出。在浏览器预览页面的控制台执行 `__CLT_WE__.setProps({companion_enabled:true, companion_port:'17890', companion_token:'<同一 token>'})` 即可切换到真实数据；导入 WE 后直接开启右侧栏的「连接本地伴侣」。**AI 控制台**在 `http://127.0.0.1:17891/`，首次打开输入同一 token，然后选择厂商并保存 API Key（或使用环境变量）。**如果不想提升权限或只想用基础遥测**：以服务参数运行已安装的 `clt-backend.exe`（不带 `--tray`；例如 `npm run rust:run -- --once` 仅打印一帧；完整参数见 [rust/README.md](rust/README.md)），或运行 legacy 的 `npm run companion` 并叠加 `--notifications`、`--local-events`、`--allow-process-control --token "..."`、`--ai-bridge --assistant`。手动启动时不带 token 不会解锁进程结束、AI Bridge 或网络诊断；CPU 温度仅在管理员且 AMD CLI 可用时读取。不需要媒体控制时可用 `--no-controls` 关闭。
- **使用桌面 AI 助手（v1.8.0 起；v1.11.0 增加 DeepSeek ASR；v2.0.0 默认 Rust 原生语音）**：确认 17891 由刚重启的新版后台提供（旧进程不会自动获得新功能），先在 AI 控制台选好一个可用的文本模型并保存 Key，然后按 **`Ctrl+Alt+Space`** 或点击 HUD 顶栏的 **AI** 按钮（v2.5.0 起默认 Rust 伴侣不再有独立的 AI 语音托盘图标；legacy Node 回退仍提供 `Talk to AI` 托盘项）。听到/看到「正在聆听」后说一句话，说完会自动结束采集并发送识别文本；回答会出现在 HUD 底部字幕并按「语音设置」中的音色/语气朗读（默认微软 Edge 神经音色，需要联网；合成失败会自动回退本机 Windows 语音）。再次按热键可取消聆听、取消正在思考的语音回合或在朗读时打断并重新提问。HUD 的 AI 按钮只在语音组件就绪时出现，仅在桌面语音活动时显示 ON；浏览器控制台对话不会点亮它。控制台右侧 `DESKTOP VOICE` 可关闭语音播报、开启「只读桌面状态」或清空语音会话；`语音设置` 可选择六种神经中文音色或本机离线音色、回答语气，并把语音识别切换为云端。**只读桌面状态默认关闭**。语音识别默认仍使用本机 Windows；若中文准确度不足，在「语音设置 → 语音识别」中选择「云端识别」：当前厂商为 DeepSeek 时可直接使用官方 ASR，保持“当前厂商”即可，无需模型；其他厂商须选择支持 `/audio/transcriptions` 的 OpenAI 兼容厂商（如 OpenAI、Groq、硅基流动等，复用其 API Key/Base URL），填写该厂商的转写模型并选中文。云端模式只在你触发后上传这一句临时录音，识别后删除。若本机未安装语音识别语言包，可安装语言包或直接使用云端识别；若听不到朗读，检查默认输出设备，或切回本机音色。错误会显示在 HUD/控制台状态栏；展开 `语音设置` 后点击「试听当前音色」可以直接试听（会实际发声；神经试听会发送固定短句），旁边的状态会显示最近一次朗读是 Edge 神经语音、本机回退还是失败，以及神经语音依赖是否可用。手动启动时，桌面语音必须同时带 `--ai-bridge` 与 `--assistant`。
- **自测伴侣单帧**：`npm run rust:run -- --once`（默认 Rust；legacy Node 用 `npm run companion:once`）。
- **测试环境**：Playwright 使用本机已有 Chromium；可用 `CHROMIUM_PATH` 指定可执行文件。E2E 使用动态空闲端口，不依赖常驻服务。
- **AI 测试隔离**：`npm run test:ai` 与 `npm run test:e2e:ai` 只连接本机模拟厂商，并把 Bridge 数据目录设为临时目录；不会读取或修改真实的 `%APPDATA%\CLT-ORBITAL` 配置，也不会访问真实厂商 API。

> `npm run studio` 默认从 4173 开始寻找空闲端口；如设置了 `PORT` 环境变量会严格使用该端口（被占用时报错退出）。它只监听 `127.0.0.1`，不要暴露到公网。

## 导入 Wallpaper Engine（两步）

1. 把只包含 `index.html`、`project.json`、`assets/` 的 [`wallpaper/`](wallpaper/) 放进独立文件夹，用 WE 编辑器 **Create Wallpaper** 导入 `index.html`（核对导入清单，点 OK）。编辑器会把项目复制到 `…\wallpaper_engine\projects\myprojects\<项目名>\` 并生成它自己的 `project.json`。
2. 在编辑器中 **File → Quit** 完全关闭它，然后运行合并脚本把 59 个输入属性、支持说明和 12 语言 WE 本地化写入编辑器生成的项目文件（自动备份并保留编辑器写入的 `schemecolor`/版本等字段）：

   ```powershell
   node scripts/merge-we-project.mjs "C:\Program Files (x86)\Steam\steamapps\common\wallpaper_engine\projects\myprojects\<项目名>\project.json"
   ```

3. 重新打开 WE 编辑器预览 → **File → Save**（确认 `supportsaudioprocessing`）→ **File → Apply Wallpaper** 应用到桌面。

也可以直接把整个 `wallpaper/` 文件夹复制到 `myprojects\CLT Orbital HUD\` 使用随附 `project.json`（只含官方允许作者设置的键）；若你的 WE 版本偏好自己生成项目元数据，请走上两步。更详细流程、属性分组与 WE 规范说明见 [docs/03](docs/03-wallpaper-engine-integration.md)。**只通过编辑器的 Workshop → Share Wallpaper on Workshop 发布，绝不用第三方脚本上传。**

## 伴侣（v2.0.0 起默认 Rust；v2.6.0 独立 GUI 入口；v3.0.0 原生动作/迷你 HUD；Node 回退保留）

> **默认实现**：直接双击安装版 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`（或桌面 `CLT ORBITAL` 快捷方式；`03` 兼容）与 `npm run rust:run -- ...` 已覆盖遥测、控制、事件、AI Bridge、语音与 v3.0.0 本地动作/自动化/迷你 HUD（见 [rust/README.md](rust/README.md)）。下面的 `npm run companion` / `npm run ai` 命令是保留的 Node/PowerShell legacy 回退，不再被默认入口使用；协议、端口、token 与数据文件保持兼容。除非专门对照 Node 行为，请优先使用已安装的独立 exe/快捷方式或 `npm run rust:run -- ...`。

```powershell
npm run companion                                      # 127.0.0.1:17890，2000 ms，无需 token
npm run companion -- --port 17890 --token "my-secret" --verbose
npm run companion -- --allow-process-control --token "my-secret"  # 可选：解锁进程结束（必须同时使用 token）
npm run companion -- --token "my-secret" --probe-host 223.5.5.5 --probe-dns example.com --probe-url https://example.com/
npm run companion -- --ai-bridge --token "my-secret"   # 同时启动本地 AI Bridge；默认控制台端口 17891
npm run companion -- --ai-bridge --ai-port 17892 --token "my-secret"  # 自定义 AI 端口（伴侣 hello 会通告实际端口）
npm run companion:once                                 # 打印一帧真实遥测 JSON
```

- 采集：CPU、GPU、显存、内存、磁盘容量与 IO、网卡速率、网关延迟/抖动、活动端口、Top 进程、前台窗口、代理/VPN 启发式、电池；CPU 温度优先尝试 ACPI 热区，在 AMD Ryzen 上可由已安装的 AMD Ryzen Master SDK 读取（需管理员模式，使用完整功能入口：直接双击已安装 exe/快捷方式，或兼容的 03）；读不到时保持 `null`（UI 显示 `--`）。不采集 CPU 频率/GPU 温度，始终不读取剪贴板。
- 网络监控：除上下行速率、延迟、抖动与活动端口外，还采集适配器描述、IPv4/前缀、默认网关、DNS 服务器、协商速率与链路状态、累计收发字节/包/错误/丢弃、包速率、最近 16 次探测的丢包率、延迟最小/平均/最大、TCP 连接状态（Established/Listen/TimeWait/Other）与 UDP 端点数量。`mask_account` 开启时，本地 IPv4、默认网关与 DNS 地址在壁纸端按主机隐私开关遮蔽；公网探测目标与 DNS 解析结果保持公开。
- 按需网络诊断：使用共享 token 的伴侣提供 `net-probes` 能力，网络诊断弹窗中的按钮才会解锁。支持网关 Ping、公网 Ping（默认 `223.5.5.5`）、DNS A 记录解析（默认 `example.com`）、TCP 443 连接测试（默认 `example.com`）和基于系统自带开源 `curl` 的 HTTP/TLS 探测（默认 `https://example.com/`）。可通过 `--probe-host`、`--probe-dns`、`--probe-url` 改用你自己的探测目标；探测只在点击按钮时发送，服务端一次只运行一个并限制默认超时。`--dry-run-controls` 用固定合成结果测试，不发起任何探测。 
- 可选通知：`npm run companion -- --notifications` 启用 Windows `UserNotificationListener` 桥，只采集启动后新出现、仍在操作中心的 Toast 文本（应用名/标题/正文），经本机回环送入信号流。启动时已有的 Toast 只用于去重、不读取正文；不保存历史、不上传。文字可能含敏感信息，继续由壁纸的脱敏/黑名单/关键词规则处理。
- 可选进程结束：`npm run companion -- --allow-process-control --token "my-secret"`（或完整功能入口——直接双击已安装 exe/快捷方式，或兼容的 03——它会读取/生成本地 token，托盘菜单可复制）在 `hello.capabilities` 中通告 `process-controls`。**token 是强制前提**：`file://` 壁纸和远端沙盒 iframe 都可能发送 `Origin: null`，仅凭来源判断无法阻止恶意网页；没有匹配 token 的客户端连 WebSocket 握手都无法通过。壁纸端只有实时连接、进程仍在最新遥测样本中且用户二次确认后，才会发送带 PID/名称/请求 ID 的结束请求；伴侣通过单独的 PowerShell helper 再次核对当前进程名、保护名单和自身 PID 后才调用 `Stop-Process -Force`。系统关键进程、伴侣自身、名称不匹配和权限不足都会以 `control-result` 返回失败原因。浏览器页面只在 `file://`（`Origin: null`）或回环开发来源且 token 匹配时获得该能力。
- 只监听 `127.0.0.1`；可选 `?token=` 鉴权；协议与字段清洗/钳制在 `src/runtime/protocol.ts`；暂停壁纸时主动关闭 WS，恢复立即重连；伴侣退出后约 2–5 秒自动回退模拟。
- 本地 AI Bridge 仅在同时使用 `--ai-bridge` 与非空 `--token` 时启动；失败（例如 17891 被占用或缺少 token）只影响 AI，不影响遥测。完整功能入口（直接双击 exe/快捷方式，或兼容的 03）会自动带上 `--ai-bridge --assistant`；托盘菜单 `Open AI Console` 打开控制台，地址仍是 `http://127.0.0.1:17891/`。`--ai-port` 可改端口，实际端口通过伴侣 `hello.data.aiPort` 告知壁纸，不会让壁纸猜测非默认端口。没有 `--assistant` 时只有控制台与浏览器语音，没有全局热键/HUD AI 按钮；桌面语音就绪条件、开关与隐私边界见下方 [AI 接入](#ai-接入可选) 与 [docs/08-ai-bridge.md](docs/08-ai-bridge.md)。
- 协议、采样交错策略、扩展事件适配器、自启动建议与故障排查见 [docs/04-companion-daemon.md](docs/04-companion-daemon.md)。

### AI 接入（可选）

1. 启动完整功能伴侣（直接双击桌面 `CLT ORBITAL` 或已安装的 `clt-backend.exe`；兼容的 03/VBS 也可）并在 UAC 中允许；在系统托盘右键 `CLT Companion`，选择 `Copy Shared Token`。
2. 打开 **`http://127.0.0.1:17891/`**，输入同一 token（只保存在当前标签页的 `sessionStorage`，不会进入 URL 历史）。
3. 在左侧选择厂商；填写 API Key 并保存（或预先设置相应环境变量，如 `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY`、`DEEPSEEK_API_KEY`、`DASHSCOPE_API_KEY`）。Base URL 默认使用各厂商官方端点，可覆盖。
4. 保存密钥后 Bridge 立即从该厂商的模型 API 刷新列表；列表按发布时间排序，标记「最新」「当前」，支持搜索和「仅文本对话」。启动时自动刷新已配置的厂商，之后每 6 小时自动刷新；也可点击「刷新列表」或「刷新全部」。失败时保留上次成功列表并显示脱敏后的错误。
5. 选择模型后直接在右侧输入文字对话；支持流式显示与停止。浏览器支持时可用麦克风输入并开启「朗读回答」；**语音识别可能调用浏览器厂商的在线服务，文本输入始终可用**。保持控制台标签页打开即可，HUD 浮层与核心光环会同步显示聆听/思考/回答/播报/完成/错误。
6. **桌面语音助手（v1.8.0；v1.11.0 云端识别增强）**：用新版完整功能入口（直接双击 exe/快捷方式；03 兼容）启动伴侣后，控制台 `DESKTOP VOICE` 应显示「语音待命」，HUD 顶栏出现 **AI OFF**。按 `Ctrl+Alt+Space` 或点击 HUD 的 AI 按钮（v2.5.0 起默认 Rust 伴侣无独立 AI 语音托盘图标），说一句话；再次触发可取消聆听、取消思考中的语音回合或在朗读时打断。在 `语音设置` 里可以选择默认的神经音色「晓晓 · 温暖自然」、其他中文神经音色或本机离线音色，选择回答语气，并切换本机/云端识别；`语音播报`（默认开）与 `只读桌面状态`（默认关）继续直接控制语音行为。桌面语音需要 Windows、默认麦克风与麦克风权限；本机识别还需要 Windows 语音识别语言包（没有时控制台会提示，可安装语言包或改用云端识别）。神经朗读需要联网，离线/失败时自动回退本机 Windows 语音，失败后的 2 分钟冷却期内自动回复直接走本机，冷却结束自动重试；默认神经朗读会把回答文本发送给 Microsoft Edge 朗读服务。可在「语音设置」点「试听当前音色」并查看“最近朗读”状态；试听会实际发声，神经试听会发送固定试听短句。浏览器控制台对话与桌面语音会话历史互不共享。

- **支持的接入**：24 个内置厂商/区域入口（OpenAI、Anthropic、Google Gemini、xAI、Cohere、Cerebras、NVIDIA NIM、DeepSeek、Mistral、Groq、OpenRouter、Together、SiliconFlow 全球/中国、智谱中国/全球、MiniMax 全球/中国、Moonshot 全球/中国、阿里百炼中国/国际、Ollama 本地、Custom OpenAI 兼容）。完整端点、协议、环境变量与区域密钥说明见 [docs/08-ai-bridge.md](docs/08-ai-bridge.md)。**没有原生支持的 Azure OpenAI 部署、AWS Bedrock、Google Vertex 等**不能直接填入；如已有提供 `/models` + `/chat/completions` 的 OpenAI 兼容网关，可走 Custom。
- **模型列表不伪造**：条目来自厂商实时返回的模型 API；只展示厂商当前列出的模型，自动排序依据厂商提供的发布时间，没有时间的条目不冒充「最新」。模型是否可调用、额度、地区限制仍以厂商账户为准。
- **密钥与隐私**：密钥保存在本机当前用户目录 `%APPDATA%\CLT-ORBITAL\ai-config.json`（明文 JSON，依赖 Windows 用户目录权限，不加密；不要分享该文件）；模型缓存为同目录 `ai-models.json`。可用 `CLT_AI_DATA_DIR` 修改数据目录。密钥只在本机 Bridge 进程内使用，不会经 AI WebSocket 发送给壁纸，也不会进入预设/Studio/创意工坊；界面与 API 只显示掩码。环境变量与本地保存同时存在时，本地保存优先。
- **联网边界**：打开了 AI Bridge 且配置了某厂商的密钥/环境变量时，启动与定时刷新会向该厂商的模型列表端点发送请求（携带该密钥）；Ollama 只访问本机地址。只有你在控制台发送对话或主动触发桌面语音时，才会把该次对话/识别文本发往所选厂商；本 HUD 不会自动发送遥测、通知、剪贴板、屏幕或文件内容。桌面语音的 `只读桌面状态` 默认关闭，开启后仅在该桌面回合附带时间与白名单性能/链路读数。详细协议、隐私与限制见 [docs/08-ai-bridge.md](docs/08-ai-bridge.md)。

## Preset Studio（`studio/` + `src/studio/`）

离线浏览器里的预设作者工具（不进 `wallpaper/`）：

- **外观**：主题卡片、自定义三色、字体/缩放、环几何与转速/方向、槽位数量、矩阵/光丝/音频强度、动态与性能档、四类材质（扫描线/颗粒/暗角/面板磨砂）、8 个模块开关。
- **槽位**：信号源库（17 指标 + 11 事件桶 + 7 应用/通知源 + 8 进程源）→ 拖到槽位卡片或 SVG 扇区图；拖槽位卡片排序；检查器编辑标签/短标签/启用/来源/关键词/正则/分组/流向/颜色角色；载入槽位包；搜索。
- **隐私**：三档脱敏、剪贴板/主机/模糊开关、黑名单与关键词 chips、三条样本实时展示「原始 → 展示/复制」。
- **规则**：触发器列表、开关、新增/编辑/两步删除构建器（指标/事件条件、目标、脉冲/加权/保持/置顶/告警、冷却）、免打扰时段、聚合三项。
- **数据与发布**：4 套完整预设（轨道银白 / 霜蓝信号阵列 / 曜金极简 / 余烬警戒）、名称描述、JSON/YAML 导出、JSON/YAML 导入（校验失败以内联错误呈现，不破坏当前工作区）、最多 8 条本地快照（保存/恢复/删除、变更前自动备份）、一键恢复默认（两步确认）、WE 侧栏建议 JSON、`slots_json`/`rules_json` 复制按钮、上架前检查清单。
- 所有界面修改 55–70 ms 内通过 `postMessage` 同步到 iframe 运行时；刷新后工作区与快照保留（`localStorage['cltOrbitalStudio.v1.*']`）。预览可切换「适应窗口 / 1:1 原尺寸」；无 `alert/confirm/prompt`，无外部网络请求。

![Preset Studio 槽位拖拽界面](docs/screenshots/studio-slots.png)

## 截图

| 11 套界面架构主题总览（同样数据、不同结构） |
|---|
| ![](docs/screenshots/architecture-gallery.png) |

| 11 · 纤维光场（v1.10.0，余烬配色；真实事件触发径向纤维脉冲） | 纤维光场的真实信号因果追踪（抽屉内） |
|---|---|
| ![](docs/screenshots/fiber-field.png) | ![](docs/screenshots/fiber-trace.png) |

| 默认 2560×1440（模拟流） | 伴侣实时遥测（真实宿主） |
|---|---|
| ![](docs/screenshots/wallpaper-2560x1440.png) | ![](docs/screenshots/live-companion.png) |

| 扇区抽屉下钻 | 自定义主题 · 36 槽位 · 无左栏 |
|---|---|
| ![](docs/screenshots/sector-drawer.png) | ![](docs/screenshots/custom-theme-36slots.png) |

| 1920×1080 | 3440×1440 超宽 | 1080×1920 竖屏 |
|---|---|---|
| ![](docs/screenshots/resolution-1920x1080.png) | ![](docs/screenshots/resolution-3440x1440.png) | ![](docs/screenshots/resolution-1080x1920.png) |

| 进程详情弹窗（模拟预览） |
|---|
| ![](docs/screenshots/process-inspector.png) |

| 网络链路诊断与按需探测（模拟预览） |
|---|
| ![](docs/screenshots/network-inspector.png) |

| 音乐驱动的神经元律动（离线 shim 频谱，v2.0.0） |
|---|
| ![](docs/screenshots/audio-neural.png) |

| 完整连接与细节核心（v2.0.0：中心放大，全部轴突接入核心） |
|---|
| ![](docs/screenshots/neural-core-closeup.png) |

| 事件驱动的神经脉冲与核心反馈（E2E 注入合成告警事件） |
|---|
| ![](docs/screenshots/neural-response.png) |

| AI 控制台解锁门（v2.0.0：轨道背景与本地字体） | AI 控制台解锁后（v2.0.0：含 DESKTOP VOICE 状态、开关与语音设置入口） |
|---|---|
| ![](docs/screenshots/ai-console-gate.png) | ![](docs/screenshots/ai-console.png) |

| AI 控制台空状态（v2.0.0：语音待命、上下文默认关闭） | HUD AI 状态浮层与顶栏 AI 入口（v2.0.0，测试厂商，隐蔽模式关闭） |
|---|---|
| ![](docs/screenshots/ai-console-empty.png) | ![](docs/screenshots/ai-hud.png) |

| AI 语音设置（v2.0.0：神经音色、回答语气、云端识别、试听与最近朗读状态） | DeepSeek ASR 设置（v2.0.0：自动检测语种、无需模型） |
|---|---|
| ![](docs/screenshots/ai-voice-settings.png) | ![](docs/screenshots/ai-deepseek-asr.png) |

更多截图见 [docs/screenshots/](docs/screenshots/)：**Companion Center 运行/离线状态（v3.0.0）**、**动作中心（v3.0.0）**、**原生迷你 HUD（v3.0.0）**、11 套架构的 2560×1440 原图、新主题的径向脉冲与因果追踪、SHIPBOARD 三舰系与 Studio 舰载界面、AI 控制台 HARBOUR/DRIFT、网络观测站与 NextTrace 路径（DRY RUN 示例）、DeepSeek ASR 语音设置、悬停高亮、隐蔽/勿扰、原生 WE API 路径、64 槽位英文界面、Studio 外观/规则构建器/数据与发布、1:1 预览。

## 验证结果

- **v3.0.0 原生动作、自动化、Mini HUD 与桌面应用化（自动 + 本机原生确认框/GUI/安装验证）**：`npm run verify` 退出码 0（[`verify-v3.0.0.log`](tests/e2e/artifacts/verify-v3.0.0.log)，**78,892 bytes**）；Rust 单元 **153 通过 / 15 ignored**（新增 actions 7、Bridge 动作 API/聊天 2、ui_prefs 2、autostart 1、update 2）、wire 1 + native 3；Node 单元 96/96、AI 37/37、主 E2E 21/21、AI E2E 2/2；已安装 release 的 AI/HUD 2/2 与 WE/Studio 21/21 全部通过。安装版 **`clt-backend 3.0.0`**（**6,828,032 bytes**，SHA-256 `727e28dea8f380e94da07c05e22596e3f042cf153f15b745caba641deec71afd`；PE 子系统 GUI 2，FileVersion/ProductVersion 3.0.0；桌面/开始菜单 `CLT ORBITAL` 与开始菜单卸载快捷方式、`uninstall.ps1`）。本机 Medium Integrity GUI 零参数实测 **34 项全部通过**：7 按钮、动作 API、**真实 Windows 原生确认框点击“否”后取消并审计 `source=console/kind=setMute/cancelled=true`**、Mini HUD 380×92/顶层+鼠标穿透+分层+工具窗样式与 `ui.json` 持久化、主窗隐藏及服务离线时保留、同 PID 重启服务约 439 ms、端口冲突 OFFLINE/恢复、退出后测试进程/端口/Mini HUD 清零；测试在用户先前启动的旧 v2.6.0 伴侣（PID 17692）仍运行时仅增加 1 个自身进程并按 PID 隔离，不触碰旧进程。安装器在旧 exe 运行时先改名 `clt-backend.old-<时间戳>.exe` 再写稳定路径且不结束旧进程；`--version`/`--help`/`--once`（合法 live JSON，40 个进程与 16 核）/`--check-update`（实际访问 GitHub API，当前无已发布 Release，退出码 0）通过；Rust AI E2E 在 dry-run 下验证动作中心、审计与白名单；截图 **59 张**（54 张映射全部与最终产物 SHA-256 一致 + 2 张合成 + 3 张 v3.0.0 原生实拍）；本机 WE **13/13** 资源一致且 `project.json` 未改写。正式 release 的 UAC 同意框、真实鼠标托盘点击、真实登录计划任务、高 DPI/多显示器 Mini HUD 与实际卸载路径仍需人工确认，详见 [docs/07](docs/07-verification.md)、[docs/13](docs/13-native-actions.md)、[docs/14](docs/14-native-hud-and-desktop.md)。
- **v2.6.0 独立 GUI EXE 入口（历史基线，自动 + 本机 GUI 验证）**：release 改为 Windows GUI 子系统（PE subsystem **2**；debug 仍为 console），**无参数**直接启动托盘 + Companion Center + 单进程服务，`03` 仅保留兼容；安装器写入两层 `project-root.txt` 并创建桌面 **`CLT ORBITAL`** 快捷方式；`--version`/`--help`/`--once` 通过管道输出正常。Rust 单元 **139 通过 / 15 ignored**（新增启动分流 3 项与 hint 校验 1 项）、wire 1 + native 3 通过；Node 单元 96/96、AI 37/37、主 E2E 21/21、AI E2E 2/2；已安装 Rust release 的 E2E 21/21 与 2/2 全部通过；最终 `npm run verify` 退出码 0（[`verify-v2.6.0.log`](tests/e2e/artifacts/verify-v2.6.0.log)，**75,702 bytes**），安装 **`clt-backend 2.6.0`**（**6,569,984 bytes**，SHA-256 `ce9b86c5b70f9b2fbf0d690358e28052c78b867dfe4cbb6b8099a2d3d6cf13e5`）。本机 Medium Integrity GUI 零参数实测 16 项全部通过：仅 exe 同目录 hint 也能定位项目根、只有一个 `clt-backend.exe` 且 27990/27991 由同一 PID 监听、`voiceReady=true`/`hotkeyRegistered=true`、关闭只隐藏、托盘消息重开、同 PID 重启约 226 ms、端口冲突 OFFLINE/释放后恢复、退出后进程与端口清零；release 另确认 GUI 子系统、版本元数据、`--version`/`--help`/`--once`、安装版 1 枚图标、hint 内容与桌面快捷方式目标/工作目录正确。截图 57 张（含 2 张 v2.6.0 原生窗口实拍）；本机 WE 13/13 资源 SHA-256 一致且未改写 `project.json`。正式 release 的 UAC 同意框与真实 Explorer 双击/桌面托盘点击仍需按 [docs/12](docs/12-companion-ui.md) 与 [docs/07](docs/07-verification.md) 人工确认。
- **v2.5.0 单进程与单托盘图标（历史基线）**：Rust 单元 **135 通过 / 15 ignored**（新增 `in_process_service_starts_stops_and_restarts_on_the_same_port`）、wire 1 + native 3 通过；Node 单元 96/96、AI 37/37、主 E2E 21/21、AI E2E 2/2；已安装 Rust release 的 E2E 21/21 与 2/2 全部通过；最终 `npm run verify` 退出码 0（[`verify-v2.5.0.log`](tests/e2e/artifacts/verify-v2.5.0.log)，74,830 bytes），安装 **`clt-backend 2.5.0`**（6,564,864 bytes）。本机 Medium Integrity GUI 实测确认：启动后只有一个 `clt-backend.exe`，27990/27991 由同一 PID 监听，Companion Center 显示同 PID/“同进程”；隐藏语音热键窗口在同一进程且 `/api/assistant` 返回 `voiceReady=true`/`hotkeyRegistered=true`，默认路径不注册第二枚 AI 语音托盘图标；点击“重启服务”约 215 ms 完成且 PID 不变，活动 HUD WebSocket 收到 `1001 companion restarting`；外部占用端口导致失败时界面 OFFLINE、按钮禁用，释放后重启恢复；关闭仅隐藏、托盘消息可重开、退出后唯一进程与端口释放；日志启动轮转、运行中重启追加。截图 57 张（含 2 张 v2.5.0 原生窗口实拍）；本机 WE 13/13 资源 SHA-256 一致且不改写 `project.json`。正式 release 的 UAC/自动打开/真实托盘点击与单进程取舍见 [docs/12](docs/12-companion-ui.md) 与 [docs/07](docs/07-verification.md)。
- **v2.4.0 原生伴侣界面（自动 + 本机 GUI 验证，历史）**：新增原创九档尺寸图标（`winresource` 嵌入 EXE；安装版 `ExtractIconEx` 找到 1 枚图标，FileVersion/ProductVersion 2.4.0）、`--tray` 控制台隐藏与原生 Companion Center；Rust 单元 **134 通过 / 15 ignored**（新增 GDI 颜色通道与 ICO 尺寸 2 项）、wire 1 + native 3 通过；Node 单元 96/96、AI 37/37、主 E2E 21/21、AI E2E 2/2；已安装 Rust release 的 E2E 21/21 与 2/2 全部通过；最终 `npm run verify` 退出码 0（[`verify-v2.4.0.log`](tests/e2e/artifacts/verify-v2.4.0.log)，75,290 bytes），安装 **`clt-backend 2.4.0`**（6,501,376 bytes）。本机 Medium Integrity GUI 实测确认窗口、5 个按钮、双进程/端口、停服禁用 AI 按钮、重启换 PID、关闭隐藏、托盘消息重开与退出清理；截图 57 张（含 2 张原生窗口实拍）；本机 WE 13/13 资源 SHA-256 一致且不改写 `project.json`。正式 release 的 UAC/自动打开/真实托盘点击与未签名限制见 [docs/12](docs/12-companion-ui.md) 与 [docs/07](docs/07-verification.md)。
- **v2.3.0 SHIPBOARD 主题（自动）**：`tests/unit/shipboard.test.ts` 新增 5 项（三舰系与色板唯一性、对比度阈值、配置/WE 往返与旧配置回退、WE 标签与全部语言包、HUD/Studio 作用域与 AI 控制台令牌镜像），单元总数 **96/96**；主 E2E 增为 **21 步**，Node legacy 与已安装 Rust release 各 21/21（新增 `Shipboard themes` 步骤覆盖 OXIDE/HARBOUR/DRIFT HUD、经典主题回归、SHIPBOARD 网络观测站、Studio 三舰系切换与预览、皮肤/舰系卡片）；AI 集成 E2E 2/2 增加控制台默认 OXIDE、三舰系与 ORBITAL 切换及持久化断言；Rust 132 单元 + 1 wire + 3 native 通过，15 项 live ignored；已安装 `clt-backend 2.3.0`。本轮 verify 日志、机器可读结果、截图与 WE 合并验证见 [docs/07-verification.md](docs/07-verification.md)。

- **v2.2.0 网络观测站（自动）**：新增 `tests/unit/netAudit.test.ts`（5 项）与 Rust `net_audit::tests`（6）/`nexttrace::tests`（4）；浏览器 E2E 增为 20 步，Node legacy 断言新标签锁定且不伪造，Rust dry-run 断言出口审计 3 provider、DNS 出站、3 目标线路采样、NextTrace 状态与 4 跳渲染，全部以 `DRY RUN` 明确标注。真实网络手工 live 诊断（本机 Cloudflare WARP 出口、ASN/路由源/DNS 出站、10 次采样 0% 丢包、NextTrace v1.7.7 2 跳到 1.1.1.1）与限制见 [docs/10](docs/10-network-observatory.md) 和 [docs/07-verification.md](docs/07-verification.md)。最终 `npm run verify`：单元 91/91、AI 37/37、主 E2E 20/20、AI E2E 2/2、Rust 132 单元 + 4 集成、Rust 浏览器 E2E 2/2 与 20/20。
- **v2.1.0 验证（自动）**：64 路全实时矩阵单测验证 64 个槽位的 id/标签/短标签/数据源身份全部唯一、14+16+34 组成、无预留通道、Schema/配置接受 `core`/`cpuRank` 且拒绝越界索引、WE 与 Studio 强制 64 槽与关闭模拟、自定义 JSON 覆盖绑定但仍严格 64 槽；两条新浏览器 E2E 在 Node 回退与已安装 Rust release 上验证 64 路全实时数据（逐核与逐进程排名逐项等于最新快照）和离线/断连全部 `--` 且零模拟事件。最终 `npm run verify` 结果与完整运行记录见 [docs/07-verification.md](docs/07-verification.md)。
- **v2.2.0 默认 Rust 后台（自动）**：`npm run rust:test` 通过 **132 项单元测试 + 1 项 companion wire 集成测试 + 3 项 native runtime 集成测试**（另有 15 项需真实硬件/网络/权限的 `#[ignore]` live 诊断，不计为失败）；`npm run rust:e2e` 把现有浏览器 E2E 调到已安装的 Rust release 后台，AI 控制台/HUD **2/2** 与 WE/Studio **20/20** 全部通过。`npm run verify` 现会在原有 Node/legacy 验证之后继续执行 Rust check/test/build/install/E2E；v2.2.0 的完整运行记录见 [docs/07-verification.md](docs/07-verification.md) 与 [docs/09-rust-backend-migration.md](docs/09-rust-backend-migration.md)。真实 Windows Event Log 查询/格式化、Toast 基线、启动器拉起/单实例/看门狗、SAPI 识别/合成与 Edge 神经语音/播放等 live 诊断结果与限制也在该报告中列明。
- **单元测试 96 项全部通过**（`npm run test:unit`）：配置校验、JSON Schema（Ajv 2020-12）校验默认配置与全部预设、**SHIPBOARD 舰载终端主题**（三舰系唯一性、对比度阈值、皮肤/配色配置与 WE 往返、旧配置回退、WE 标签、AI 控制台令牌镜像与作用域）、**网络观测站**（结果清洗边界、代理/隧道/hosting/多出口/DNS ASN/路由差异迹象、NextTrace 与线路采样结果裁剪）、**64 路全实时矩阵与严格无模拟**（唯一数据源、强制 64 槽、核心/进程排名字段边界、协议清洗 `cpuCoreLoads`、离线快照语义、Studio 完整预设）、`project.json` 结构/本地化/条件/精度/保留键、WE 属性→配置往返（含自定义颜色/槽位/触发器）、无效 JSON 降级、隐私脱敏/黑名单、事件匹配、触发器时序/冷却、音频自动增益与衰减、协议清洗钳制（含网络字段上下限）、模拟器场景、**神经冲动调度**（事件沿 `flowTarget` 级联到核心、强事件双脉冲、静态冻结/恢复、环境自发信号跳过静音槽位、性能档/动效档预算、AI 视觉冲动只走 ambient 池且不增加事件计数、**音乐频段空间映射、音头触发与一次中继、持续音电流、静音消退/静音扇区/static 冻结、音乐不污染事件计数**）、**11 套界面架构**（枚举唯一性、Schema/配置往返、旧配置回退 `orbital`、WE `layout_theme` 独立映射与非法值回退）、AMD Ryzen Master 温度输出解析、媒体控制 helper 白名单 dry-run、Windows 通知 helper 自测（事件形状/文本清理/长度边界）、**Windows 事件日志 helper 自检（ready + security 事件形状）与本机健康阈值监控（持续采样/锁存/冷却/间隙重置/忽略模拟快照）**、**伴侣 local-events 能力与 security 事件转发、托盘启动器 ASCII/脚本语法与 03 启动方式静态检查**、进程控制 helper dry-run（身份匹配/保护名单/不结束目标）、网络探测 helper 回环 Ping 指标、链路质量评分与速率格式、伴侣默认关闭 `process-controls`/`net-probes` 且无 token 时拒绝启用、进程路径脱敏、遥测插值/静态吸附/空传感器处理/轨迹窗口/媒体进度、**AI HUD 客户端**（token 握手、状态清洗与截断、协议外帧忽略、`assistantAvailable`/`assistantActive` 解析、`assistant-command` toggle 发送、暂停断连、恢复重连）、**版本单一来源**（package.json / package-lock / HUD / Studio / 伴侣 / AI 控制台接线守卫）、**12 语言支持目录**（语言/WE/navigator 映射、每语言完整键与数组、占位符一致与真实翻译比例、模拟事件与版本占位符、WE 14 区域块/113 token、支持链接 Markdown/REL 安全）、四份样式表全部 `font-size` 的 12px 下限静态守卫，以及 README/docs 本地 Markdown 链接与截图目标存在性的发布守卫。
- **AI Bridge 37 项测试全部通过**（`npm run test:ai`）：用本机 mock 厂商服务器验证 OpenAI-compatible / Anthropic / Gemini / DashScope / Ollama 的列表与 SSE/NDJSON 流式解析；密钥脱敏；控制台/静态资源 CSP；API/WS token 与 Origin；环境变量凭证和 `CLT_AI_DATA_DIR` 隔离；保存密钥触发刷新、失败保留列表并脱敏；选择/自动选择与持久化重启；单流互斥与停止；NDJSON 错误；presence 截断与定时 idle；定时自动刷新；参数校验与请求体上限；**桌面助手**（opt-in 语音能力、认证设置读写/校验/持久化，含 `voice`/`persona`/`sttEngine`/`sttProvider`/`sttModel`/`sttLanguage` 校验与重启持久化；`desktop-voice` 能力与 `assistantAvailable`/`assistantActive` 状态、WS toggle 与热键触发、transcript→`/api/chat` assistant 模式、只读上下文字段白名单及主机名/IP/适配器/账户/硬件标识排除、语音回合记忆上限、语音播报开关、清空会话的 409 忙碌保护、朗读中断与思考中再次热键取消；**云端转写**流：预检未配置厂商时绝不打开麦克风、WAV 以 multipart 发往 `/audio/transcriptions` 且带 Bearer Key/模型/语言、返回文本进入助手回合、上传中再次热键可中止、临时 WAV 在成功、失败与取消路径均被删除、音频字节不进入聊天请求；**v1.11.0 增补**：DeepSeek 官方 `/v1/tools/asr`、当前厂商解析、仅发送 `file` 而不带模型/语言字段、自动语种和临时 WAV 清理；**v1.8.0 增补**：试听接口/回退状态与失败状态、单回合音色/语气/转写厂商快照（录音期间切换当前厂商仍使用触发时厂商）、录音非法 WAV/超大文件拒绝、辅助程序上报路径不可信、临时文件清理与神经朗读冷却/回退）；以及控制台 HUD 同源视觉的本地字体声明、7 个 WOFF2 字体的可访问性/类型/文件头、`font-src 'self'` CSP 与无远程资源检查。测试不访问真实厂商或真实密钥，语音 helper 以 fake 注入，不打开真实麦克风或扬声器；试听 E2E 只检查按钮/默认状态，不点击会发声的入口。
- **Playwright E2E 21 个步骤全部通过**（`npm run test:e2e`）：静态产物无外部资源、离线 `file://` 首屏、**音乐驱动的神经律动**（浏览器 shim 频谱触发视觉专用 `spawnedAudio`、局部 `audioPeak` 与核心 `audioBreath` 并保存截图 `audio-neural.png`）、**连线几何**（`coreConnections=24`、`basalTrunks=12`、`coreContactGapPx=0`，每条轴突终扣都贴合核心外环）、**神经光丝**（环境自发信号、合成告警事件双脉冲、`notify → im → core` 级联、核心反馈与多回路并发画面）、**界面架构**（11 套主题的 6 面板可见、2560×1440 无内容溢出、核心在屏内、11 个几何签名互不相同、11 张架构截图、`spine` 的 DND 仍可点击、1920×1080 全量适配；**11 纤维光场**额外验证纤维底图/珠链缓存、真实事件触发的径向脉冲、抽屉因果追踪与真实规则命中，以及切回 `orbital` 后纤维渲染与追踪关闭）、**逐帧平滑**（在 1000ms UI 节流下数值/进度条/媒体进度仍连续变化，两个示波器按帧重绘）、悬停+抽屉动作、**进程详情弹窗**（模拟预览下字段完整、结束按钮禁用、复制 PID、Esc 关闭；实时下结束按钮解锁、二次确认/取消、dry-run 结束请求、宿主/进程信息与路径脱敏）、**网络诊断弹窗**（模拟下显示链路信息/评分/连接状态且五个探测按钮禁用；实时下 token 能力解锁、五类探测 dry-run 成功、保留最新 4 条结果且结果区无内层滚动、1366×768 下点击上下翻页按钮可到达全部结果、复制摘要、本地 IPv4/DNS 遮蔽、Esc 关闭）、DND/隐蔽/核心点击/黑名单清除/打码/三档脱敏、全部属性实时生效（36 槽位/自定义色/字体/模块/聚合/JSON 规则告警）、原生 WE API 桩（无 shim、6 监听注册、媒体、暂停零 rAF 冻结 Canvas/时钟、恢复）、FPS 上限/性能档/static（含示波器按需绘制）、1080p/超宽/竖屏/DPR2、**12px 字体下限专项审计**（64 槽位 / 0.8 缩放 / 英文 / 放大缩放侧栏不裁切 / Studio 窄屏与 1:1 预览）、**媒体控制**（无伴侣按钮禁用；伴侣 `controls` 能力解锁；六个动作 dry-run 验证，不触碰真实媒体/音量）、**通知与本地事件通道**（伴侣通告 `notification` 与 `security` 桶；启用真实来源后对应桶的模拟事件被清除；测试通知与测试本地事件进入信号流并显示「宿主」来源、正确的时间戳与严重度；安全事件不重新出现模拟项）、**特权控制安全**（恶意网页 Origin 不获得 `process-controls`/`net-probes` 能力且结束请求被拒绝）、**64 路全实时离线**（先让默认模拟产生事件，再切到 `realtime64`：`slot_count=24` 与 `simulation_fallback=true` 被覆盖，64 槽全部 `--`、`origin=sim` 事件清零、来源为离线，等待后仍无模拟值/事件）、**64 路全实时在线**（新启动的测试伴侣、token 鉴权；64 个通道 id/标签/短标签/数据源唯一；14+16+34；逐核与 34 个进程排名逐项等于最新快照；`source=live`、badge/feedBadge 均为 live；DOM 不出现 SIM；杀掉伴侣后 64 槽全部 `--` 且无模拟事件）、**网络观测站**（Node legacy 的审计/NextTrace 标签如实锁定；Rust dry-run 下出口审计 3 个 provider、DNS 出站、3 目标线路采样、NextTrace 状态与 4 跳渲染，DRY RUN 标记可见）、Studio 全流程（11 张架构卡片与预览切换、拖拽/外观/隐私/规则/备份/导出/导入/刷新持久化/无对话框/无外网）、伴侣 token 鉴权→实时接管→暂停断连→重连→杀进程回退。
- **AI 集成 E2E 2 个步骤全部通过**（`npm run test:e2e:ai`，真实伴侣 + AI Bridge + Chromium + 本机 mock 厂商；Windows 上以 `--assistant` 启动并等待真实语音 helper 就绪）：错误/正确 token、URL 中移除 token、密钥掩码且不回显；保存密钥自动刷新厂商目录、手动刷新发现新模型、不静默切换当前模型、模型选择、流式对话/停止按钮、拒绝把厂商输出当 HTML 执行；本地 Rajdhani / Orbitron / JetBrains Mono 实际加载、1440 宽度无横向溢出、解锁门/空状态/对话后截图；**控制台 DESKTOP VOICE 区**显示真实语音待命、语音播报默认开、只读桌面状态默认关，并通过 UI 实际切换两个开关验证 `/api/assistant` 持久化；**v1.7.0 语音设置**默认神经音色/温暖语气/本机识别，v1.8.0 额外断言试听按钮在 helper 就绪后可用、“最近朗读”初始状态与神经语音依赖探针，展开后通过真实 UI 切换神经音色、回答语气、云端识别、OpenAI 兼容转写厂商、转写模型与语言并逐一验证 `/api/assistant` 回显、保存、持久化（期间不触发麦克风或语音播放），同时验证本地模式下云端字段隐藏、云端模式提示“OpenAI 兼容协议不等于支持转写”、1440×960 无横向溢出并保存 `ai-08-console-voice-settings.png`；v1.11.0 又在同一本机 mock 上先用真实 UI 保存 DeepSeek Base URL/Key，再把转写厂商切换到 DeepSeek，验证预检 ready、语言/模型字段禁用、`/v1/tools/asr` 自动识别提示并保存 `ai-09-console-deepseek-asr.png`（不调用真实 DeepSeek）；**HUD 顶栏 AI 入口**在 helper 就绪时显示且空闲为 OFF，普通控制台对话不会误点亮它；HUD 能力通告与自定义 AI 端口、`thinking → answering → done` 浮层、12px 字号下限、神经视觉冲动增加、HUD 页面不包含密钥/token、`stealth` 隐藏对话、错误状态显示与 idle 自动隐藏。整个流程使用临时 `CLT_AI_DATA_DIR`，不写真实用户配置、不访问真实厂商；E2E 只启动热键 helper 并检查状态，不点击会打开麦克风或播放声音的入口。
- **WE 本体**：自动化环境无法启动 Wallpaper Engine；真实编辑器导入、音频/媒体、桌面层与暂停占用请按 [docs/03 §9](docs/03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 人工确认。E2E 的原生 API 路径用假 WE API 在不加载 shim 的情况下验证了同一套顶层监听/属性/媒体/暂停契约。
- 当前实测截图来自渲染尺寸：2560×1440、1920×1080、3440×1440、1080×1920；像素画布在 DPR=2 下仍等于 CSS 尺寸。

## 项目结构（源码）

```text
src/shared/     配置/隐私/指标/WE 属性/国际化 单一事实来源（无 DOM 依赖）
src/platform/   weHost 监听桥、浏览器 Shims、属性→配置映射
src/runtime/    HudEngine、事件存储、触发器、音频、模拟器、WS 客户端、UI 与组件
src/renderer/   Canvas 2D FUI 渲染器（离屏缓存 + 动态层 + hitTest）
src/studio/     Preset Studio（iframe 预览、5 个 Tab、拖拽槽位图、规则构建器、导入导出/备份）
src/ui/         自绘 SVG 图标与 Logo
src/styles/     字体声明、运行时与 Studio 样式（rem 响应式、无外部字体）
src/assets/     本地字体与噪点纹理
static/         运行时/Studio HTML 模板（经典脚本引用本地打包资源）
scripts/        build / generate-project / generate-schema / serve / merge-we-project / run-unit / check-deps / rust 安装与 E2E 包装
rust/           默认原生后台（clt-backend：遥测/协议/控制/AI Bridge/语音/托盘启动器）+ workspace Cargo 配置与说明
companion/      legacy Node 回退（旧 companion + PowerShell helper + 启动器；v3.0.0 默认入口是独立 GUI exe/快捷方式，03 仅兼容）
ai/             AI Bridge 网页与控制台 + legacy Node 实现（v2.0.0 默认由 Rust 后台提供同一 API/资源）
tests/          Node 单测/AI 测试与两套浏览器 E2E + Rust 测试与产物
docs/           架构 / Schema / WE 接入 / 伴侣 / 上架清单 / 坑点 / 验证 / 迁移 / 截图
wallpaper/      构建产物：纯净 WE Web 壁纸（index.html + project.json + assets/，含 12 套语言包约 1.04 MB）
studio/         构建产物：Preset Studio 静态站点（不随壁纸发布）
```

## 已知边界与诚实声明

- **纤维光场主题的边界（v1.10.0）**：默认仍是 `orbital`，新主题只在 `architecture === 'fiber'`（WE `layout_theme=fiber`，选项 `11 · 纤维光场`）时启用。纤维束/珠链底图和静态针丝进入离屏缓存；动态层只叠加少量珠链高光、悬停透镜和事件脉冲，沿用唯一 rAF 与既有 FPS 限制。事件径向脉冲由已有的真实 `slot.pulse` 驱动；没有事件时不会循环播放爆发。抽屉因果条读取真实来源、关键词/正则、实际 `flowTarget`、已启用规则与最新事件的真实条件匹配；它是诊断拓扑，不是“AI 思考过程”，也不宣称每个列出的规则都刚刚触发（芯片数字来自规则引擎累计次数）。它不新增 WE 属性、事件桶、语言体系或数据采集；旧 10 套主题继续走原有布局/绘制样式。可随时选回 `01 轨道中枢` 撤销可见效果。
- **托盘与权限（v1.9.0 起；v2.0.0 原生；v2.6.0 独立 GUI 入口）**：默认入口是直接双击已安装的 GUI exe 或桌面 `CLT ORBITAL` 快捷方式（`03` 仅兼容），由安装的 Rust 托盘启动器（`launcher.rs`）管理；release 使用 Windows GUI 子系统，不再需要 cmd/VBS 的 `--tray` 包装，也不启动 PowerShell/WinForms 或 Node；安装器写入的 `project-root.txt` 让安装版从任意目录启动，快捷方式直接指向已安装 exe。启动器创建单实例互斥量；v2.5.0 起宿主与服务在同一进程内，不再需要后台子进程或 `--parent-pid` 看门狗（手动 CLI 服务模式仍支持该参数）。菜单提供状态、`Open Companion Center`、`Open AI Console`、`Copy Shared Token`、`Open Logs Folder`、`Restart Companion`、`Quit CLT Companion`。v2.4.0 起使用嵌入的原创品牌图标，首次启动自动打开原生 Companion Center；单击/双击托盘图标打开 Companion Center。窗口说明单进程内的界面/服务线程分工，显示同一个 PID、端口/权限边界，并提供打开 AI 控制台、复制令牌、打开日志、重启与退出；关闭窗口只隐藏，托盘与后台服务继续运行。日志目录是 `%LOCALAPPDATA%\CLT-ORBITAL\logs\`，宿主每次启动时轮转，保留最近 5 份旧日志；同一次运行内重启服务追加到当前日志；日志可能包含进程名、错误和 AI 端点等本机诊断信息，分享前请检查。**托盘化不等于降权**：完整功能启动器、AI Bridge 与内置语音线程仍以同一个管理员令牌运行，release 未签名（Windows 可能显示“未知发布者”）；若要避免长期管理员权限，请使用不带 UAC 的手动命令并只启用必要参数。legacy PowerShell 启动器的可见控制台模式仅保留作手动诊断，不是默认入口。
- **原生动作与自动化边界（v3.0.0）**：动作引擎只执行 `actions.rs` 固定目录中的白名单动作，不提供任意 shell；`openApp`/`runScript` 目标只能由本机用户手动写入 `%APPDATA%\CLT-ORBITAL\actions.json`（`CLT_ACTIONS_CONFIG` 可覆盖），API、动作中心与 AI/语言模型都不能新增或启用白名单/规则。交互执行一律经原生 Windows 确认框（默认“否”），共享 token 不是执行许可；同一时刻只允许一个待确认动作。规则是用户手动配置的预授权自动化（`automationEnabled` + 规则 `enabled` 同时为真才运行，不逐次弹确认）；触发时仍校验白名单、写入 `actions-audit.log`（JSONL，约 2 MB 轮转），`openUrl` 的审计摘要移除查询串/fragment。脚本仅支持 `.ps1`/`.exe`，以伴侣当前管理员权限运行，每次交互执行都会显示危险警告；请只加入可信绝对路径。本版**不直接切换** Windows 专注助手/勿扰或通知开关（只打开固定 `ms-settings:` 页面）；音量只控制默认输出端点的系统音量；不提供按应用混音。动作/AI 命令在 API/语音路径可用，控制台文本输入仍要求先选择模型；legacy Node 后端没有动作引擎并会如实显示不支持。动作日志包含动作类型、来源、摘要与结果，可能含本机应用/脚本路径，分享前请检查。完整说明见 [docs/13](docs/13-native-actions.md)。
- **迷你 HUD、自启动与更新边界（v3.0.0）**：`CltMiniHud` 是同一进程内的可选原生遥测摘要（默认 380×92 px@100% DPI，默认关闭 `miniHud=false`），只显示 CPU/MEM/GPU/下行网速与状态/时间，不显示窗口标题、通知正文或 token；“全屏时隐藏”是按前台窗口覆盖所在显示器的启发式，不读取屏幕内容、不挂钩输入、不绕过反作弊/反作弊检测。高 DPI、多显示器混合缩放与真实桌面托盘菜单点击仍需人工确认；托盘菜单中的实时开关已由窗口样式/偏好逻辑测试，但真实鼠标点击未自动化。`Auto-start at logon` 计划任务以**最高可用权限**启动已安装 exe 的 `--tray`（当前用户 `ONLOGON`，release 才开放，默认关闭），这是显式同意后的安全取舍；本轮未能自动创建/登录验证该任务。`--check-update` 只在用户显式运行时访问 GitHub Releases API，不自动下载/执行更新包；仓库尚无已发布 Release 时输出“未找到”并正常退出。安装器遇到运行中的旧版会用 `clt-backend.old-<时间戳>.exe` 改名方式安全替换稳定路径，旧进程不会被结束，退出旧托盘后需重新双击快捷方式；卸载默认保留 `%APPDATA%\CLT-ORBITAL` 的 AI/动作配置与审计，`-Purge` 才删除。详见 [docs/14](docs/14-native-hud-and-desktop.md)。
- **本机真实事件的边界（v1.9.0）**：真实事件目前只有三类来源——Windows Toast、真实遥测阈值告警、新到的 System/Application 日志 Critical/Error 记录。启用 `--local-events` 后，遥测告警以 CPU 负载 90%（3 拍）/温度 88°C（2 拍）/内存 92%（3 拍）/磁盘 95%（2 拍）为触发条件，带释放阈值、锁存、冷却及 60 秒遥测间隙重置；只接受 `source=live` 的快照。事件日志 helper 启动时以已有记录的 RecordId 为基线，不重放旧记录，不读取 Security 日志；每条事件只携带首行文本（标题，最多 220 字符，可能含名称/路径）及提供程序、日志名、事件 ID 元数据，随后仍受壁纸端脱敏/黑名单/关键词规则约束。默认不启用本地事件；完整功能启动器会启用。它不连接邮箱、IM、日历或 RSS，不读取微信/QQ 数据库、不 OCR、不监听剪贴板、不抓包；那些桶仍由模拟器提供并标注「模拟」。若 Windows 拒绝读取某个日志，只有该来源不可用，遥测与其他日志继续工作。
- 纯 WE 环境无法访问真实系统通知/IM/邮件/剪贴板/进程。默认使用模拟消息流；系统通知是可选例外：用完整功能入口（直接双击已安装 exe/快捷方式，或兼容的 03）启动伴侣并授予 Windows 通知访问权限后，启动后新到的 Toast 文本才会作为真实通知进入信号流。启动前已有的通知、已关闭/错过的通知、非 Toast 通知以及 IM/邮件/日历/剪贴板内容不会采集，仍显示「模拟」或不可用。真实通知源不可用时，信号流继续使用模拟通知并向日志报告原因。
- `cpuTemp`：v2.0.0 默认 Rust 后台在管理员启动且磁盘上存在 Authenticode 有效、签发者为 AMD 的 Ryzen Master SDK CLI 时由独立线程后台读取；SDK 未安装、非 Ryzen、未提升权限或读取失败时为 `null`，UI 显示 `--`（核心区仍显示 `THERMAL // --`）。legacy Node/PowerShell 回退在普通权限会尝试 ACPI 热区；默认 Rust 版本不伪造读数。`cpuFreqGhz`、`gpuTemp` 仍为 `null`（显示 `--`/`-- GHz`）。AMD CLI 不随本项目分发，使用须遵守本机 AMD SDK 的许可。
- 媒体面板的上一首/下一首/播放暂停/音量±/静音只写系统媒体键和音量键：Wallpaper Engine 官方 Web 媒体 API 只提供状态、属性、封面与时间线读取，没有控制回调。控制需要已连接且通告 `controls` 能力的本地伴侣；无伴侣或 `--no-controls` 时按钮禁用。音量使用系统音量键步进，UI 不读取当前音量；某些播放器/远程会话可能忽略媒体键。
- 进程结束是**显式 opt-in**：默认手动启动的伴侣不提供 `process-controls`，必须同时使用 `--allow-process-control` 与共享 token（完整功能入口——直接双击已安装 exe/快捷方式，或兼容的 03——会自动读取/生成本地 `.clt-process-token`，通过托盘菜单 `Copy Shared Token` 复制后填入 Wallpaper Engine 的 `companion_token`）；它强制终止所选 PID，未保存的数据可能丢失且不能恢复。该完整功能伴侣以管理员权限运行，因此可结束当前管理员令牌下的更多非保护进程；如不需要这种权限，请改用手动命令只启动所需能力。并且只接受当前遥测中仍存在、名称与 PID 均匹配的非保护进程；Windows 关键系统进程、伴侣自身、模拟遥测和远端网页来源会被拒绝。结束失败时保留详情窗口并显示本地化原因；结果确认后关闭详情窗口。
- 网络诊断按钮只在已连接、设置共享 token 的伴侣上解锁；`--dry-run-controls` 模式返回合成结果用于测试。真实探测会向外发送少量流量：网关 Ping 只到默认网关；公网 Ping 默认向 `223.5.5.5` 发送 4 个 ICMP Echo（最多约 4 秒）；DNS/TCP/HTTP 默认访问 `example.com` / `https://example.com/`，并可用 `--probe-host`/`--probe-dns`/`--probe-url` 替换。v2.0.0 默认 Rust 后台使用原生 ICMP/HTTPS 探测；Node legacy 回退的 HTTP/TLS 路径调用系统 `curl.exe`。这些探测不会在后台自动重复，一次只允许一个；不读取页面内容、不抓包、不修改防火墙或网络设置。链路评分是延迟/抖动/丢包/链路状态的本地启发式（非标准指标）；`mask_account` 会遮蔽本地 IPv4/网关/DNS，公网目标与解析结果不遮蔽。
- 伴侣延迟默认 ping 的是**默认网关**（局域网），因此可能显示 0–几 ms；如需探测外网请用 `--latency-host` 指定，`--latency-host none` 可完全关闭。
- 网络模式（代理/VPN）是启发式识别，不保证识别所有 VPN/代理客户端。
- 自定义主题的 `primary` 同时控制文字/线条亮度；过暗的 primary 会降低可读性（不是缺陷，请选银白系亮色）。
- 若你通过 `Create Wallpaper` 导入，WE 会生成自己的 `project.json`；请使用 `scripts/merge-we-project.mjs` 合并属性（关闭编辑器状态下），不要与编辑器并发写同一文件。
- **AI 语音可靠性边界（v1.8.0 起；v2.0.0 原生）**：legacy Node 启动器会在升级后比对直接运行时依赖与锁文件并在缺失/过期时执行 `npm install`，需要 Node.js、网络和可写的项目目录；默认 Rust 完整功能入口只要求已安装的原生可执行文件存在，重装用 `npm run rust:install`。一次语音提问在触发时固定当时的音色、回答语气与转写目标；“转写厂商=当前厂商”会固定为触发时的具体厂商，文本对话模型仍以发送聊天请求时的当前模型为准。神经朗读合成失败会回退本机并进入 2 分钟冷却，自动回复期间直接走本机、手动“试听”可立即重试神经；试听会实际发声，神经试听会发送固定试听短句。临时录音由 Bridge 生成的受限路径并由服务端校验；启动时仅清理 24 小时前、命名匹配的残留，强制退出可能仍留下临时文件直到下次启动清理。真实神经听感、人声识别与云厂商端点可用性仍需按 [docs/03 §9 第15步](docs/03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 手动验收。
- **AI 接入的边界**：AI Bridge 是可选本机服务，不随壁纸/创意工坊包发布，也不会新增 WE 属性；只有伴侣带 `--ai-bridge` 且存在非空共享 token 时才运行。24 个内置入口覆盖主流 OpenAI 兼容/Anthropic/Gemini/Ollama 协议及主要区域站点，但不是所有厂商的每一种原生协议；Azure OpenAI 部署、AWS Bedrock、Google Vertex 等需要专用签名/部署参数的接口没有原生适配（可改用兼容网关的 Custom）。厂商目录完全以其模型列表接口返回为准，列表可用不代表你的账户一定有该模型的调用额度或地区权限；视频/图像/音频/嵌入模型会出现在列表中但当前只支持文本对话。厂商密钥以明文 JSON 存在本机用户目录（不加密，依赖 Windows 账户权限）；如设备多人共用或担心本地窃取，请使用环境变量或专用低权限 Windows 账户，并注意完整功能伴侣会以管理员权限运行 AI Bridge。浏览器语音识别可能把语音发给浏览器厂商的在线服务（取决于浏览器）。桌面语音的默认识别由 Windows `System.Speech` 在本机完成；**可选的云端识别**只有在用户显式切换后，才把触发后的一句临时录音上传给所选厂商：DeepSeek 使用官方 `/v1/tools/asr` 并自动识别语种，其他 OpenAI 兼容厂商使用 `/audio/transcriptions` 且需要实际支持的转写模型；识别后删除临时文件。不是所有 AI 厂商都提供转写端点。**默认朗读由 Microsoft Edge 在线神经语音合成**（只发送准备朗读的回答文本，服务由微软提供且无官方 SLA，联网失败会自动回退本机 Windows 语音）；可在「语音设置」切回完全离线的本机音色。桌面助手提供全局 `Ctrl+Alt+Space`、托盘/ HUD 入口和 HUD 内字幕；它不是系统级置顶悬浮窗，没有唤醒词或持续监听，也不包含本地 Whisper 模型；本地识别需要已安装 Windows 语音识别语言包，热键 helper 在没有本机识别器/本机合成语音时仍可启动，控制台会提示相应本地能力缺失；麦克风权限由 Windows 控制。浏览器语音/控制台对话仍需保持控制台标签页打开；桌面语音会话与浏览器对话历史分离，语音组件不可用不影响文本对话。
- 发布后不要重命名/删除任何既有属性 key；只新增。
- 平滑读数是相邻有效采样之间的展示插值，不预测未来、不伪造传感器：触发器/告警、权限状态与导出状态仍以原始遥测为准；`motion_level=static` 会直接吸附到新采样，且伴侣自身的采样周期决定真实数据的时间分辨率（默认 2 秒）。

## 许可与致谢

- 拉丁字体 Rajdhani、Orbitron、JetBrains Mono、Share Tech Mono 以 SIL Open Font License 1.1 本地打包，许可文本位于 `src/assets/fonts/*-LICENSE.txt`。
- Edge 神经语音客户端 `msedge-tts` 2.1.1 以 MIT 许可随本项目放在 `ai/vendor/msedge-tts/`（保留上游 LICENSE；仅移除会阻断 npm 安装的 `preinstall` 钩子并精简开发脚本，运行时文件未改）。实际使用仍需联网访问微软 Edge 朗读服务；不上传麦克风音频。
- 本项目参考 Wallpaper Engine 官方 Web 壁纸文档（链接见 [docs/03](docs/03-wallpaper-engine-integration.md)）；Wallpaper Engine 与 Steam 为其各自权利人所有，本项目与其无隶属或官方背书关系。
- 本项目代码采用 MIT License（见 [LICENSE](LICENSE)）。
