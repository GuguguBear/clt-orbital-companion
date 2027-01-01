# 01 · 总体架构

> **v2.0.0 默认实现更新：** 本文下面的运行拓扑与模块职责保留协议/设计契约；默认完整后台已于 v2.0.0 改为单个原生 Rust 可执行文件（`rust/clt-backend`，由 `03` 启动器使用），Node companion、PowerShell helper 与 Node AI Bridge 仅作为手动回退保留。迁移映射、安装与验证见 [09 · Rust 原生后台迁移](09-rust-backend-migration.md)。

> **v2.3.0 更新：** 新增原创 **SHIPBOARD 舰载终端主题**（`appearance.skin = orbital | shipboard`），以及 OXIDE / HARBOUR / DRIFT 三套舰系配色；覆盖 HUD 与网络观测站、Preset Studio 自身界面、AI 控制台。HUD 默认仍为 ORBITAL 银白；主题只改变展示层，不改变采集、协议、权限或数据语义。设计与令牌见 [11 · SHIPBOARD 舰载终端主题](11-shipboard-theme.md)。

> **v2.5.0 更新：** 默认 03 的 Rust 伴侣改为**单进程、单托盘图标**：Win32 消息循环/Companion Center 主线程与本地 WebSocket、AI Bridge、遥测、通知、事件和语音线程都在同一个 `clt-backend.exe` 内，`重启服务` 保持同一 PID。AI 语音不再单独占用托盘图标，入口为 `Ctrl+Alt+Space` 或 HUD AI 按钮。本文较早提到“桌面 AI 助手托盘”“helper 子进程”的段落属于 legacy Node 回退或设计背景；当前进程/线程拓扑与边界见 [12](12-companion-ui.md)，迁移与测试见 [09](09-rust-backend-migration.md)。

> **v2.6.0 更新：** 正式启动入口改为**独立 Windows GUI 可执行文件**：双击已安装的 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe` 或桌面 `CLT ORBITAL` 快捷方式（无参数）即请求 UAC 并打开 Companion Center、托盘与同进程本地服务；`03` 仅保留兼容。release 使用 GUI 子系统；终端 CLI 参数仍可附着父控制台/重定向管道。安装器的 `project-root.txt` 让 exe 在任意工作目录定位项目根。本文的 03 入口、WinForms 托盘与 Node/PowerShell helper 拓扑属于 v2.0–v2.4 历史或 legacy 回退；当前入口与单进程拓扑见 [12](12-companion-ui.md)，架构契约与数据面不变。

> **v3.0.0 更新：** 在同一 Rust 伴侣进程内加入 **ActionEngine**：固定 10 类白名单动作（`actions.rs`）、原生 Windows 确认（默认否）、dry-run、JSONL 审计、`actions.json` 规则评估与规则监控线程；AI Bridge 在 `/api/chat` 模型调用前拦截严格本地命令，语音转录也走同一入口，语言模型不获得执行工具。架构上同时新增同一 UI 主线程上的可选 `CltMiniHud` 原生悬浮遥测窗、托盘/7 按钮 Companion Center 扩展、安装器开始菜单/卸载脚本、可选 Task Scheduler 登录自启动与显式 `--check-update` 网络检查。WE 壁纸、HUD WebSocket 协议、遥测字段与 AI 厂商数据面契约不变；动作/自动化契约见 [13](13-native-actions.md)，Mini HUD/桌面化见 [14](14-native-hud-and-desktop.md)。

> 目标形态：**Wallpaper Engine Web 壁纸（Windows / CEF 桌面壁纸层）**，纯前端静态资源离线运行；真实系统遥测由**可选本地 Companion Daemon** 通过 `ws://127.0.0.1` 提供；可选的 **AI Bridge** 以另一个回环 WebSocket 提供 AI 状态（厂商密钥只在 Bridge/本机配置中）；v1.6.0 起可选伴侣内的**桌面 AI 助手**提供托盘/全局热键与语音 helper，v1.7.0 增加 Edge 神经朗读音色、回答语气与可选的 OpenAI 兼容云端转写，呈现层仍是 HUD 字幕与顶栏按钮；v1.8.0 补上运行时依赖/端口自检、语音试听与回退诊断、单回合设置快照和临时文件校验；**v1.9.0** 将完整功能入口改为隐藏 WinForms 托盘宿主（不再保留常驻 CMD 窗口），并增加无需账号的真实遥测阈值告警与新到 Windows 事件日志源（共用现有 `security` 桶）；**v1.10.0** 新增默认不启用的 `11 纤维光场` 视觉主题：独立 CSS 布局/仪舱样式、页内门控的纤维束/珠链/径向脉冲绘制分支，以及抽屉中的真实信号因果追踪，原有 10 套布局保持经典路径；**v1.11.0** 为本地 AI Bridge/控制台的桌面语音识别新增 DeepSeek 官方 ASR（`/v1/tools/asr`），复用现有 DeepSeek Key、自动检测语种，保留默认本机识别与 OpenAI 兼容 Whisper 路径，不改变壁纸预设或 WE 属性。复杂预设编辑放在独立的 **Preset Studio**，不随壁纸打包。
>
> 纯壁纸端不假设任何原生桌面权限，不读取文件系统、不截屏、不监听键盘/剪贴板、不弹原生对话框。所有设置以 Wallpaper Engine `general.properties` 为准。

## 1. 运行时拓扑

```text
┌──────────────────────────── Wallpaper Engine（宿主壳层）────────────────────────────┐
│ 桌面壁纸层 / CEF 页面            general.properties（侧栏）     FPS 上限 / setPaused     │
│ 音频 128 段频谱                  媒体状态·标题·封面·播放·时间线                           │
└───────────────┬──────────────────────────────┬───────────────────────────┬───────────────┘
                │ applyUserProperties / applyGeneralProperties / setPaused │
                │ wallpaperRegisterAudioListener / Media*Listeners          │
                ▼                                                          │
┌──────────────────────────────── 静态前端 wallpaper/ ──────────────────────────────────┐
│  platform/weHost.ts  ── 顶层同步注册监听器；持有 rawProps / fps / audio / media / paused │
│  platform/mapProperties.ts ── 59 个输入属性（+ 支持说明）→ 强类型 HudConfig（含降级与告警）  │
│                                                                                       │
│  runtime/HudEngine.ts ── 唯一 rAF 循环、节流、数据源仲裁、规则与 UI 快照                  │
│      ├── TelemetrySmoother ── 原始快照 → 按帧插值的显示快照（触发/告警仍用原始值）          │
│      ├── TelemetryScopes ── CPU/网络示波器 Canvas：60s 窗口、逐帧滚动扫描头               │
│      ├── CompanionClient（可选 ws://127.0.0.1 客户端）◄──── WS ────┐                    │
│      ├── AiClient（可选 clt-ai WS 客户端，接收 HUD 短状态并可发 assistant toggle/stop）◄─ WS(clt-ai) ──┐ │
│      ├── Simulator（离线兜底遥测 + 模拟信号流）                      │                    │
│      ├── EventStore（每桶环形缓冲，16–512 条）                      │                    │
│      ├── TriggerEngine（指标/事件触发器 + forMs + 冷却）             │                    │
│      └── AudioAnalyzer（自动增益 + 非对称平滑）                      │                    │
│                                                                     │                    │
│  runtime/App.tsx + components/*（Preact DOM） ◄── 节流结构快照(≥100ms) + 每帧叶节点绑定  │
│  renderer/HudRenderer.ts（Canvas 2D） ◄── SlotRuntime[]（引擎写入目标，渲染器按 dt 阻尼）  │
│      ├── 离屏缓存 A：静态圆环底盘（刻度/辅助环/核心环）                                     │
│      ├── 离屏缓存 B：旋转条形码矩阵基线 + 扇区轨道                                         │
│      └── 动态层：亮条码、活动弧、音频感受膜/纤毛、内环光丝、树突/突触节点、神经冲动、核心反馈、hover/焦点 │
└───────────────────────────────────────────────────────────────────────────────────────┘
                                      ▲
                     可选本地 WebSocket（只绑定 127.0.0.1，可加 token）
                                      │
┌──────────────────── companion/（独立进程，绝不随壁纸打包）────────────────────────────┐
│ server.mjs：ws 服务、鉴权、背压、心跳；telemetry.ps1：单 PowerShell 常驻进程             │
│ 可选同进程 AI Bridge（--ai-bridge）：127.0.0.1:17891 控制台、厂商 API、clt-ai HUD WS     │
│ 可选桌面助手（--assistant）：隐藏 PowerShell helper + 一次性 listen/record/speak/playaudio │
│ 子进程；v1.7.0 默认识别本机 System.Speech、默认朗读 Edge 神经语音（失败回退本机）        │
│ v1.9.0 托盘宿主（-Tray，隐藏 WinForms）：后台 Node、菜单、token 复制、日志、重启/退出       │
│ v1.9.0 本机事件：localEvents.mjs 阈值告警 + eventlog.ps1 新到 System/Application 错误日志  │
│ 交错采样 CPU / GPU / 显存 / 内存 / 磁盘 / 网卡 / 端口 / 进程 / 前台窗口 / 网关延迟          │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

Preset Studio（`studio/` + `src/studio/`）是独立的浏览器离线编辑工具，与运行时共享 `src/shared/` 配置与隐私核心；它通过 `postMessage` 把完整 `HudConfig` 发送给同源 iframe 中的运行时（仅浏览器预览环境生效，WE 内不存在该通道）。

## 2. 模块职责划分

| 层 | 文件 | 职责 | 不负责 |
|---|---|---|---|
| 宿主壳层（Wallpaper Engine） | `wallpaper/project.json`、`wallpaper/index.html` | 壁纸层级、侧栏属性、FPS 上限、暂停、音频/媒体原生监听 | 原生文件/进程权限（网页沙盒不提供） |
| 平台桥 | `src/platform/weHost.ts`、`weShim.ts`、`mapProperties.ts`、`we-globals.d.ts` | **在模块顶层一次性注册** `wallpaperPropertyListener` 与全部音频/媒体监听；保存最新值；浏览器预览 Shims；属性映射到 `HudConfig` 并做范围钳制/JSON 降级 | 不了解界面/渲染细节 |
| 业务引擎 | `src/runtime/HudEngine.ts`、`eventStore.ts`、`triggerEngine.ts`、`companionClient.ts`、`aiClient.ts`、`simulator.ts`、`audio.ts`、`protocol.ts`、`slotRuntime.ts`、`uiState.ts`、`uiFormat.ts`、`telemetrySmoother.ts`、`telemetryScopes.ts` | 唯一 rAF 与 FPS 节流；数据源仲裁（真实/模拟/离线）；事件总线；黑名单/静音/免打扰/冷却；触发器；环形缓冲；滑动窗口事件率；已读/静音状态持久化；原始遥测与平滑显示快照；结构 UI 快照；示波器 Canvas；AI 状态（`clt-ai`）订阅、验证、截断与启停；`assistantAvailable`/`assistantActive` 投影与顶栏 AI 按钮 toggle/stop 命令 | Canvas 绘制、DOM 结构、厂商密钥、麦克风/语音合成（均由伴侣 helper 负责） |
| 渲染引擎 | `src/renderer/HudRenderer.ts`、`src/renderer/neural.ts`、`src/renderer` 内部几何缓存 | 几何布局（环径/偏心/旋转）；静态环 + 旋转矩阵离屏缓存；条码亮条、活动弧、音频感受膜/纤毛、内环光丝、树突分枝/突触节点、事件与音乐驱动的神经冲动及核心反馈、AI 阶段光环与视觉冲动、加法粒子、脉冲/告警、标签；指针命中检测 | 事件文本、脱敏决策、业务规则、AI 对话内容 |
| 展示层 | `src/runtime/App.tsx`、`src/runtime/components/*`、`liveBindings.ts`、`src/styles/*`、`src/ui/Icon.tsx`、`src/assets/fonts/*`、`src/assets/noise.png` | 顶栏、侧轨面板、核心时钟、信息流抽屉、进程详情弹窗、网络链路诊断弹窗、tooltip、toast、响应式布局；本地字体与材质；数值叶节点/表计/评分环的逐帧直接绑定 | 逐帧循环（数值叶节点不使用 Preact 重渲染；只由唯一引擎 rAF 回调驱动） |
| 共享域 | `src/shared/types.ts`、`defaults.ts`、`architecture.ts`、`config.ts`、`configIo.ts`、`privacy.ts`、`metrics.ts`、`i18n.ts`、`locales.ts`、`fonts.ts`、`support.ts`、`color.ts`、`weProperties.ts`、`weSuggest.ts`；`src/locales/*.json` | 配置 Schema/校验；11 套界面架构元数据（id/中英文名称/结构说明）；默认配色、槽位包、触发器；脱敏算法；指标/事件桶定义；12 语言文案与回退、WE 语言代码映射；按语言选择本地字体回退；WE 属性单一事实来源与支持链接常量 | DOM / Node / WebSocket |
| 伴侣采集器/控制器 | `companion/server.mjs`、`telemetry.ps1`、`amd-temp.ps1`、`media-control.ps1`、`process-control.ps1`、`net-probe.ps1`、`notifications.ps1`、`eventlog.ps1`、`localEvents.mjs`、`start-elevated.ps1`；可选 `ai/bridge.mjs`、`ai/providers.mjs`、`ai/assistant.mjs`、`ai/assistantVoice.mjs`、`ai/assistant-voice.ps1`、`ai/vendor/msedge-tts/` | 仅本机回环 WebSocket；真实 Windows 遥测（可选 AMD 温度）；网络快照（适配器/地址/网关/DNS/速率/丢包/TCP 状态/累计流量）；共享 token 下按需 Ping/DNS/TCP/curl HTTP 探测；可选媒体键/音量键控制；显式 `--notifications` 时通过 Windows 通知监听推送新到 Toast 事件；显式 `--local-events` 时用真实遥测评估持续阈值并读取新到的 System/Application Critical/Error（不读 Security 日志），两类告警共用 `security` 桶；`-Tray` 时用隐藏 WinForms 托盘宿主启动带 `--parent-pid` 的 Node，提供状态/控制台/token/日志/重启/退出并轮转日志；显式 `--allow-process-control` 时经独立 helper 校验后结束非保护进程；显式 `--ai-bridge` 时同进程托管本地 AI Bridge/控制台，管理厂商目录与流式对话，并向 HUD 广播 `clt-ai` 状态；显式 `--assistant` 时启动热键/托盘 helper，按需做一次性本机识别或云端转写录音、以及 Edge 神经/本机回退朗读，复用当前厂商/模型、可选转写厂商与只读白名单遥测上下文；触发时冻结音色、语气与已解析转写目标，提供试听与神经失败冷却回退，并校验录音临时路径 | 默认不读取通知或事件日志、默认不允许结束进程、不点击不发起网络探测；AI Bridge 默认关闭，无 Key 时不请求云厂商；始终不读取 IM/邮件/剪贴板/键盘或 Security 审计日志；不把 AI Key/对话发给壁纸；`--no-controls` 可关闭媒体控制；桌面语音不常驻监听、不持久保存音频、不提供工具/函数调用；默认识别不上传音频，仅显式启用云端转写才发送触发后的临时 WAV 并删除；神经朗读只把回答文本发给 Edge 服务 |
| Preset Studio | `src/studio/*`、`src/studio/tabs/*` | 全量配置编辑、拖拽槽位绑定、SVG 扇区图、规则构建器、隐私预览、JSON/YAML 导入导出、本地快照、WE 侧栏建议值 | 不进入 `wallpaper/`；无外部网络/CDN |
| 本地 AI 控制台 | `ai/admin.html`、`ai/admin.css`、`ai/admin.js`、`ai/assets/fonts/*` | 与 HUD 同源的银白/冰蓝仪表视觉、轨道刻度背景、方角细线面板与本地 Rajdhani/Orbitron/JetBrains Mono 字体；token 解锁门、厂商/模型、流式对话、浏览器语音与支持链接；v1.6.0 起有 `DESKTOP VOICE` 状态、语音播报/只读桌面状态/清空语音上下文，v1.7.0 增加「语音设置」面板（六种 Edge 神经音色或本机音色、回答语气、本机/云端识别、转写厂商/模型/语言）；v1.8.0 增加「试听当前音色」、最近朗读/回退原因、神经依赖探针与云端转写兼容性提示 | 不进入 `wallpaper/`；无 CDN/在线字体/内联脚本；厂商请求只由 Bridge 发起；不持久保存音频或语音历史到磁盘 |
| 桌面助手（可选） | `ai/assistant.mjs`、`ai/assistantVoice.mjs`、`ai/assistant-voice.ps1`、`ai/vendor/msedge-tts/`；HUD 入口 `src/runtime/components/TopBar.tsx` | 纯函数上下文白名单投影、按 `persona` 生成的语音优先提示与朗读文本清理；隐藏 PowerShell helper 的全局 `Ctrl+Alt+Space`/托盘、一次性的本机 `System.Speech` 识别或 `winmm` 录音、默认 Edge 神经语音合成播放（失败回退本机 SAPI）；Bridge 编排单次语音回合、可选云端转写、内存历史、设置与重置 | 不进入 `wallpaper/`；不常驻打开麦克风、不持久保存音频、不读取通知/剪贴板/屏幕/文件、不做工具调用或电脑控制；默认音频不上传，显式云端识别才上传一句临时 WAV；神经朗读发送回答正文给 Edge 在线服务；浏览器控制台仍是配置入口 |

## 3. 事件总线与数据流

### 3.1 进程内事件总线

`WallpaperHost` 继承轻量发布/订阅（`host.on(event, handler)` / `host.emit`），事件域定义在 `HostEvents`：

- `props`：合并后的 **WE 属性原始值**（不替换整个对象，逐次 merge）
- `general`：`{fps, language, languageCode}`
- `pause`：boolean
- `media`：最新 `MediaState`（仅在未暂停时发射）
- `externalConfig`：浏览器预览/Studio 注入（WE 中永不触发）
- `toast`：外部提示

`HudEngine` 是唯一订阅者；DOM 组件不直接监听宿主事件。结构/列表订阅引擎节流后的 `UiState` 快照（`engine.subscribe`），数值叶节点和表计订阅 `engine.subscribeDisplay`（仍是引擎 rAF 回调，不新增循环或定时器）；Canvas 只读 `SlotRuntime[]`、`AudioAnalyzer.bands` 与示波器历史缓冲。因此业务逻辑与表现层双向解耦。

### 3.2 属性 → 配置

```text
applyUserProperties(partial)
  → handleUserProperties 提取 .value 并合并 rawProps
  → mapWeProperties(rawProps, lang)
      · 主题 → 色板 / 自定义颜色
      · 字体、环径、偏心、旋转、条码/光丝密度、材质、动态/性能档、模块开关
      · 槽位：slot_preset + slot_count → ensureSlotCapacity；slots_json 有效则覆盖（不足 12 个自动补预留）
      · realtime64：固定 64 槽 + companion.fallbackSimulation=false（覆盖 slot_count / simulation_fallback）
      · 隐私、静音/免打扰、规则阈值或 rules_json、伴侣设置、聚合参数
      · 无效 JSON/端口/时间 → warnings（转 in-HUD toast），不抛异常
  → validateConfig（共享校验器，边界/枚举/唯一 id/流向引用等）
  → HudEngine.applyConfig
      · 重建 SlotRuntime[]；RING 配置、触发器、事件缓冲上限
      · 按黑名单清除缓存事件并累计 blockedCount
      · renderer.setConfig（重建静态缓存）、立即刷新 UI 快照
```

`slot_count` 与 `slot_preset` 关系：遥测/信号包允许 12–64，超过已定义数量自动追加唯一 `aux-*` 预留通道；极简包最多 12；**全实时 64 路**固定显示 64 槽（忽略 `slot_count`）并强制 `companion.fallbackSimulation=false`，其 64 个槽位为 14 个系统指标 + 16 个逐核负载 + 34 个 CPU 排名进程，id/标签/短标签/数据源身份全部唯一且无 `aux-*` 预留。`slots_json` 为非空合法数组时仍优先覆盖绑定内容；其他预设若长度超过 `slot_count` 只显示前 N 个，少于 12 个会补齐到 12 以符合 Schema 约束；realtime64 下自定义列表会补齐到 64 且保持严格无模拟。

### 3.3 遥测仲裁与降级状态机

```text
            props(companion_enabled=true)
                    │
              connecting ──(ws open + hello)──► linked
                    │                            │ snapshot
              retrying ◄───(onclose/onerror)─────┤
                    │                            ▼
                    │                         liveMode=true（真实数据替换模拟指标）
                    │
    fallbackSimulation=true 且超时（约 2.5s）           fallbackSimulation=false（严格实时）
                    ▼                                       ▼
             模拟遥测驱动                        offline（badge/feedBadge=offline；所有槽位 "--"）
```

- **事件信号流按桶仲裁**：未由伴侣提供的桶仍来自 Simulator 并标注「模拟」；伴侣一旦在 `hello.data.eventBuckets` 声明覆盖某桶，壁纸会跳过该桶的新模拟事件，并清除 EventStore 中已有同桶 `origin=sim` 事件（真实与规则事件保留），避免真假混排。默认伴侣 `eventBuckets=[]`；使用 `--notifications` 且 Windows 通知访问可用后，伴侣动态重发 `hello` 声明 `["notification"]` 并推送新到 Toast；使用 `--local-events` 后声明 `["security"]` 并推送真实阈值告警和新到 System/Application 错误日志。两者分别启用时只清除对应桶的模拟事件，事件面板来源为「混合」（其他消息仍为模拟），顶栏仍标注「实时宿主 + 模拟信号」；来源失效时重新回到模拟。壁纸端不关心真实事件来自通知、阈值还是事件日志，但会保留 `origin:"companion"` 与来源应用名。
- 伴侣关闭时延迟约 2.5 s 切回模拟遥测，避免短暂断线闪烁；E2E 实测伴侣进程被杀后约 2 秒完成回退（多次实测 1.8–2.4 s）。
- **严格实时（`fallbackSimulation=false`，realtime64 强制）**：完全不推进 Simulator，不接收任何 `origin=sim` 事件（启动 backlog 与每 tick 事件都不进入），切换到严格模式时立即清空 EventStore 中已有的模拟事件；断连或未连接时接受 `source=offline` 的空快照，所有槽位显示 `--`、activity 清零，不保留 `0%` 占位或上次读数。`UiState.badge` 与 `UiState.feedBadge` 都为 `offline`，不出现 `sim`/`mixed`。`core` / `cpuRank` 源只接受 `source=live` 的快照；模拟器快照的 `metrics.cpuCoreLoads` 为空。
- 正常模式（`fallbackSimulation=true`）的事件/遥测仲裁保持原行为。`snapshot.source` 决定侧栏「实时/模拟」徽标；`UiState.badge` 有四态：`live` / `mixed` / `sim` / `offline`，`feedBadge` 同样是这四态（严格模式下只可能是 `live` 或 `offline`）。
- **逐核负载（v2.1.0）**：遥测快照新增 `metrics.cpuCoreLoads`（最多 64 个 0–100 的数值，按 Windows 报告的逻辑处理器顺序）；`protocol.ts` 过滤非有限值、截断到 64 并钳制。Rust `telemetry.rs` 取 `sysinfo` 每个逻辑 CPU 的即时 usage；Node 回退由 `telemetry.ps1` 读取 `Win32_PerfFormattedData_PerfOS_Processor` 的编号行。Top 进程行从 28 增至 40，协议上限 40，供 `cpuRank` 1–40 使用。
- 网络链路诊断弹窗读取同一份平滑快照：双通道吞吐示波器与侧栏共用 60 s/4 Hz 历史；KPI 与评分环通过 `subscribeDisplay` 逐帧更新；TCP 状态条与端口排行采用有界快照数组；链路评分由延迟、抖动、丢包与链路状态按本地启发式实时计算（非外部标准）。按需探测结果通过 `control-result` 回到 `UiState`，与遥测数据互不阻塞。弹窗在 WE 中不依赖滚轮：主体溢出时由底部可点击的上/下翻页按钮滚动，最多 4 条探测历史全部直接渲染；新结果抵达后自动把主体滚到结果处。

### 3.4 事件管线（黑名单、节流、滑动窗口、触发器）

```text
Simulator / Companion events / Rule alerts
        │
        ├─(1) 应用黑名单？是的 → 丢弃（不进入 Ring Buffer），blockedCount++
        ├─(2) 事件触发器（关键词/应用/正文/正则/桶）+ 冷却 → 修改 severity / pinnedUntil
        ├─(3) EventStore.add → 每桶环形缓冲（16–512），全局最近队列上限 640
        ├─(4) 匹配槽位（桶 + 关键词/正则；进程槽按 app 名；系统告警按 slotId）
        ├─(5) 脉冲/加权/置顶：DND 非关键抑制；critical 始终穿透；静音槽不抑制 critical
        ├─(6) 重算未读（已读 ID 上限 400，仅 ID 持久化）
        ├─(7) 滑动窗口事件率（windowSec 2–30）→ 槽位 targetActivity
        └─(8) 结构 UI 快照节流（uiThrottleMs 100–2000，默认 250ms）；数值/标签/曲线由平滑显示层在每个绘制帧推进（静态档吸附）
```

每个桶的环形上限与已读集都有硬上限，长时间运行不增长。`EventStore.removeWhere` 在隐私配置变化时即时清除新列入黑名单的历史事件。

指标规则（`when.type === 'metric'`）由 `TriggerEngine.evaluateMetrics` 每帧评估：`forMs` 连续满足 + `cooldownMs` 冷却，触发后在槽位产生脉冲/加权/告警置顶，并向 `system` 桶写入一条 `RULE` 事件（`slotId` 指向目标槽位，因此槽位抽屉也能看到它）。事件规则（`when.type === 'event'`）在入库前同步评估。

### 3.5 网络观测站（v2.2.0）

- **控制通道**：`clt-hud` 的 `control` 新增 `net-audit`、`net-quality`、`nexttrace-status`、`nexttrace-trace`。全部由 `net_probes_available`（非空 token + 可信 Origin + `net-probes`）保护，并复用 `net_probe_gate` 互斥；Busy/非法 requestId/非法目标都返回明确的 `control-result`，不排队重试。
- **Rust 模块**：`net_audit.rs` 负责固定 provider 出口查询、本机代理/路由/DNS 事实、DNS 出站 A 查询与线路质量；`nexttrace.rs` 负责可选用户安装的 NextTrace 检测、版本查询、固定参数 JSON 路径追踪与聚合；`win_net.rs` 新增 WinINET/env 代理读取、全量 Windows 适配器枚举（含 WARP 等未知类型）、路由源地址与脱敏规则。
- **前端模块**：`src/runtime/netAudit.ts` 只做结果清洗与迹象推导（纯函数，单测覆盖）；`NetworkAuditTab.tsx`、`NextTraceTab.tsx` 只通过 `HudEngine.requestNetAudit/requestNetQuality/requestNextTraceStatus/requestNextTrace` 操作，结果保存在 `UiState` 内存字段；不写 localStorage。网络弹窗按 `LINK / EXIT AUDIT / ROUTE` 标签切换，原链路内容不变。
- **能力协商**：Rust v2.2+ 在 hello 中额外通告 `net-audit`；检测到 NextTrace（或测试 `--dry-run-controls`）再通告 `nexttrace`。Node legacy 只保留原 `net-probes` 五项，前端锁定新标签并说明原因。详细端点、隐私边界与限制见 [10 · 网络观测站](10-network-observatory.md)。

### 3.6 SHIPBOARD 舰载终端主题（v2.3.0）

- **共享令牌**：`src/shared/shipboard.ts` 是两套皮肤、三套舰系的唯一事实来源。`resolveShipboardTokens(theme, colors)` 把 HUD/Studio 的旧色板与舰系扩展令牌统一为 ink / identity / instrument / ok / warn / critical；`shipboardCssVars` 输出 HUD 的 `--clt-sb-*` 变量，`studioShipboardStyle` 输出 Studio 的 `--st-*` 与 `--st-sb-*` 变量。经典 ORBITAL 与 `silver/frost/gold/ember/violet/custom` 的原有路径不变。
- **HUD**：`App.tsx` 在 `.clt-root` 上输出 `data-skin` 与 `data-variant`，并在 SHIPBOARD 模式下改用舰系令牌（主色=ink、强调=instrument、告警=critical）；`src/styles/shipboard.css` 完全作用域化在 `.clt-root[data-skin="shipboard"]`，只覆盖背景/外壳/顶栏/底栏/MFD 面板/标题带/指示灯/观测站弹层与状态色，不改 11 套架构的布局规则与 `runtime.css` 原有规则。没有新增 keyframe 动画或字体。
- **Studio**：`src/studio/shipboard.css` 作用域化在 `.st-root[data-skin="shipboard"]`；`App.tsx` 拥有独立的 Studio 界面主题状态（`cltOrbitalStudio.v1.skin`，默认 OXIDE）。HUD 预设侧的 `appearance.skin` 与新增舰系卡片由 `AppearanceTab` 写入配置，并同步预览 iframe；Studio 自身外观与导出的预设互不覆盖。
- **AI 控制台**：`ai/admin.css` 用 `html[data-skin="shipboard"]` + `[data-variant]` 镜像共享令牌；`ai/admin.js` 读取/写入 `clt.ai.skin`（默认 OXIDE），`ai/admin.html` 提供顶栏选择器。它不触碰 API、provider 配置、密钥或聊天状态；镜像值由单元测试校验。
- **配置与能力**：`appearance.skin`（默认 `orbital`）与新增 ThemeId 经 `types.ts`、`defaults.ts`、`config.ts`、`mapProperties.ts`、`weSuggest.ts` 与 `weProperties.ts` 贯通；WE 新增 `skin` 属性并扩展 `theme` 选项，旧配置缺省字段按 `orbital` 回退。`nexttrace`/`net-audit` 能力、探测权限与数据契约均不受主题影响。完整端点、令牌表、WE/本地化细节与测试证据见 [11 · SHIPBOARD 舰载终端主题](11-shipboard-theme.md)。

## 4. 渲染管线与性能设计

### 4.1 单循环与帧预算

- **唯一循环**：`HudEngine.loop` 中一个 `requestAnimationFrame`；没有 `setInterval` 驱动渲染/遥测/重连。
- **FPS 上限**：`effectiveFps = max(5, min(host.fps, tierCap, motionCap))`；`tierCap`：quality=∞、balanced=60、eco=30；`motionCap`：static=15。WE 初始未回报 FPS 时 `host.fps=30`（与官方模板一致）。
- **连续显示层**：`TelemetrySmoother` 保留原始 `snapshot` 与平滑 `displaySnapshot`。连续数值（CPU/GPU/内存/磁盘/网络/温度/频率/进程与端口计数、进程行 CPU/内存、端口连接数、系统运行秒数）在采样之间按 `1 - exp(-dt / 0.42s)` 插值；`dt` 来自 rAF 实际间隔，因此 20/30/60 FPS 下相同时间得到相同曲线，且不预测未来。无传感器（`null`）立即显示 `--`，恢复时从首个真实读数开始，不从 0 伪造。
- **示波器轨迹**：以 4 Hz 采样平滑后的显示值，最多保留 240 点（60 s）；启动阶段用已有样本铺满宽度，样本满 60 s 后成为滚动窗口。`TelemetryScopes` 在每帧用“距离上一个采样点已经过去的时间”连续平移整条轨迹并延长扫描头，带渐变余辉与填充；CPU/网络两个 Canvas 与主环共用同一个 rAF 预算。图轴标签随预热显示实际窗口秒数。
- **逐帧叶节点绑定**：核心/侧栏数值、表计、环形标签、条码活动度、媒体进度/时间与抽屉/悬停读数通过 `subscribeDisplay` 在引擎 tick 内直接写入 DOM/Canvas；不触发 Preact 重渲染，也不绕过 `uiThrottleMs` 去刷新事件列表等结构内容。
- **UI 节流**：结构/列表的 `UiState` 快照按 `uiThrottleMs` 合并高频事件；时钟每秒至少刷新一次；鼠标悬停 tooltip 只通过两个 CSS 变量移动位置，不触发 Preact 重渲染，仅在悬停扇区切换时发一次 UI 快照。
- **静态模式**：`motion_level=static` 时动画时间冻结为 0，平滑层改为吸附到目标，示波器与主环都只在数据/脉冲/告警变化时 `draw()`（`drawDirty || anyPulse`）。神经冲动池在进入静态档时清空、核心反馈归零，静态期间不再消耗脉冲时间戳；恢复动态后只响应新脉冲。
- **暂停**：`setPaused(true)` → `cancelAnimationFrame`、`CompanionClient` 与 `AiClient` 都主动关闭各自的 WebSocket、清空待处理队列；`AudioAnalyzer`/Simulator/触发器全部只由 rAF 驱动，因此自动停止。恢复时将动画时间原点前移暂停间隔，避免圆环位置跳变；AI 客户端只在伴侣 `hello` 通告 `ai-bridge` 后重新启用。
- **AI 状态不新增循环**：`AiClient` 的重连与 `CompanionClient` 一样由唯一 rAF 的 `tick()` 驱动。状态到达只更新短字段并标记 UI/绘制 dirty（阶段变化立即、流式字幕沿用 UI 节流）；`stealth` 由 DOM 隐藏对话，`motion_level=static` 不注入 AI 神经冲动、关闭 AI CSS 动画且只在状态变化时按需重绘 Canvas。

### 4.2 离屏缓存与无 `shadowBlur` 绘制

- `HudRenderer` 构造时创建 **底盘缓存** 与 **矩阵基线缓存** 两张离屏 Canvas（边长约 `2 × (1.125R + 18)`，CSS 像素）。仅在尺寸或配置（颜色/字体/槽位绑定/密度/模块）变化时重建；每帧只 `drawImage` 两次（矩阵缓存带旋转变换）。
- **不使用 `shadowBlur` / `ctx.filter`**。发光来自 3 张 96×96 预渲染径向渐变 sprite（primary/accent/alert），以 `globalCompositeOperation='lighter'` 小尺寸叠加；每个动态颜色仅用 101 级预生成 `rgba` 字符串表（`makeRamp`）取色，避免每帧创建样式字符串/渐变/数组/对象。
- 条形码：按槽位将细/中/粗三类线段批量 `beginPath` → 一次 `stroke()`，每扇区最多 3 次描边；基础暗条与槽位轨道在缓存中。
- 光丝：两层全局软底（各 1 次描边）+ 每条光丝 1 次清晰描边（悬停关联再加一层柔光）；粒子与脉冲仅用 sprite `drawImage`；粒子上限由密度/性能档/静态模式约束（≤ 每槽 3–5 个）。
- **神经光丝层**：`src/renderer/neural.ts` 维护固定容量的冲动池（48 槽，其中按 `quality/balanced/eco` 与 `full/calm` 限制并发为 36/28/14 或更低）与每槽脉冲时间戳。渲染器每帧检测 `SlotRuntime.pulseStartedAt` 的新值并发射冲动，不需要新增事件类型或修改事件协议；事件冲动沿槽位的 `flowTarget` 最多级联 2 跳，强事件（强度 ≥0.78）追加一个延迟回声；自发冲动只占用环境预算、跳过静音/停用扇区、不级联。AI 的聆听/思考/回答/播报阶段通过 `injectAi()` 往同一个池注入**视觉-only、ambient 标记**的冲动（优先级倾向于终止于核心的链路），复用流能量与核心反馈但不增加事件/传播/事件核心命中计数，另有 `spawnedAi` 诊断计数；`static` 不调用它。冲动位置只是归一化 `t`，尾迹每帧用 `cubicPoint` 的共享临时缓冲采样折线，不分配临时数组；节点/树突坐标与 Tip 发光在固定大小 TypedArray 中复用。
- **音乐 → 神经耦合**：`HudRenderer.draw` 在同一个 rAF 内先用 `AudioAnalyzer` 的 64 段频谱、能量与低/中/高能量调用 `NeuralNetwork.updateAudio()`，再推进既有冲动池。`audioReaction[]` 按当前环旋转把频段映射到物理上最近的扇区并做相邻扩散，使用快激活/慢释放的非对称包络；正谱通量超过自适应基线时触发**音乐专用动作电位**（每槽约 0.26 s 不应期，全局冷却按性能档 0.09/0.12/0.17 s），强音头再触发一个延迟邻域回声。音乐冲动标记 `audio=true`，占用独立视觉诊断 `spawnedAudio`，可经目标槽中继一次但不走事件级联，不写事件/AI 计数、不改变 `coreSurge`；抵达核心时只提升 `audioCore`。持续乐句由约 0.44/0.62/0.9 s 的轻柔“电流”维持；静音/反应度为 0 时 `audioReaction`、`audioCore`、`audioBreath` 与 `audioPresence` 平滑消退，自发活动重新主导。`static` 只冻结（不运行音频神经耦合），`calm`/`eco` 降低触发密度并共享固定池上限。所有频段数组、扩散目标、触发时间与每槽反应均为预分配 TypedArray，不新增 WebAudio 节点、定时器、事件协议或每帧对象。
- **音乐视觉语法**：频谱输入绘制为可呼吸的闭合感受膜、轻微摆动的纤毛与 16 个感受体（soma），不再只是等宽频谱柱；局部音频响应驱动条码微颤、活动弧、光丝/粒子、树突与突触的亮度和尺寸。核心使用低/中/高混合的 `audioBreath` 与冲动抵达的 `audioCore` 绘制柔和日冕、18 条慢速纤毛和 6 个缓光点，明确区别于事件的 24 条告警火花与两圈冲击环。
- **连续到核心的轴突与机械核心**：每个启用槽位都有一条主轴突进入核心。`flowTarget=core` 的 12 个槽位使用原 flow 曲线，但终点从原先会悬空的 `0.462R` 改到 `0.438R`，与核心 `0.441R` 外环重叠并叠加突触终扣；`flowTarget` 指向其他槽位的 12 个槽位额外生成一条 `basals[]` 基底轴突，沿反向旋度曲线接到核心同一半径。互连 flow 仍保留给事件级联与轨迹动画，但绘制上成为更细的侧支，软底只强化每条神经元的“核心根轴”。核心静态缓存新增 `drawCoreDetail()`：0.446/0.454/0.463R 多层外圈、96 条发丝刻度、24 条次级刻度、12 条强调色主游标、8 段 0.411R 卡尺弧、32 条内环微刻度、48 颗 0.392R 珠点、8 颗 0.403R 标记菱形、0.349/0.357/0.366R 的低对比虹膜弧与珠点、0.386R 虚线内环与 4 个锁桥；全部避开中央 DOM 文字区。动态层再加 3 段慢速正向与 2 段反向陀螺弧（0.468/0.475R），`static` 时随 `animTime` 冻结。
- 树突：每条已启用光丝至少 1 条侧枝，默认 24 槽位下为 36 条；突触节点默认每槽 2 个（quality 短环 3 个、eco/低密度 1 个，64 槽位上限 2 个）。节点本体为批量路径内的小菱形，只有被冲动接近/高活动/悬停的节点才叠加 sprite 光晕；树突末端只在有能量或预算步长命中时发光。所有光晕仍复用 3 张 sprite 与 `lighter`，无 `shadowBlur`/滤镜。
- 事件核心反馈：冲动抵达 `targetIndex=-1` 时提升 `coreSurge`，按事件色（主色/强调色/告警色）绘制加粗的 `0.433R` 日冕环、24 条径向火花、12 个边缘光点与两圈向外扩散的细环；这些几何都位于核心环附近/外侧，不覆盖 DOM 时钟正文。`coreSurge` 指数衰减，最强的到达决定颜色，弱自发信号不会覆盖强告警反馈；音乐音头不经过这条路径，改用 `audioCore` 的柔和核心光。
- 诊断：`HudEngine.diagnostics().neural` 暴露核心/事件/AI 冲动计数之外，还包含 `spawnedAudio`、`activeAudio`、`audioCoreHits`、`audioActive`、`audioCore`、`audioBreath`、`audioPresence`、`audioPeak`，以及连线几何的 `basalTrunks`、`coreConnections`、`coreContactGapPx`；`diagnostics().ai` 暴露 `{connected, phase, provider, model}`，供自动化断言与性能审计；正常绘制路径不读取诊断对象。
- 标签沿用 Canvas `fillText`（每槽 1–2 次，≤64 槽），水平不旋转，**任何标签的字号都不低于 12 CSS px**。度数刻度只在 ≤12 槽时绘制；≤24 槽为两行（`编码 短标签` / 读数），25–48 槽为单行并按扇区可用弧长逐槽自适应选择「编码 短标签 读数 / 编码 短标签 / 仅编码」，49–64 槽只显示两位编号，悬停时补全读数。完整信息始终由 tooltip 与抽屉 DOM 提供。
- **12px 字号下限**：`runtime.css` / `studio.css` 中每个 `font-size` 都写成 `max(12px, …)`，并由 `tests/unit/typography.test.ts` 静态守卫；`HudStage` 的 `--core-*` 变量、`HudRenderer.labelSizes` 及 Studio SVG 扇区图（按实际显示尺寸折算）都独立满足该下限。Studio 的「适应窗口」预览是等比缩略图，另提供「1:1 原尺寸」模式去除缩放检查真实字号。
- 全部尺寸使用 CSS 像素：Canvas 宽高来自 `ResizeObserver` 的 CSS 尺寸，**不乘 `devicePixelRatio`**（符合 WE `Texture resolution = High Performance` 时 `devicePixelRatio=2` 的官方语义）；DOM 字体用 rem 随视口高度缩放，再乘以用户字体缩放（字号仍经 12px 钳制）。`font_scale > 1.0` 的窄屏与 ≥1.19 的大字号档会自动收起次要面板（宿主/媒体链路/前台窗口），避免固定高度侧栏裁切；竖屏/窄布局中网络面板保留吞吐示波器与诊断入口、把丢包/端口等细节收进弹窗，1200×1600 等较短 3:4 竖屏进一步收起媒体面板。

### 4.3 界面架构主题

- **数据与操作解耦**：`appearance.theme` 仍是配色板，新增的 `appearance.architecture` 是结构主题；WE 侧栏属性为 `layout_theme`，Studio 的外观页用 11 张带线框结构图的卡片选择。默认 `orbital` 保持原有三栏、圆环视觉与经典绘制路径不变；经典主题不执行纤维分支。
- **结构重排不复制 DOM**：`App.tsx` 只在 `.clt-root` 输出 `data-arch`。`src/styles/runtime.css` 末尾的架构层用 CSS Grid `grid-template-areas` 重排同一份主舞台与 6 个 `.clt-panel`：部分架构把两侧 rail 设为 `display:contents`，让面板直接成为 `.clt-main` 的网格项；`command` 保留左侧整栏并把右栏改为底部横向坞；`spine` 把 `.clt-shell` 改为「左侧竖向顶栏 + 右侧主区域/页脚」两列网格。每个面板的数据绑定、事件抽屉、进程/网络详情弹窗、模块开关与 12px 字号下限完全复用。
- **支持与回退**：11 套布局只在 `min-width:1700px`、`min-height:900px` 且横屏比例 `≥5/4` 时启用，覆盖 1920×1080、1920×1200、2560×1440、3440×1440 等桌面场景；更窄、矮或竖屏（如 1080×1920）以及关闭整侧栏的配置会自动回退到原有响应式堆叠布局。浅面板主题在紧凑高度下按架构隐藏次要行（例如 `zenith`/`twinrack` 的部分信号行、宿主尾部字段、端口行，以及 `fiber` 的第五条信号行/窄高度端口行），保留面板标题、关键数值与交互入口。切回 `orbital` 即可回退新主题；不需要配置迁移。
- **视觉骨架**：旧 10 套架构可加自己的 CSS 背景/舞台纹样（`cinema` 宽幕边线、`cockpit` 雷达网格与浮动玻璃控制席、`zenith` 中央地平光、`twinrack` 中央十字标尺、`monolith` 通高门框等），Canvas 渲染与神经冲动层保持不变。新增 `11 fiber` 是唯一 opt-in 的视觉型架构：它仍在同一个 `HudRenderer` 与同一 rAF 中运行，但只在 `fiberMode` 时使用离屏纤维/珠链缓存，叠加珠链高光、悬停纤维透镜与基于真实 `slot.pulse` 的径向爆发；抽屉中由 `FiberTrace.tsx` 读取真实配置/事件条件显示因果条。所有新增分支由 `architecture === 'fiber'` 或 `[data-arch="fiber"]` 门控，既不复制渲染器，也不改变旧主题的布局/绘制路径。

### 4.4 资源与内存

- 运行时 JS ≈660 KiB（v2.4.0 未 gzip，676,269 bytes，内含 12 套语言包、音乐-神经耦合、基底轴突、核心细节、网络诊断翻页、`fiber` 主题分支、64 路逐核/进程排名源、网络观测站界面/文案与 SHIPBOARD 主题令牌/预设数据），CSS ≈130 KiB（132,999 bytes，含 SHIPBOARD 样式表），本地字体 9 个 woff2 合计 133,428 bytes（≈130 KiB），噪点纹理 10,757 bytes；`wallpaper/` 连同 `project.json` 合计 1,094,803 bytes（约 1.04 MiB，14 个文件）。AI 光环/字幕使用同一 Canvas/DOM 资源，无新增图片或第三方库。
- 已读集合上限 400、静音槽上限 96、事件每桶 16–512、全局最近 640、历史示波器 240 点（4 Hz × 60 s，三序列共 720 个 number）、媒体状态单对象、WS 单连接；暂停时不保留 socket。
- 无 Web Worker/IndexedDB/Service Worker；仅使用 `localStorage` 保存已读/静音/隐蔽/DND 偏好（键前缀 `cltOrbitalHud.v1.runtime`，每显示器独立）。

## 5. 隐私、安全与数据边界

| 关注点 | 实施方式 |
|---|---|
| 默认本地 | 壁纸零外部 HTTP(S) 请求；无 CDN/远程字体/遥测上报；`wallpaper/` 无任何可执行伴侣文件 |
| 宿主网络边界 | 伴侣只监听 `127.0.0.1`；支持可选 token（`?token=`）；WS 消息解析有 600 KB 上限，`protocol.ts` 对快照/事件逐字段钳制、截断、过滤保留桶 |
| 通知脱敏 | `resolveEventDisplay` 在渲染前应用完整/智能/隐藏三档；智能档对邮箱/手机/卡号/长 token/密码赋值等模式脱敏并截断，关键词强制打码；DOM/Canvas 不接触原文（Canvas 仅显示槽位标签与读数） |
| 剪贴板/账号/主机 | 剪贴板摘要始终按类型+截断+模式脱敏；主机名/账号/IP 默认掩码；`maskAccount`/`blurSensitive` 可分别关闭/开启 |
| 黑名单 | 应用名归一化（小写、去 `.exe`、去空白/下划线/连字符；支持 `prefix*`）在**入库前**丢弃；改黑名单时清除现有缓存事件 |
| 复制 | 复制入口只使用 `maskedCopyText(...)` 的脱敏结果；指标读数可复制且不含敏感内容 |
| 进程详情 | 可执行路径来自本机伴侣；`maskAccount` 开启时 `\Users\<账号>` 段被替换为 `\Users\•••`，配置的关键词同样打码。复制 PID/信息/路径与界面显示使用同一脱敏结果。模拟预览不伪造路径/启动时间。 |
| 进程结束 | 默认关闭；必须同时使用 `--allow-process-control` 与非空 token 才在已连接且来源允许的客户端上通告 `process-controls`。token 是强制认证（`file://` 与远端沙盒 iframe 都可能发送 `Origin: null`，不能只靠 Origin）；浏览器 Origin 还须是 `file://`/`null` 或回环开发地址。结束请求要求二次确认，携带 PID+名称+请求 ID；服务端和 helper 双重校验保护名单、当前进程名与自身 PID，结果用 `control-result` 回传。`--dry-run-controls` 仅用于测试。 |
| 网络信息与探测 | 网络快照新增适配器描述、IPv4/前缀、默认网关、DNS、链路速率/状态、累计与包级计数、丢包和 TCP 状态计数；壁纸端 `mask_account` 会遮蔽本地 IPv4/网关/DNS，公网探测目标与解析结果保持公开。按需探测能力 `net-probes` 需要非空 token，仅对通过 Origin 检查的已连接客户端通告；客户端只能选择五种固定 probe 枚举，目标由伴侣配置/网关决定，不能注入任意地址或命令。单次仅一个探测，带超时与限长输出；HTTP/TLS 使用系统开源 `curl`，ICMP/DNS/TCP 由本地 helper 执行；不抓包、不改变网络配置、不后台自动重复探测。 |
| 临时状态 | 隐蔽模式/已读/静音/DND 只写 localStorage；`copyBuffer` 仅内存；没有账号或云端标识 |
| 依赖面 | 前端仅 Preact（运行时）；Studio 额外使用 `yaml`；伴侣核心使用 `ws`，桌面语音使用随项目 vendor 的 MIT `msedge-tts` 及其传递依赖；启动器在依赖缺失/过期时自动 `npm install`；不使用 `eval`/远程脚本；构建产物不含 sourcemap |
| AI（可选） | AI Bridge 固定回环 `127.0.0.1`，API/WS 均需伴侣共享 token；厂商 Key 存在用户 profile 的 `ai-config.json`（或环境变量），不进入壁纸/预设/Studio/WE；`clt-ai` 只传阶段、厂商/模型与题面/回答短字幕（上限 1,600/6,000 字符），以及 `assistantAvailable`/`assistantActive`，不传 Key。只有用户主动在控制台发送或触发桌面语音时才把文本发往所选厂商；模型列表/聊天请求由 Bridge 发给厂商，不自动附带遥测、通知、剪贴板、屏幕或文件内容。桌面语音只在热键/托盘/HUD 按钮触发后由一次性子进程打开麦克风：本机识别用 `System.Speech`（默认，不上传音频）；可选云端识别通过 `winmm` 录成临时 WAV，仅在该模式开启时上传给所选 OpenAI 兼容厂商，识别后删除临时文件；无唤醒词/常驻监听/持久录音。朗读默认由 `ai/vendor/msedge-tts`（MIT）调用 Microsoft Edge 在线神经语音合成，只发送 ≤1,200 字的回答正文（不发送提示、上下文、用户识别文本、浏览器历史、Key/token），失败回退本机 Windows SAPI 并冷却 2 分钟，可切回本机离线音色；临时 MP3 播放后删除。单回合在触发时冻结音色、回答语气与已解析转写厂商，`试听当前音色` 只使用固定短句、不写会话；试听/冷却回退状态通过 `/api/assistant` 的有限字段显示。录音路径由 Bridge 生成并校验，启动时清理过期的本程序临时残留。`只读桌面状态` 默认关闭，开启时仅在该桌面回合附带白名单读数（不含主机名/IP/账户/路径/进程名/硬件型号/通知/剪贴板/屏幕/文件），浏览器控制台对话不受影响。浏览器语音识别可能使用浏览器厂商在线服务。详见 [08](08-ai-bridge.md)。 |

## 6. 扩展点

- **新指标/事件桶**：在 `shared/metrics.ts` 添加定义，`SlotBinding`/`SlotRuntime` 自动适配；若伴侣提供新字段，同时在 `protocol.ts` 增加清洗与钳制。
- **新数据源类型**：v2.1.0 在 `SlotSourceType` 增加 `core`（`coreIndex` 1–64）与 `cpuRank`（`processRank` 1–40）；`slotRuntime.ts`、`HudEngine.ts`、`config.ts`、`scripts/generate-schema.ts`、Studio 信号源库与 WE/Studio 预置均已接线，`src/shared/liveSources.ts` 提供唯一数据源身份。新增类似源时应同步这些位置与 `tests/unit/realtime.test.ts`。
- **新网络诊断工具**：Rust 端在 `net_audit.rs` / `nexttrace.rs` 实现功能，在 `server.rs` 加控制 action 并以 `net_probes_available` 校验；前端在 `companionClient.ts`/`HudEngine.ts`/`UiState` 接线，并通过 `src/runtime/netAudit.ts` 做清洗与迹象推导。新工具必须保持「点击后才外发、结果不落盘、能力可降级」的边界，并同时更新 `docs/10-network-observatory.md` 与测试。
- **新触发器类型**：扩展 `shared/types.ts` 的 `when/then` 并在 `TriggerEngine` 实现；同步更新 `schema/hud-config.schema.json` 生成脚本 `scripts/generate-schema.ts` 和单元测试。
- **新 WE 属性**：只改 `src/shared/weProperties.ts` 一处 → 自动生成 `project.json` 的 `properties` 与 `localization`，并在 `src/platform/mapProperties.ts`、`src/shared/weSuggest.ts` 与映射测试中接线；发布后**不要重命名或删除既有 key**。
- **新伴侣能力**：在 `hello.data.capabilities/eventBuckets` 声明；运行时会把对应事件桶从 Simulator 中让渡给伴侣，并在连接中途收到新的 `hello` 时更新覆盖范围（通知桥和事件日志桥用这一点处理权限稍后授予/失效）。当前可选覆盖 `notification`（Toast）与 `security`（真实阈值告警 + 新到 System/Application 错误日志）；IM、邮件、日历、剪贴板等其余事件桶仍由 Simulator 提供。
- **新导出色/语言**：属性文案集中在 `weProperties.ts`；运行时 UI 的英文/简体中文在 `shared/i18n.ts` 及其 `STR` 表，其余 10 套语言包在 `src/locales/<lang>.json`。改动任何源字符串后运行 `npm run locales:source` 重新生成 `src/locales/source.en.json`，再更新各语言 JSON 并跑单测。WE 侧语言块由 `src/shared/locales.ts` 的 `WE_LOCALE_VARIANTS` 生成，新增 WE 语言时在那里补映射即可。
- **新 AI 厂商/协议**：在 `ai/providers.mjs` 增加 provider 定义（Base URL、模型列表/对话适配器、环境变量名），必要时在 `bridge.mjs` 的刷新/流式路径补协议；用 `ai/tests` 的 mock 厂商测试覆盖，并在 `docs/08-ai-bridge.md` 同步表格。厂商密钥永不进入壁纸或配置 Schema。

## 7. 多语言与支持链接

### 7.1 语言范围与映射

- 正式支持 12 种语言：`en`（English）、`zh`（简体中文）、`ru`（Русский）、`es`（Español）、`pt`（Português）、`de`（Deutsch）、`ja`（日本語）、`fr`（Français）、`pl`（Polski）、`ko`（한국어）、`tr`（Türkçe）、`zh-tw`（繁體中文）。这是 Wallpaper Engine 官方翻译指南给出的 Steam 前 12 大语言列表。
- `src/shared/types.ts` 中的 `Language` 是唯一语言联合类型；`src/shared/locales.ts` 提供 `SUPPORTED_LANGUAGES`、`LANGUAGE_META`（BCP-47、WE 默认代码、母语名）、`WE_LOCALE_VARIANTS`（14 个 WE 语言区域块，西语/葡语在 `es-419`、`pt-pt` 复用同一译文）和 `languageFromWe()`。
- WE 语言切换通过 `applyGeneralProperties({language})` 驱动 `WallpaperHost.language`，引擎在 `general` 事件中刷新所有 DOM、Canvas 标签、指标、事件与模拟器；`navigator.language` 只作为无 WE 的浏览器预览初值。未知 WE 代码按官方建议回退 English。日期/星期使用 `Intl.DateTimeFormat` 与语言的 BCP-47 代码。

### 7.2 数据与回退

- `src/locales/source.en.json` 是翻译源目录，包含 `ui`（330 键）、`metrics`（17 项 label/hint）、`buckets`（12）、`slots`（24 组 label/short）、`architectures`（11）、`we`（113 个 `user_*` token）、`sim`（25 个模拟模板 × app/title/body）。用 `npm run locales:source` 从当前源字符串重建，单测断言两者完全一致，防止后续改动漏翻译。
- zh / en 的 UI 源字符串仍保留在 `i18n.ts` 与 `weProperties.ts` 中，其余 10 套 JSON 作为覆盖层；缺失键回退英文。指标、事件桶和槽位标签在模块初始化时扩成 `Record<Language, string>`。模拟事件按模板 key 取本地化文本，构建通知中的 `{version}` 占位符在运行时替换为 `APP_VERSION`。
- 用户自定义的槽位名、规则名、真实系统通知/媒体原文不自动改写；预置槽位名、内置规则名、告警与解析警告会本地化。品牌名、CPU/GPU/FPS 等缩写及科幻装饰标记保留原文。Preset Studio 与 AI 控制台自身 UI 仍以中文为主，本次多语言范围聚焦壁纸运行时和 WE 侧栏。
- 字体栈由 `src/shared/fonts.ts` 按当前语言为 DOM 与 Canvas 选择系统回退：拉丁/西里尔使用 Segoe UI / Noto Sans，简体中文使用 Microsoft YaHei UI / PingFang SC，繁体中文使用 Microsoft JhengHei UI / PingFang TC，日文使用 Yu Gothic UI / Hiragino Sans，韩文使用 Malgun Gothic / Apple SD Gothic Neo；`src/styles/runtime.css` 保留同类基础栈。全部来自本机，不引入任何在线字体。运行仍遵守 ≥12px 下限与单 rAF；长文本以单行省略、收缩或在短窗口隐藏次要面板处理，避免遮挡关键读数。

### 7.3 支持作者链接

- 官方 Web Wallpaper Environment 明确禁止壁纸页面打开浏览器或其它窗口，`<a>`、`window.open()` 与跨页导航在 WE 中无效，因此 HUD 内**不放**可点击外链。
- WE 侧栏顶层新增 `support_note`（`type: "text"`、`alerttype: "info"`），是唯一在 WE 内可点击外链的位置：属性描述支持简单 Markdown，点击链接由 WE 先弹确认再打开默认浏览器。文案位于 `weProperties.ts` 并翻译进 14 个 `general.localization` 块，链接由 `shared/support.ts` 的 `SUPPORT_LINKS` 标出。
- 非 WE 浏览器环境在 README「支持作者」、Preset Studio「数据与发布 → 支持作者」与 AI 控制台（解锁门与侧栏底部）给出可点击 `<a target="_blank" rel="noopener noreferrer">`。这些链接静态存在于 HTML/JS 中，不预取、不发起网络请求；只有用户点击才打开外部站点。
