# 03 · Wallpaper Engine 接入与工程结构

> **v2.0.0 默认入口更新：** `03-启动完整功能伴侣.cmd` / `.vbs` 现在只启动安装到 `%LOCALAPPDATA%\CLT-ORBITAL\bin` 的 Rust 托盘启动器，再由它拉起原生 Rust 后台；不再启动 PowerShell/WinForms 或 Node。壁纸前端、项目合并流程与 WE 属性不变。下文中的 `start-elevated.ps1`、Node 命令与 PowerShell helper 描述是 legacy 回退/历史实现；v2.0.0 的安装、功能等价与人工验收以 [09 · Rust 原生后台迁移](09-rust-backend-migration.md) 为准，验证结果见 [07](07-verification.md)。

> **v2.1.0 更新：** 槽位预设新增 `realtime64`（全实时 64 路 · 无模拟），WE 下拉选项与本地化 token 各增加 1 个（共 107 个 `user_*` token）。属性数量、输入属性数量与布局选项数不变；本机 WE 项目需重新合并 `project.json` 才能在侧栏显示新选项。

> **v2.2.0 更新：** 网络诊断弹窗新增 `EXIT AUDIT` / `ROUTE` 标签（出口审计、线路质量、可选 NextTrace）。不新增 WE 属性、下拉选项或本地化 token（仍 79 properties/14 localization/107 token/11 layout options），无需重新合并 WE `project.json`；仅同步 `wallpaper/index.html` 与 `assets/`。新标签仅在 Rust v2.2+ 后台能力下开放。

> **v2.3.0 更新：** 新增 SHIPBOARD 皮肤（`skin`）与 OXIDE / HARBOUR / DRIFT 三套舰系。生成源现为 **79 个属性条目 / 59 个可调输入 / 10 个 combo**（19 slider、3 color、18 bool、9 textinput、7 group、7 groupend、6 text）；WE 主题选项顺序为 `silver, frost, gold, ember, violet, oxide, harbour, drift, custom`；`skin` 选项 `orbital / shipboard`。合并进 WE 编辑器生成的项目后，连同 WE 自管的 `schemecolor` 共 80 个属性；本地化仍为 14 个语言区域块，token 增至 **113**。必须重新合并 `project.json` 才能在 WE 侧栏看到 `skin` 与新主题选项；只同步 `wallpaper/index.html` + `assets/` 不足以显示新属性。详见 [11](11-shipboard-theme.md)。

> **v2.4.0 更新：** 本版只改**原生伴侣的图标、启动体验与控制中心**，不新增/删除 WE 属性、下拉选项或本地化 token，也不需要重新合并 `project.json`。03 启动的 Rust 伴侣现在自动显示 **Companion Center**（品牌图标、服务状态/双进程解释、打开 AI 控制台/复制令牌/日志/重启/退出），关闭窗口只隐藏；单击/双击托盘图标或右键 `Open Companion Center` 可再次打开。同步构建后的 `wallpaper/index.html` 与 `assets/` 以保持版本一致即可。原生界面、UAC/未签名边界见 [12](12-companion-ui.md)。

> **v2.5.0 更新：** 默认 Rust 伴侣改为**单进程、单托盘图标**：03 启动后只有一个 `clt-backend.exe`，任务管理器不再出现宿主/服务两个同名进程；`重启服务` 在同一 PID 内重建服务线程，不再更换 PID。AI 语音不再单独占用第二枚托盘图标，按 `Ctrl+Alt+Space` 或点击 HUD 的 AI 按钮触发。WE 发布素材、属性、下拉选项和 token 均不变，无需重新合并 `project.json`；同步构建后的 `wallpaper/index.html` 与 `assets/` 即可。界面、单进程测试与限制见 [12](12-companion-ui.md)。

> **v2.6.0 更新：** 正式入口改为**独立 Windows GUI 可执行文件**：直接双击桌面 **`CLT ORBITAL`** 快捷方式或 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`（无参数）即可自动请求 UAC、打开 Companion Center/托盘并启动同进程本地服务，**不再需要点击 `03`/VBS**。`npm run rust:install` 会写入项目根 `project-root.txt` 并通过 `WScript.Shell` 创建桌面快捷方式；exe 因而可在项目外任意位置双击。`03-启动完整功能伴侣.cmd` / `.vbs` 仅保留兼容，调用同一个已安装 exe 的 `--tray`。release 使用 Windows GUI 子系统，单进程/单托盘、同 PID 重启与所有 WE 数据/属性不变，无需重新合并 `project.json`；同步构建后的 `wallpaper/index.html` 与 `assets/` 即可。入口细节、终端行为与限制见 [12](12-companion-ui.md)。

> **v3.0.0 更新：** 伴侣端新增原生动作/自动化（动作中心、`/api/actions*`、原生确认/审计、`actions.json` 规则与 AI/语音本地命令）、可选 **Mini HUD**、7 按钮 Companion Center、开始菜单 `CLT ORBITAL` / `Uninstall CLT ORBITAL` 快捷方式、卸载脚本、登录自启动选项与 `--check-update`。这些都不改变 WE 发布素材、属性、下拉选项、token 或 `project.json`；无需重新合并，只需同步构建后的 `wallpaper/index.html` 与 `assets/`。原生动作/自动化见 [13](13-native-actions.md)，Mini HUD 与桌面应用化见 [14](14-native-hud-and-desktop.md)。

参考规范（官方文档，2026-12 版）：

- AI 参考总览：<https://docs.wallpaperengine.io/web/ai-reference.md>
- Web 壁纸环境（输入/文件/存储/像素缩放/暂停）：<https://docs.wallpaperengine.io/en/web/first/environment.html>
- 用户属性：<https://docs.wallpaperengine.io/en/web/customization/properties.html>
- 监听 API 参考：<https://docs.wallpaperengine.io/en/web/api/propertylistener.html>
- FPS 限制：<https://docs.wallpaperengine.io/en/web/performance/fps.html>

> 本项目按上述规范实现，并在 Chromium 中通过 **`file://` 离线加载 + 模拟原生 WE API（不安装 shim）** 验证了监听路径、暂停零 rAF、FPS 限制与多分辨率布局。当前环境未安装 Wallpaper Engine 本体，发布前请按 §9 在真实 Wallpaper Engine 编辑器中完成导入、保存、应用桌面与 DevTools 检查。

## 1. 目录结构

### 1.1 交付到 Wallpaper Engine 的项目目录（`wallpaper/`）

```text
wallpaper/                          ← 唯一需要导入/发布的文件夹（纯静态，含 12 套语言包约 1.04 MB）
├─ index.html                       ← 入口：经典 <script src="./assets/app.js">（非 ES module，规避 CEF file:// 潜在限制）
├─ project.json                     ← 完整项目定义：type=web、file=index.html、title/description/tags/rating、
│                                      general.supportsaudioprocessing=true、general.properties、general.localization
└─ assets/
├─ app.js                        ← 运行时业务 + 渲染 + 平滑显示层 + Preact DOM（676,269 B，约 660 KiB，已压缩，无 sourcemap）
   ├─ app.css                       ← 全部样式（132,999 B，约 130 KiB）
   ├─ noise.png                     ← 96×96 静态颗粒纹理
   └─ fonts/
      ├─ Rajdhani-Regular/SemiBold/Bold.woff2
      ├─ Orbitron-Medium/Bold.woff2
      ├─ JetBrainsMono-Regular/Medium/SemiBold.woff2
      └─ ShareTechMono-Regular.woff2
```

`wallpaper/` **不包含** Studio、`node_modules`、README、companion 可执行脚本、测试或任何外部链接。

### 1.2 仓库完整结构（开发 / 编辑 / 测试）

```text
.
├─ wallpaper/                       ← 运行时构建产物（WE 导入对象）
├─ studio/                          ← Preset Studio 静态作者工具（不进入壁纸）
├─ companion/
│  ├─ server.mjs                    ← 本地回环 WebSocket 伴侣（Node）
│  ├─ telemetry.ps1                 ← 常驻 PowerShell 遥测采样
│  ├─ localEvents.mjs               ← v1.9.0：真实遥测阈值/锁存/冷却告警
│  ├─ eventlog.ps1                  ← v1.9.0：新到 System/Application Critical/Error（不读 Security）
│  └─ start-elevated.ps1            ← v1.9.0：默认以 -Tray 启动隐藏 WinForms 托盘宿主
├─ 03-启动完整功能伴侣.cmd             ← 兼容入口（正式入口是桌面 CLT ORBITAL / 已安装 GUI exe）
├─ 03-启动完整功能伴侣-托盘.vbs        ← 兼容的无窗口入口
│  （正式入口由 npm run rust:install 安装到 %LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe，
│    并创建桌面 CLT ORBITAL.lnk；项目根 hint 写在 exe 同目录与 %LOCALAPPDATA%\CLT-ORBITAL\）
├─ src/
│  ├─ runtime/main.tsx, App.tsx, HudEngine.ts …
│  ├─ runtime/components/           ← TopBar · HudStage · LeftRail · RightRail · SectorDrawer · FiberTrace · Tooltip · Toast · Footer
│  ├─ renderer/HudRenderer.ts       ← 离屏缓存 + 动态绘制 + hitTest
│  ├─ platform/weHost.ts, weShim.ts, mapProperties.ts, we-globals.d.ts
│  ├─ shared/                       ← types / defaults / config / configIo / privacy / metrics / i18n / color / weProperties / weSuggest
│  ├─ studio/                       ← Preset Studio UI、五个 Tab、预览 iframe
│  ├─ ui/Icon.tsx                   ← 自绘线条图标
│  ├─ assets/fonts, assets/noise.png
│  └─ styles/fonts.css, runtime.css, studio.css
├─ project.json                     ← 根副本（与 wallpaper/project.json 相同；单一事实来源为 src/shared/weProperties.ts）
├─ schema/hud-config.schema.json    ← 预设配置 JSON Schema（自动生成）
├─ static/wallpaper.html, studio.html
├─ vite.wallpaper.config.ts, vite.studio.config.ts
├─ scripts/                         ← build / serve / generate-project / generate-schema / merge-we-project / run-unit
├─ tests/unit, tests/e2e            ← 单测、Playwright E2E 与截图产物
├─ docs/                            ← 文档集 + screenshots/
├─ store-preview.png                ← 创意工坊上传用方形预览图（1024×1024，≤1 MB）
└─ package.json, tsconfig.json
```

## 2. `project.json` 说明

完整文件见 [`project.json`](../project.json)（与 `wallpaper/project.json` 一致）。它包含：

- 顶栏字段（仅官方允许作者设置的键）：`title`、`description`、`type:"web"`、`file:"index.html"`、`tags:["Sci-Fi"]`、`contentrating:"Everyone"`、`ratingsex:"none"`、`ratingviolence:"none"`。
  - **分类**：`Sci-Fi`（唯一 genre）。**年龄分级**：`Everyone`，无性/暴力内容。
  - 未写入 `preview`、`version`、`workshopid`、`workshopurl` —— 这些由 Wallpaper Engine 在发布/更新时自行写入。
- `general.supportsaudioprocessing: true`（运行时确实在顶层注册了音频监听；保存项目时编辑器会再次确认该标记）。
- `general.properties`：79 项，其中 **59 个可调输入属性**、7 个 `group` / 7 个 `groupend`、6 条 `text` 说明（含顶部自愿支持说明）；19 个 slider、10 个 combo、3 个 color、18 个 bool、9 个 textinput。顺序从 100 连续编排。
- `general.localization`：14 个 WE 语言区域块（`en-us`、`zh-chs`、`ru-ru`、`es-es`、`es-419`、`pt-br`、`pt-pt`、`de-de`、`ja-jp`、`fr-fr`、`pl-pl`、`ko-kr`、`tr-tr`、`zh-cht`），覆盖 113 个 `user_*` 标签/选项 token；所有可见标题/说明/下拉选项都使用 `user_*` token，未使用未文档化的 `ui_*`。

### 2.1 属性分组（右侧栏）

| 位置 | 键 | 作用 |
|---|---|---|
| 顶层（未折叠） | `support_note`（只读说明）, `theme`, `layout_theme`, `slot_count`, `rotation_speed`, `filament_density`, `motion_level` | 支持作者的两个 Markdown 外链（WE 点击时先确认）；最常用选项；`layout_theme` 是 11 套界面架构，`theme` 是 6 种配色（含自定义）。 |
| 外观与材质 | `primary_color`, `accent_color`, `alert_color`（仅 `theme=="custom"` 显示）；`font_display`, `font_mono`, `font_scale`；`ring_scale`, `ring_offset_x`, `ring_offset_y`, `rotation_direction`, `matrix_density`, `show_slot_labels`；`material_scanlines`, `material_grain`, `material_vignette`, `material_frost` | 颜色/字体/环几何/材质（含面板磨砂半透明）。 |
| 显示模块开关 | `show_left_rail`, `show_processes`, `show_right_rail`, `show_network`, `show_events`, `show_media`, `show_clock`, `show_footer` | 面板与模块显隐；子项带显示条件。 |
| 槽位映射 | `slot_preset`（遥测/信号/极简/全实时 64）+ 说明 + `slots_json` | 槽位包与自定义槽位 JSON。`realtime64` 固定 64 槽并强制关闭模拟兜底（忽略 `slot_count`/`simulation_fallback`），离线显示 `--`；自定义槽位 JSON 仍覆盖绑定内容但保持严格约束。 |
| 性能与动效 | `performance_tier`, `audio_reactivity`, `event_window`, `ui_throttle_ms`, `ring_buffer_size` + 说明 | 档位、音频、滑窗/节流/Ring Buffer。 |
| 隐私与脱敏 | `mask_notifications`, `mask_clipboard`, `mask_account`, `blur_sensitive`, `blacklist_apps`, `redact_keywords` + 说明 | 脱敏政策。 |
| 触发器与免打扰 | `rule_cpu_enabled/threshold`, `rule_gpu_enabled/threshold`, `rule_latency_enabled/threshold`, `rule_keywords`, `rules_json`, `quiet_hours_enabled/start/end` + 说明 | 阈值规则、自定义规则、免打扰时段。 |
| 本地伴侣（可选） | `companion_enabled`, `companion_port`, `companion_token`, `simulation_fallback` + 说明 | 本地 WebSocket 连接。 |

格式细节与规范对齐：

- `color` 值采用 `"r g b"`（0–1 浮点）；解析用最近邻 8 位舍入，再转 `#RRGGBB`。
- `combo` 的 `value` 与全部 `options[].value` 都是字符串；默认值必在选项中。
- `slider` 的整数项 `fraction:false` 且无 `precision/step`；小数项 `fraction:true`，`precision`（小数位数+1）与 `step` 使用官方匹配的 0.01/0.1 档（如 `precision:3, step:0.01`）。
- 没有使用任何 WE 保留键（`volume`、`rate`、`alignment*`、`cameraparallax`、`schemecolor`、`audioprocessing`、`wec_*`、`wcc_*`）。
- `project.json` 的 `properties`/`localization` 由 `src/shared/weProperties.ts` 唯一生成；修改后运行 `npm run build` 重新生成，`npm run test:unit` 会逐项校验结构、token、条件引用、默认值范围与本地化覆盖。

### 2.1.1 多语言与支持链接

- 12 种语言与 WE 代码的映射、西语/葡语区域变体复用的完整清单见 [README 语言支持](../README.md#语言支持) 和 [docs/01 §7](01-architecture.md#7-多语言与支持链接)。
- WE 设置 `General → Language` 切换后，侧栏根据 `general.localization` 切到对应译文；壁纸运行时通过 `applyGeneralProperties` 的 `language` 同步刷新 UI、Canvas 标签、指标与模拟事件。未在 12 种语言内的代码回退 English。
- 支持链接的正式可点击落点是顶层 `support_note`。它由 `weProperties.ts` 生成、`src/shared/support.ts` 提供 URL；WE 打开浏览器前会弹确认。**不要在壁纸页面内添加 `<a>` 或 `window.open()`**，官方 Web 环境会忽略这类导航。
- 修改 `general.properties` 后，已有 WE 项目必须重新运行合并脚本或 `04`，否则新属性/新语言块不会自动出现在旧 `project.json` 中；只替换 `assets/` 不包含属性列表。

### 2.2 如何导入 Wallpaper Engine

按官方建议，首选 **Clean-folder + 编辑器创建**，再用仓库自带合并脚本补全属性；也可以直接复制完整项目文件夹。

**方式 A（推荐：编辑器创建项目 → 合并属性）**

1. 确认 `wallpaper/` 只包含 `index.html`、`project.json` 与 `assets/`，并放在一个独立空文件夹中（导入时编辑器会复制旁边所有文件）。
2. 打开 Wallpaper Engine 编辑器 → 点击 **Create Wallpaper** → 选择 `wallpaper/index.html`（或把 HTML 文件拖入）。在 **New Web Wallpaper** 对话框里核对导入文件列表仅包含上述文件，再点 OK。
3. 在编辑器中 **File → Quit** 完全关闭编辑器（编辑器持有 `project.json` 副本，运行中手改会被覆盖）。
4. 运行合并脚本，把 59 个输入属性、支持说明、全部 12 语言 WE 标签与 `supportsaudioprocessing=true` 写入编辑器生成的 `project.json`；脚本自动备份，并保留编辑器写入的 `schemecolor`、翻转、版本、`workshopid` 等键：

   ```powershell
   node scripts/merge-we-project.mjs "C:\Program Files (x86)\Steam\steamapps\common\wallpaper_engine\projects\myprojects\<项目名>\project.json"
   ```

5. 重新打开 Wallpaper Engine 编辑器，预览项目，确认右侧栏出现完整属性列表。合并脚本会保留编辑器生成的非空 `title/tags/rating*`（本项目目标值为 `tags:["Sci-Fi"]`、`Everyone/none/none`）；若导入后的值不是这些，请在编辑器 **Change Project Settings / 发布表单** 中改为唯一分类 `Sci-Fi` 与 `Everyone`（或在编辑器关闭状态下直接修正 `project.json` 的对应字段）。
6. 执行 **File → Save**（让编辑器确认 `supportsaudioprocessing`），再 **File → Apply Wallpaper** 应用到桌面，按 §9 验收。

> 快捷方式：上述第 4 步也可以直接双击项目根目录的 `04-导入后合并WE属性.cmd`，它会自动寻找 `projects\myprojects\` 下最近修改的 Web 项目并执行同一个合并脚本（同样要求先完全关闭编辑器）。

> **从 v1.9.0 或更早升级到 v1.10.0**：只覆盖 `index.html` 与 `assets/` **不会**让 WE 侧栏出现第 11 个 `layout_theme` 选项——`fiber` 的选项文字与新增 `user_layout_theme_opt_10`/翻译 token 位于 `project.json`。请在退出编辑器后重新运行合并脚本（或 `04`），它会先备份并只更新 `general.properties/localization/supportsaudioprocessing`，保留 `schemecolor`、Workshop 信息与其它编辑器字段。更新后再打开编辑器确认能看到 `11 · 纤维光场`；默认仍是 `01 轨道中枢`，选回旧项即可回退。

**方式 B（直接使用随附 `project.json`）**

`wallpaper/project.json` 只含官方允许作者写入的键，并已设为唯一分类 `Sci-Fi`、`Everyone/none/none`。可把整个 `wallpaper/` 文件夹复制为：

```text
…\wallpaper_engine\projects\myprojects\CLT Orbital HUD\
```

然后在编辑器打开/预览。若所用 WE 版本要求由它自己生成项目元数据，请改用方式 A。**后续更新**只需用新构建的 `wallpaper/` 覆盖项目副本的 `index.html` 与 `assets/`；不要清空编辑器生成的 `project.json`、预览图或发布信息。构建使用固定输出名（`assets/app.js`、`assets/app.css`、`assets/fonts/<固定名>.woff2`），没有 hash 文件残留；更新时先删除旧 `assets/` 再复制新 `assets/`。

**发布**：只通过编辑器菜单 **Workshop → Share Wallpaper on Workshop**。不要用 steamcmd、Steamworks SDK 或脚本上传创意工坊（官方说明会导致账号封禁）。

## 3. 核心监听与降级代码

### 3.1 顶层一次性注册（`src/platform/weHost.ts`）

`weHost` 模块在导入时同步创建 `host` 单例，构造函数里一次性注册监听；`src/runtime/main.tsx` 在 `render(<App/>)` **之前**只导入一次该模块，因此不会错过加载完成后的第一轮事件。

```ts
// 简化摘录 — 完整实现见 src/platform/weHost.ts
window.wallpaperPropertyListener = {
  applyUserProperties: (properties) => this.handleUserProperties(properties),
  applyGeneralProperties: (properties) => this.handleGeneralProperties(properties),
  setPaused: (isPaused) => this.handleSetPaused(isPaused),
};

if (this.native) {
  window.wallpaperRegisterAudioListener!((audioArray) => this.handleAudio(audioArray));
  window.wallpaperRegisterMediaStatusListener!((event) => this.handleMediaStatus(event));
  window.wallpaperRegisterMediaPropertiesListener!((event) => this.handleMediaProperties(event));
  window.wallpaperRegisterMediaThumbnailListener!((event) => this.handleMediaThumbnail(event));
  window.wallpaperRegisterMediaPlaybackListener!((event) => this.handleMediaPlayback(event));
  window.wallpaperRegisterMediaTimelineListener!((event) => this.handleMediaTimeline(event));
} else {
  this.shim = installBrowserShim(this); // 仅浏览器预览/测试；WE 原生路径不会执行
}
```

`this.native` 的判定基于加载时是否存在 WE 注册函数/监听对象。WE 中**不会**创建 `window.__CLT_WE__` / `window.__CLT_HUD__` 调试全局。`applyUserProperties` 只接收变化项并合并；`applyGeneralProperties` 更新用户 FPS 上限与语言；`setPaused` 直接驱动引擎暂停/恢复。

音频回调：128 个线性音量（0–63 左声道、64–127 右声道）写入 `Float32Array(128)` 并记录时间戳；暂停时直接忽略。音频数据不直接触发绘制，由 rAF 循环里的 `AudioAnalyzer` 自动增益（峰值指数衰减 0.5/s）+ `sqrt` 提升 + 上升 30/s / 下降 8/s 的非对称平滑；超过 520 ms 无数据视为静音。每帧频谱随后交给 `NeuralNetwork.updateAudio()`：频段映射到对应角度的扇区并向邻居扩散，音头触发沿光丝传播的视觉动作电位，持续音生成柔和电流，低/中/高频形成核心呼吸；它不注册 WebAudio、不新增定时器，也不计入事件/AI 诊断。

媒体回调：`event.enabled`、标题/艺术家/专辑、thumbnail 与取色（`#RRGGBB`）、播放状态（0/1/2）、position/duration 均保存；无封面（字符串以逗号结尾）时视为空；UI 只接受 `data:image/` 前缀，不加载外部图片。时间线只在事件到来时更新时间戳，媒体进度/时间由平滑显示层每个绘制帧按 `position + (now - positionAt)` 连续推进，不轮询播放器。

### 3.2 浏览器预览 Shims（`src/platform/weShim.ts`）

仅在非 WE 环境使用：用 `requestAnimationFrame` 生成 128 段模拟音乐频谱（约 30 Hz 更新），延迟 450 ms 注入模拟媒体 `Aurora Drift — CLT Sound Lab · 预览模拟`，并模拟初始 `applyUserProperties + applyGeneralProperties`。暴露 `window.__CLT_WE__` 供自动化测试调用 `setProps / applyGeneralProperties / setPaused / setPreviewConfig`。**Shim 不进入 WE 原生路径**；E2E 的 Native 测试在注入假 WE API 后确认 `window.__CLT_WE__` 与 `__CLT_HUD__` 均为 `undefined`，且 6 个注册函数都被调用。

### 3.3 属性 → 配置（`src/platform/mapProperties.ts`）

`mapWeProperties(rawProps, lang)` 始终返回合法 `HudConfig` 与 `warnings[]`：

```ts
const result = validateConfig(config);
if (!result.ok) {
  warnings.push(...result.errors.map((e) => (zh ? `配置校验失败：${e}` : `Config validation failed: ${e}`)));
  return { config: cloneConfig(createDefaultConfig()), warnings };
}
return { config: result.value, warnings };
```

- 数值范围全部 `clamp`；组合/布尔/字体非法时回退默认；非法端口、时间、`slots_json`、`rules_json` 按当前 HUD 语言产生本地化 warning。
- Warning 由引擎转成 HUD 内 toast（约 3.4 s 自动消失），**不调用 `alert()`**，不中断当前遥测与动画。
- 槽位 JSON 合法但不足 12 个时补 `reserve` 通道到 12（选择 `realtime64` 时补到 64 且强制无模拟）；超过 `slot_count` 的条目隐藏保留；`slots_json` 非空时覆盖槽位包，`rules_json` 非空时覆盖内置 4 条规则。
- 无效 `slots_json` 回退到当前 `slot_preset`（再按 `slot_count` 截取/补足），无效 `rules_json` 回退到 `rule_*` 生成的内置规则。也就是说它是**无状态降级**，不会保留旧的自定义 JSON。

### 3.4 数据源仲裁 / 回退

```ts
// 简化摘录 — src/runtime/HudEngine.ts 的 tick()
if (this.pendingLiveSnapshot) {
  this.liveMode = true; this.hasLiveSnapshot = true;
  this.acceptSnapshot(snap, 'live', nowWall);
  this.fallbackAt = 0;
}
if ((this.liveMode || this.hasLiveSnapshot) && this.fallbackAt > 0 && nowPerf >= this.fallbackAt) {
  this.liveMode = false; this.hasLiveSnapshot = false; this.fallbackAt = 0;
  // 下一拍使用 Simulator 遥测；徽标切回「模拟」
}
const simStep = this.simulator.advance(nowWall, tickElapsed, this.lang);
if (simStep.snapshotDue) {
  if (this.liveMode) { /* 忽略模拟遥测 */ }
  else if (this.config.companion.fallbackSimulation) this.acceptSnapshot(simStep.snapshot, 'sim', nowWall);
  else this.acceptSnapshot(emptySnapshot(nowWall, this.lang), 'offline', nowWall);
}
for (const ev of simStep.events) {
  if (this.liveMode && this.companionBuckets.includes(ev.bucket)) continue; // 让渡给伴侣覆盖的事件桶
  this.ingestEvent(ev, nowPerf);
}
```

- `CompanionClient` 的连接、重连（退避 1.5 s→30 s）全部由 rAF 的 `tick()` 驱动，不使用 `setInterval`。
- 暂停时 `setPaused(true)` 直接 `detach()` 关闭 WebSocket；恢复后立即重连。
- `hello` 是拿到服务器能力的时机；连接中途收到的新 `hello` 也会更新 `eventBuckets`/能力（通知权限稍后授予或失效时使用）。在 `liveMode=true` 前旧模拟数据继续显示，连接后新快照无缝替换（同一布局，仅来源徽标与数据变化）。
- 伴侣鉴权在 `companion/server.mjs`：若带 `--token`，`?token=` 不匹配时以 1008 关闭，不发送 hello/snapshot。运行时仅接受 `ws://127.0.0.1:<port>/...`。
- 默认伴侣的 `eventBuckets=[]`，事件信号流仍显示「模拟」。使用 `--notifications` 且 Windows 通知访问可用时，伴侣声明 `["notification"]`，壁纸会移除旧的模拟通知并接收新到 Toast，事件面板来源变为「混合」，真实通知卡片的来源标记为「宿主」；IM/邮件/日历/剪贴板仍模拟，顶栏仍显示「实时宿主 + 模拟信号」。
- 进程结束能力按连接协商：只有伴侣显式带 `--allow-process-control`、非空 token 且当前本地页面来源被允许时，`hello.data.capabilities` 才包含 `process-controls`。壁纸的进程详情弹窗在该能力、实时连接、目标进程仍存在三者同时满足且用户二次确认后才发送 `kill-process`；结果通过 `control-result` 按 `requestId` 回传。能力缺失、来源被拒（`forbidden-origin`）、目标受保护（`protected`）、名称/PID 不匹配或权限不足都会反馈到弹窗且保持既有遥测连接。`--dry-run-controls` 仅用于测试，不真正结束进程。
- 网络诊断面板始终可查看本机遥测（模拟或实时），五个探测按钮则要求 `hello.data.capabilities` 包含 `net-probes`：需要非空 token、`net-probe.ps1` helper 与受信任 Origin。按钮发送 `{"protocol":"clt-hud","v":1,"type":"control","action":"net-probe","probe":"ping-gateway|ping-public|dns|tcp|http","requestId":"..."}`，结果在 `control-result` 中以相同 `requestId` 返回 `result` 或 `reason`；壁纸端只匹配当前请求，互不阻塞快照更新。`--dry-run-controls` 返回固定合成结果，不发起真实探测。

## 4. 暂停 / 恢复实现

```ts
// HudEngine.pause()
if (this.rafId) cancelAnimationFrame(this.rafId);
this.rafId = 0;
this.companion.setPaused(true, this.pausedAt); // 关闭 WebSocket
this.pendingCompanionEvents.length = 0;
this.pendingLiveSnapshot = null;
```

`requestAnimationFrame`、`Simulator`、指标触发评估、`AudioAnalyzer`、连接重连全部只由唯一的 rAF 循环驱动；取消后不再产生动画计算、DOM 更新或网络回调。暂停期间到达的回调：

- `handleAudio` 直接 `if (this.paused) return;`；
- 媒体回调只更新缓存字段，`mediaChanged()` 仅在 `!this.paused` 时发射 `media` 事件，不驱动 UI；
- 异步 WS 回调即使修改字段也不会被消费，直到恢复时重连并刷新快照。

恢复时：

```ts
const gap = now - this.pausedAt;
this.animOrigin += gap;               // 连续动画时间，圆环不会跳回 0°
this.companion.setPaused(false, now); // 立即重连
this.paused = false;
this.lastRafAt = now; this.fpsAccum = 0; this.scheduleFrame();
```

没有 CSS keyframe 动画；材质扫描线与颗粒是静态覆盖层。连续数值、表计、环形标签、媒体进度与示波器轨迹由 `TelemetrySmoother`/`TelemetryScopes` 在引擎的同一 rAF tick 内更新，条/进度不再依赖 CSS 时长过渡；CSS `transition` 只用于悬停边框、色彩等交互反馈。`motion_level=static` 时平滑层直接吸附目标，示波器仅在数据/脉冲变化时重绘；暂停时不保留独立动画定时器或 socket。E2E 的 Native 测试在浏览器 rAF 层确认：暂停后 rAF 回调计数不再增加、Canvas `toDataURL()` 与 `.core-time` 文本保持不变；恢复后继续计数。Companion 测试确认暂停后服务端日志出现 `client disconnected`，恢复后重新 `client connected`。

## 5. FPS 限制与性能档位

官方要求：在 `applyGeneralProperties` 到达之前以 30 FPS 运行，并始终应用用户 FPS 设置（WE 本身不会限制 rAF）。实现位于 `HudEngine.loop`：

```ts
const interval = 1 / this.effectiveFps;
if (this.fpsAccum + 0.002 < interval) return; // 2 ms 容差避免 60 Hz 下误减半
this.fpsAccum = Math.max(0, this.fpsAccum - interval);
this.tick(nowMs);
```

`effectiveFps = max(5, min(host.fps, tierCap, motionCap))`：

| 性能档 / 动态 | 附加上限 |
|---|---|
| `quality` | 无附加（跟随 WE 用户 FPS；上限 240） |
| `balanced`（默认） | 60 FPS |
| `eco` | 30 FPS（条码最多 18 根/槽、粒子预算减一） |
| `motion_level=static` | 15 FPS 调度；仅在数据/脉冲变化时绘制（动画时间冻结） |

E2E 验证：WE 限制 20 → 实测约 20 次 tick/s；限制 60 + eco → 约 30；限制 60 + quality + static → 约 15，且 `draws ≤ ticks`。

## 6. 输入约束与交互设计

WE Web 壁纸输入能力有限：**无键盘、无右键/中键、无滚轮、无触摸、无 `dblclick`、无 `mouseleave` 保证、修饰键始终为 false；左键点击只在桌面（空白/图标上）送达**。因此：

- 所有普通设置放在 **WE 右侧栏用户属性**，不依赖壁纸内键盘/输入框。Preset Studio 是独立的桌面浏览器工具，不属于 WE 运行时。
- 壁纸内交互只用左键点击 + 鼠标移动：
  - 悬停扇区：仅切换一次 UI 快照，之后通过 CSS 变量移动 tooltip（无每帧 Preact 渲染）；读数字段由逐帧叶节点绑定刷新；高亮扇区边框/标签并让关联光丝发光。
  - 点击扇区：打开右侧信息流抽屉（即时 DOM 覆盖层）。
  - 点击核心（时钟区域）或顶栏 STEALTH 按钮：切换隐蔽模式（隐藏消息文本）。
  - 点击顶栏 DND 按钮：切换手动勿扰（关键告警始终保底）。
  - 抽屉内：全部/仅未读筛选、标为已读、全部已读、复制脱敏文本、定位来源扇区、静音/解除静音、上一页/下一页（**分页而非滚轮滚动**，每页 4 条，所有条目都只需点击可达）、关闭。
  - 网络诊断弹窗：全部指标、链路、端口和探测工具只通过左键操作；当弹窗主体超过视口时，底部的上/下翻页按钮按屏滚动；探测历史最多 4 条全部直接展示，**不使用内层滚动或滚轮**。新探测完成后弹窗主体自动滚到结果处；复制摘要与关闭按钮始终可点击。
- 悬停静止 9 秒后自动隐藏 tooltip（弥补 WE 不保证 `mouseleave`）；点击空白画布可关闭抽屉。
- 不调用 `alert/confirm/prompt`；壁纸页面内无链接/表单提交/`window.open`/iframe/路由/URL 变更（支持作者的 Markdown 外链位于 WE 侧栏 `support_note`，不在 HUD 页面内）；无 `dblclick` 依赖；只响应扇区/核心/按钮，不拦截桌面图标双击。
- 在浏览器/Studio 预览中鼠标、滚轮与键盘可用，但运行时并未依赖它们。
- 文本输入仅在 Preset Studio（普通浏览器）与 WE 属性侧栏出现。

## 7. 高分屏、多显示器与长宽比

- Canvas 尺寸 = `ResizeObserver` 给出的 CSS 像素；不乘 `devicePixelRatio`。在 WE 的 **Texture resolution = High Performance**（DPR=2，CSS 视口减半）下，布局按 CSS 尺寸自适应；**High Quality/Automatic** 下按 1:1 物理像素渲染。
- DOM rem 基准随视口动态计算（非紧凑：`min(19, vw/138, vh/76)`；紧凑/竖屏：`min(19, vw/70, vh/120)`，下限 10.5 px），再乘 `font_scale`；每条 `font-size`、`--core-*` 与 Canvas 标签仍以 12px 为硬下限，因此调低 `font_scale` 只会收紧紧凑间距，不会把字缩到 12px 以下。
- 断点：
  - `max-aspect-ratio: 5/4` 或 `max-width: 1120px` → HUD 在上、两栏移到下方；隐藏宿主面板与第 4+ 条信号，适配竖屏。
  - `max-width: 860px` → 仅保留 HUD 与顶栏/底栏，仪表栏隐藏（极窄窗口/Studio 小预览）。
  - `max-height: 1120px` 横屏 → 紧凑间距。
  - `max-height: 900px` 且宽屏 → 隐藏宿主/媒体面板与第 4+ 条信号，避免 720p/768p 高度下裁切。
  - `font_scale > 1.0` 的窄屏/竖屏 → 收起媒体链路；`font_scale ≥ 1.19` → 收起宿主信息、媒体链路与前台窗口，给 12px+ 大字号留出空间。
- 已验证 1920×1080、2560×1440、3440×1440、1080×1920、1280×720 无溢出或仪表栏裁切；0.75–1.35 缩放档逐档检查侧栏不溢出；DPR=2 的 1280×720 下 Canvas backing store 等于 CSS 尺寸。
- 12px 字体下限覆盖运行时 DOM、Canvas 标签、Studio 界面和 SVG 扇区图；Studio 预览的「适应窗口」是等比缩略，点击「1:1 原尺寸」可检查不缩放的 12px+ 字号。
- 多显示器：每个显示器运行独立壁纸副本，`localStorage`（已读/静音/隐蔽/DND）、WebSocket 连接与 Canvas 缓存都各自独立，不跨屏同步；这是 WE 的设计（用户属性跟随每个实例）。多屏都打开伴侣时会有多个本地 WS 客户端，`server.mjs` 支持多客户端广播。

## 8. 离线、网络与安全

- 资源 100% 本地相对路径：无 CDN、无 Google Fonts、无远程图片/API/iframe。`index.html` 只引用 `./assets/app.css` 与 `./assets/app.js`；favicon 是内联 `data:image/svg+xml`。构建输出为 IIFE 经典脚本，规避 `file://` ES module 的潜在 CORS 问题。
- 仅可选的对等连接：`ws://127.0.0.1:<companionPort>`（遥测/控制）与启用 AI Bridge 时的 `ws://127.0.0.1:<aiPort>`（AI 阶段/短字幕、桌面助手切换命令）；两者都是同机回环。无遥测云端、无自动上报；AI 的模型列表/对话请求只由本机 Bridge 在用户配置 Key 并主动在控制台发送消息或触发一次桌面语音提问时发给所选厂商，详见 [08](08-ai-bridge.md)。
- 初始 `companion_enabled=false`，不产生任何网络/WS 连接；没有伴侣时完全离线可用（模拟 + 音频 + 媒体）。
- 仅当用户设置了 `companion_token` 才把它作为查询参数发给本机回环端口；不写日志、不放进页面内容。
- 代码不含 API key、个人路径或第三方统计。槽位/标签/事件都经 Preact 文本节点或 `ctx.fillText` 渲染，不拼 HTML；WS 入站数据经 `protocol.ts` 逐字段清洗钳制。
- 隐私过滤与黑名单在业务层完成；仅在 DOM 即将显示时使用 `resolveEventDisplay` 的脱敏结果。

## 9. 真实 Wallpaper Engine 中的人工验收步骤

完成 §2.2 导入后，建议按顺序验收：

1. **回归**：`npm install` → `npm run verify`（自动生成 project.json / schema、构建与原有 Node/legacy 96 项单测、37 项 AI Bridge 测试、21 步主 E2E 与 2 步 AI 集成 E2E，再运行 Rust check、136 项 Rust 自动化测试、release 构建/安装与两套 Rust 浏览器 E2E（2/2 与 21/21），并输出截图）。注：首次运行 Playwright 需要本机有 Chromium/Chrome；脚本会优先使用 `CHROMIUM_PATH` 或 Playwright 缓存。确认 HUD 顶栏/底栏显示当前 `package.json` 版本（本轮为 `v2.3.0`）；每次更新前按 [README 版本与更新](../README.md#版本与更新) 递增版本。
2. **编辑器预览**：确认首次 `applyUserProperties` 立即生效（切主题/槽位数量/字体/模块开关），右侧栏显示完整属性；在 WE 设置切换 12 种语言，确认侧栏标签和 HUD 文本同步切换，未支持的语言回退英文；DevTools Console 无错误。点击侧栏顶部支持说明里的 **Buy Me a Coffee** 与 **Ko-fi**：应各自先出现 WE 确认，再打开默认浏览器且不加载壁纸内任何外链。
3. **音频与神经律动**：播放鼓点清晰的系统音乐或视频 → 编辑器预览观察内环感受膜/纤毛随频段起伏、对应角度扇区与相邻神经元的局部点亮、音头触发的柔和光点沿光丝向核心传播；切到只有铺底/长音的段落时应仍有缓慢的神经电流和核心呼吸，而非静默。切换 `audio_reactivity` 0/1/2 与 `static`/`calm`/`eco` 应分别表现为停止、增强、冻结和降低节奏密度；音乐高亮不应出现事件专属的告警色冲击环或使信号流计数增加。在编辑器中 **File → Save**（让编辑器写入/保留 `supportsaudioprocessing: true`），再应用到桌面播放确认；若桌面无音频反应，先应用壁纸再于编辑器 Save 后重新应用。
4. **媒体**：打开支持 Windows 媒体叠加的播放器（Spotify 等）→ 右侧「媒体链路」显示标题/艺术家/专辑/封面取色/播放进度；无媒体时显示占位。需 Windows 10 1809+ 且 WE 设置启用 Media integration support。
5. **静音/暂停**：运行全屏游戏或全屏应用（或把 WE Playback 设置为暂停）→ 任务管理器中 Wallpaper Engine CPU/GPU 接近 0；切回桌面恢复动画。可用 DevTools Performance 确认暂停期间无 rAF。
6. **FPS 上限**：在 WE 设置切 30/60 FPS → 顶栏徽标与 Performance 面板帧率跟随（或更低，当性能档/静态模式有附加封顶时）。
7. **桌面鼠标**：悬停扇区、点击扇区打开抽屉、测试已读/复制/定位/静音；确认不影响桌面图标双击启动。
8. **多屏/缩放**：在 100%/125%/150% 缩放、竖屏与超宽屏检查无溢出；每个显示器独立保存已读/静音状态。
9. **伴侣（v2.6.0 独立 GUI 入口；单进程 Companion Center）**：先从旧伴侣托盘菜单选 `Quit CLT Companion` 退出（或在旧 17890/17891 被占用时准备确认停止已校验的旧 CLT 进程），直接双击桌面 **`CLT ORBITAL`** 快捷方式或已安装的 `%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe`（兼容的 `03-启动完整功能伴侣.cmd` / `.vbs` 亦可）并在 UAC 中允许；release 是 GUI 子系统，自动打开的窗口应显示 **v2.6.0**。确认只出现一枚带品牌图标的 `CLT Companion` 托盘图标，**没有常驻 CMD/PowerShell 窗口**；首次启动会自动打开原生 Companion Center；确认任务管理器只有**一个** `clt-backend.exe`、只有一枚 `CLT Companion` 托盘图标（AI 语音不再有独立托盘项），关闭后可从托盘单击/双击重新打开，点击“重启服务”后窗口 PID 应保持不变。点击面板“复制共享令牌”（或右键 `Copy Shared Token`）后粘贴到 WE 右侧栏的 `companion_token`，启用「连接本地伴侣」、端口 17890。等待顶栏出现「宿主已连接」、面板来源变为「实时」；暂停后前端断开，恢复后重连（默认日志级别不记录每次连接，可设置 `CLT_COMPANION_VERBOSE=1` 启动以观察）；从托盘菜单退出后数秒回退模拟。Companion Center 与右键托盘菜单（新增 `Open Companion Center`，保留 `Open AI Console`、`Open Logs Folder`、`Restart Companion`、`Quit CLT Companion`）都可打开 AI 控制台、日志目录、重启或退出；关闭窗口只隐藏，托盘和后台继续服务；日志位于 `%LOCALAPPDATA%\CLT-ORBITAL\logs\`。完整功能入口会一次启用实时遥测、通知、本机阈值/事件日志、媒体控制、受保护进程结束、按需网络诊断、本地 AI Bridge 与桌面 AI 助手语音。**如果旧伴侣进程仍在提供 17891，必须先退出旧进程再启动新版完整功能入口（exe/快捷方式；03 兼容）**：旧进程不会自动获得 v1.7.0 起的语音设置、神经朗读与云端识别，也没有 v1.8.0 的试听/回退诊断和 v1.9.0 的托盘/本地事件。默认 Rust 入口不依赖 Node/npm；发现旧 CLT 进程占用端口时会询问是否停止，非 CLT 进程不会被结束。单进程与原生界面的完整验收见 [09 §7](09-rust-backend-migration.md#7-仍需人工或环境相关确认的项目) 与 [12](12-companion-ui.md)；第 16 步是 legacy WinForms 历史。
   - **真实通知（可选）**：03 完整启动器会自动开启通知桥；确认日志出现 `Windows notifications: live` 且无权限错误；事件面板整体来源为「混合」，旧模拟通知被清除。触发一条新的 Windows Toast：应出现在信号流中、来源标为「宿主」、时间正确；没有新通知时不应重放启动前已有的通知。停止伴侣后通知桶回到「模拟」。若管理员会话下通知不可用，可改用手动 `npm run companion -- --notifications --token "..."`，或按 [04 §2.3](04-companion-daemon.md#23-windows-系统通知可选默认关闭) 排查。
   - **本机真实事件（v1.9.0）**：确认日志出现 `local events: telemetry health alerts on` 与 `Windows event log: live`；启用后壁纸清除旧的安全桶模拟事件，真实事件来源标为「宿主」。它不需要账号，不读取 Security 日志；详细人工验证见第 17 步。
   - **进程与网络诊断**：从托盘复制的 token 同时解锁「结束进程」与网络诊断；网络探测只在点击按钮时发送。手动 `npm run companion` 默认不启用这些能力。
10. **AMD CPU 温度**：03 完整功能启动器已经在管理员权限下运行；在 Ryzen 机器上检查左侧「温度」、核心 `THERMAL //` 与 `cpu.temp` 槽位应显示真实摄氏度（约每 8 秒刷新）。若仍为 `--`，检查本机 AMD Ryzen Master SDK 是否安装且 CPU 受支持；GPU 温度/CPU 频率仍为 `--`，不伪造。若只想手动以管理员终端验证，可运行 `npm run companion`（但不会启用通知/进程控制等完整能力）。
11. **隐私**：在 WE 侧栏修改通知脱敏级别/黑名单/关键词，确认历史事件立刻按新规则过滤/脱敏；复制只得到脱敏文本；无原生弹窗。
12. **神经光丝**：默认 `full + balanced` 下观察内环：突触节点呼吸/闪烁、树突末端微光、弱自发冲动沿链路传递；触发一条 warning/critical 通知或指标规则，确认冲动从命中扇区沿 `flowTarget` 传播，强事件双脉冲/多跳级联，抵达核心时核心边缘日冕、径向火花、扩散环与轨道点增强且不遮挡时钟文字；悬停关联回路时无关节点/树突/冲动被压暗；切换 `calm`/`eco` 观察节点与冲动预算降低，切换 `static` 确认冲动消失且核心反馈归零。E2E 的 `neural-response.png` 使用合成测试事件，不代表真实通知内容。另请逐一检查默认 24 个扇区：每条神经元都应有一条主轴突贴入核心外缘（`0.438R` 终扣与 `0.441R` 外环重叠），不应在环内半途悬空；`flowTarget` 指向其他槽位的神经元应同时具有通向目标的细侧支和通向核心的基底轴突。放大观察核心应看到多层刻度、珠点、卡尺弧与慢速陀螺弧，且时钟、日期、CPU/GPU/MEM 与温度文字不被遮挡。
13. **界面架构主题**：在 WE 侧栏依次切换 `layout_theme` 的 11 个选项（或 Studio 外观页点击 11 张架构卡片），确认每次都是整体布局重排而非换色：主舞台与六个面板的区块关系、方向与视觉重心明显不同；对比 `03 矩阵舱室`、`05 幕场影院`、`06 舱盖全息`、`08 双列机架` 与 `09 脊线终端` 最有辨识度。检查每个主题仍可读取遥测/网络/信号/媒体关键值，核心时钟不裁切，悬停/点击扇区、DND/隐蔽按钮与抽屉仍正常；切换配色主题只变色、不改变架构。窄屏或 1080×1920 竖屏应自动回退到堆叠布局。架构在 ≥1700×900 的桌面横屏生效。
14. **AI Bridge（可选）**：保持托盘伴侣运行，通过托盘菜单 `Open AI Console` 或直接打开 `http://127.0.0.1:17891/`，输入同一共享 token。先确认控制台本身与桌面 HUD 同源：继承黑底银白/冰蓝配色、轨道刻度背景、方角细线面板和本地 Rajdhani/Orbitron/JetBrains Mono 字体；顶栏版本号为当前 `v3.0.0`，浏览器 Network 中没有外部字体/CDN/样式请求，锁定与解锁状态在 1440 宽和窄窗口下均不横向溢出。随后选择一个你拥有测试额度的厂商，保存 API Key/Base URL；确认模型列表来自厂商返回并显示更新时间，尝试刷新；选择文本模型并发送一句不含敏感信息的问题。HUD 舞台底部应出现 AI 浮层，依次可见思考/回答/完成（或错误），回答阶段核心光环与神经视觉活动增强；完成后约 10 秒浮层消失。开启 HUD 隐蔽（STEALTH）时浮层只显示「对话内容已隐藏」；切换静态动效档后 AI 光环不应持续动画。检查 WE 项目属性/预设导出和 HUD 页面源码中均不包含 API Key。**v1.6.0 起的对话区顶部有 `DESKTOP VOICE` 状态与控件，v1.7.0 增加「语音设置」，v1.8.0 增加试听与回退诊断，v1.11.0 增加 DeepSeek 官方 ASR**：启动完整功能伴侣后应显示「语音待命」与 `Ctrl+Alt+Space`（被占用时显示「托盘」）；语音播报默认勾选、只读桌面状态默认不勾选；未连接/未解锁时控件禁用。展开「语音设置」应看到默认音色「晓晓 · 温暖自然」、回答语气「温暖亲切」、识别方式「本机 Windows」；本地模式下转写厂商/模型/语言字段隐藏，切换到「云端识别」后才显示。当前厂商为 DeepSeek 时，应显示“DeepSeek 自动识别，无需模型”并禁用语言/模型输入；选择其他 OpenAI 兼容厂商时，应看到「OpenAI 兼容协议不等于支持转写」的提示。新增「试听当前音色」按钮与“最近朗读”状态：空闲且 helper 就绪时应可用，显示“尚未朗读”且神经语音依赖探针为可用；**不要仅在自动验收中点击它**，因为它会实际出声。点一次试听后应播放固定短句、不产生对话历史、不改变 HUD 阶段，状态显示最近使用 Edge 神经语音或本机回退；切到本机音色后试听应完全离线，状态显示本机 Windows 语音。`msedge-tts` 依赖缺失时设置面板会提示并说明自动回退（legacy Node 回退才会在依赖缺失/过期时执行 `npm install`）。没有真实 Key 时可运行 `npm run test:e2e:ai` 用本机 mock 厂商完成自动验收；厂商、密钥存储与隐私边界见 [08](08-ai-bridge.md)。
15. **桌面 AI 助手（v1.6.0 起；v1.7.0 语音升级；v1.8.0 诊断与可靠性增强；v1.11.0 增加 DeepSeek ASR，可选）**：确认 17891 与 17890 都由刚启动的新版完整功能入口（exe/快捷方式；03 兼容）提供后，在 HUD 顶栏应看到带天线的 **AI OFF** 按钮（语音组件 helper 就绪后显示；本机缺少识别器/合成语音不再阻止 helper 启动）。v2.5.0 默认 Rust 伴侣只保留伴侣一枚托盘图标；按 **`Ctrl+Alt+Space`** 或点击 HUD 的 AI 按钮触发（legacy Node 回退的 AI 助手托盘 `Talk to AI` 项仅在手动回退时存在；下文涉及托盘 helper、`Quit CLT assistant voice` 与 Node 进程的步骤同样只用于 legacy 回退）。HUD 应进入「正在聆听」，助手按钮变为 ON；对默认麦克风说一句短问题后结束说话，窗口/控制台应显示聆听→思考→回答→播报（如开启语音）→完成，HUD 显示字幕并朗读回答。**Mac 或非 Windows 不适用**：桌面语音 helper 仅支持 Windows 10/11 + Windows PowerShell 5.1；本机识别需要 Windows 语音识别语言包，本机朗读需要 Windows 合成语音（缺失时控制台在「语音设置」说明中提示；默认神经朗读与云端识别不依赖本机识别器，但分别需要联网与所选厂商的可用 Key/接口）。验证：① 连续两次触发不会同时开启两个麦克风进程，第二次触发在聆听中会取消；② 朗读中再次触发会打断朗读并开始下一轮；③ 思考中再次触发会取消该语音回合且不会误报错误，随后可再次提问；④ 控制台浏览器对话生成（思考/回答）期间，HUD 的 AI 按钮禁用，不会点亮为 ON；⑤ 右击 AI 助手托盘选择 `Quit CLT assistant voice` 后按钮消失/恢复「语音不可用」，重启 03 可恢复（`CLT Companion` 是另一个托盘图标，负责伴侣宿主）；⑥ 从 `CLT Companion` 托盘菜单 `Quit CLT Companion` 后，麦克风、录音、神经合成与朗读子进程随 Node 主进程结束；⑦ 在控制台关闭「语音播报」后下一轮只显示字幕不朗读；⑧ 在控制台开启「只读桌面状态」后问“现在电脑怎么样”，回答可引用 CPU/内存/磁盘/网络数值；关闭后回答不应声称能读取本机遥测。⑨ 打开「语音设置」依次试听/使用至少两个神经中文音色（如晓晓与云希），确认音色与听感明显不同且比默认 SAPI 机械音更自然；选择「本机 Windows」确认离线回退可用；断网后再触发一次，确认伴侣日志出现神经合成回退警告且仍有本机朗读。⑩ 选「云端识别」：当前厂商为 DeepSeek 时保持转写厂商“当前厂商”，确认语言/模型字段禁用并显示自动识别提示，触发提问后确认中文转写正确、HUD 正常进入回答、临时 WAV 在识别后删除；使用其他厂商时选择一个已配置且支持 `/audio/transcriptions` 的 OpenAI 兼容厂商、正确模型和识别语言中文并验证转写。若厂商未配置 Key、只支持文本或 DeepSeek 接口不可用，应得到预检/HTTP 有限错误且不打开麦克风或保持可重试。⑪ 切换「回答语气」（温暖亲切/明快活泼等），确认回答措辞随之变化；神经音色下语速/音高有相应微调。⑫ 在「语音设置」点击“试听当前音色”，确认按钮短暂忙碌、实际出声且不增加对话历史/不点亮 HUD 阶段；试听期间再次热键应中止试听并开始下一步。⑬ 至少测试一次神经合成失败（可断网或临时改错字体依赖环境）：自动回合应立即回退本机并显示“冷却中”，冷却期内不再卡顿等待；手动再次点击试听仍应重试神经，约 2 分钟后自动回合恢复尝试神经。⑭ 在录音/上传期间切换语音设置或当前厂商：当前回合应继续用触发时的音色/语气/已解析转写厂商，下一回合才应用新设置（自动测试覆盖；手动可观察控制台回显与结果）。只读上下文的发送范围严格为时间与白名单性能/链路数值，**不包含**主机名、IP、DNS/网关、适配器、账户、路径、进程名、硬件型号、通知、剪贴板或屏幕内容。检查 HUD/控制台源码与网络请求均不含 API Key。**自动化默认不会真实打开麦克风或播放声音**：`npm run test:ai`（37 项）以 fake voice 覆盖完整回合、云端转写 mock（含 DeepSeek `/v1/tools/asr`）、试听/冷却、路径与临时文件边界；`npm run test:e2e:ai` 只验证 helper 就绪、语音设置 UI 与持久化、试听按钮可用性/最近朗读初始状态/依赖探针、HUD AI 入口与普通对话不误点亮，不点击试听/朗读/语音输入按钮；本机联网合成/回退、试听听感与真实转写的准确度需按本节手动完成。识别语言包、麦克风权限、云端转写与 helper 排查见 [04 §2.6](04-companion-daemon.md#26-桌面-ai-助手语音可选仅-windows)、[06](06-platform-pitfalls.md) 与 [08 §6.4](08-ai-bridge.md)。
16. **托盘伴侣无窗口验收（v1.9.0 legacy/Node，人工）**：自动测试只能检查脚本 ASCII、PowerShell 语法、入口参数和菜单文本，**不能代替真实 UAC 与 WinForms 交互**。请从旧 `CLT Companion` 托盘菜单退出后，分别双击 `03-启动完整功能伴侣.cmd` 与 `03-启动完整功能伴侣-托盘.vbs` 验证（第二次前先退出）：① 在 UAC 中取消不会启动任何伴侣或托盘图标，允许后才继续；② 启动后只出现 `CLT Companion` 托盘图标（若启用了桌面 AI 助手，另有一个语音 helper 图标），没有常驻 CMD/PowerShell 窗口；③ 再双击同一个入口不会出现第二个 `CLT Companion`（单实例静默退出）；④ 菜单状态显示 running 与 PID；`Open AI Console`、`Copy Shared Token`、`Open Logs Folder` 均可用，双击托盘图标也能打开控制台；⑤ 日志目录里有 `companion.log` / `companion.err.log`，`Restart Companion` 后 Node PID 变化、状态恢复 running，且旧日志移到 `.1`（多次重启应逐步保留到 `.5`）；⑥ `Quit CLT Companion` 后托盘图标消失、Node 及语音 helper 结束，17890/17891 不再监听；⑦ 在任务管理器中结束托盘 PowerShell 宿主（非正常退出）后，Node 应在约 3–5 秒内因 `--parent-pid` 看门狗退出；⑧ 手动取消 UAC、无 Node.js、端口被非 CLT 进程占用时应看到可理解的错误框/说明，不会静默接管或结束无关进程。`Copy Shared Token` 会把本机凭据写入剪贴板，验证后不要截图、粘贴到聊天或留在共享剪贴板中；检查的是复制成功和一致，不需要把 token 内容打印到终端。
17. **本机真实事件源验收（v1.9.0，人工）**：自动化只使用 `--local-events-test` 合成事件与 `eventlog.ps1 -SelfTest` 固定夹具，不会向真实日志写测试记录、制造高负载/高温或读取 Security 日志。手动验收：① 在托盘日志确认 `local events: telemetry health alerts on` 与 `Windows event log: live`；② **在愿意写入一条测试记录的测试机上**，用管理员终端执行 `eventcreate /T ERROR /ID 900 /L APPLICATION /SO "CLT Manual Test" /D "CLT manual acceptance event"`，约几秒内在信号流/抽屉的安全桶出现一条来源「Windows Event Log」、标题为 `CLT manual acceptance event`、严重度 warning 的事件，正文/详情可见提供程序、`Application` 与事件 ID，来源标为「宿主」；③ 从托盘重启伴侣后，不应重放刚才及更早的旧错误记录；④ 触发普通警告级事件不应出现（只读 Level 1/2），Security 日志条目不出现且 helper 未请求 Security 日志；⑤ 安全桶旧的模拟事件被清除且不再重新出现，其他未覆盖桶仍显示「模拟」，面板总体仍显示「混合」；⑥ 若确需验证真实健康阈值，可在可丢弃测试环境的非工作时段制造持续 CPU/内存负载，连续达到 3 拍后看 `CLT Monitor` 告警，并观察低于释放阈值后再触发与冷却行为；**不要为了验收故意制造高温或占满磁盘**，温度/磁盘规则以单测与合成快照为准；⑦ 停止伴侣后安全桶回到模拟。生产机不应为了测试而写入无用错误事件或留下负载。
18. **纤维光场主题验收（v1.10.0，opt-in）**：自动 E2E 已在 Chromium 验证第 11 个选项的 6 面板布局、几何签名唯一、2560×1440 与 1920×1080 下无裁切；验证纤维缓存/珠链计数、合成 critical 事件触发的径向脉冲、抽屉因果条的四段拓扑与真实规则匹配，以及切回 `orbital` 后这些功能关闭。手动验收：① 在 WE 侧栏「界面架构主题」看到并选择 `11 · 纤维光场`，先在银白配色下观察圆环比默认更大、两侧仪舱更窄、玻璃底与左侧点线刻度可见；再切到 `余烬` 配色观察橙白对比。② 悬停扇区应出现局部纤维簇；触发 warning/critical（真实通知、规则或可丢弃测试环境中的合成事件）时，应看到对应扇区向外伸出的针束与短数据块，脉冲衰减后才收束；无事件时不应持续高能爆发。③ 点击任一扇区，抽屉标题下出现 `TRACE //` 因果条，明确显示真实来源、过滤条件、扇区、流向；规则芯片在最新事件满足条件时高亮，芯片后的数字是规则引擎累计次数。④ 切换 `static`/`eco`/`balanced` 检查冻结、预算降低与正常节奏；切换 1920×1080、超宽和竖屏检查可读性与自动堆叠回退。⑤ **回退**：切回 `01 · 轨道中枢`，确认旧三栏、较小圆环与经典绘制恢复，抽屉不再出现 `TRACE`；切回 `11` 又恢复。⑥ 真实 WE 中观察 10–20 秒的 GPU/CPU 与帧率；若机器吃力，选 `eco`/`static` 或回默认主题。自动化只证明结构和事件链路，不替代真实 WE 的最终观感、字体渲染与长时帧率判断。
19. **DeepSeek 语音识别验收（v1.11.0，人工）**：自动测试只用本机 mock 验证请求形状、预检、回合链路与临时文件删除，**没有用真实 DeepSeek Key 发起转写，也不验证真实麦克风/口音下的准确率**。真实验收：① 先从旧 `CLT Companion` 托盘菜单退出，再用 03 启动器重启，确认 AI 控制台顶栏为 `v1.11.0`；打开「语音设置」。② 当前文本厂商为已保存 Key 的 DeepSeek 时，把「语音识别」从「本机 Windows」改为「云端识别」，保持转写厂商为“当前厂商”；界面应显示“DeepSeek 自动识别，无需模型”，语言/模型字段禁用且无预检错误。**本机模式不会上传，云端模式仅在触发的这一句上传**；测试后如不再需要云端，切回本机模式即可回退。③ 按 `Ctrl+Alt+Space` 或点击 HUD AI，说无敏感内容的短句“你好，你叫什么名字”，确认控制台/HUD 的转写文本与话语相符、HUD 进入思考/回答/播报/完成且回答针对该句；若是首次使用，确认 DeepSeek 账户已开通/允许该 ASR 工具，并留意按其官方按音频时长计费（官方文档列出限时折扣价）。④ 成功后确认系统临时目录不残留 `clt-assistant-<uuid>.wav`，HUD/控制台源码与日志不含 API Key 或音频；切回「本机 Windows」后再试一句，确认不再上传（可用抓包确认只连本地 17890/17891）。⑤ 如需验证失败路径，可用错误 Key/不可达 Base URL 等测试环境确认 401/403/404/429/503/504 之一会以中文有限错误显示且不继续向聊天模型提交乱码；正常机器不要故意破坏真实配置。⑥ 对比本机 `System.Speech`（尤其短中文句可能完全误识）与 DeepSeek 云端识别的结果；如果云端仍不理想，记录实际口述文本和识别结果以便继续评估本地 Whisper/SenseVoice 方案。DeepSeek 官方接口细节见 https://api-docs.deepseek.com/zh-cn/guides/asr/ 。

## 10. 核心文件索引

| 需求 | 文件 |
|---|---|
| `project.json` 单一事实来源 | `src/shared/weProperties.ts` → `scripts/generate-project.ts` |
| 属性监听/音频/媒体/暂停桥 | `src/platform/weHost.ts`、`src/platform/we-globals.d.ts` |
| 属性→HudConfig 映射/降级 | `src/platform/mapProperties.ts` |
| 引擎/循环/状态机 | `src/runtime/HudEngine.ts` |
| WS 客户端/协议清洗 | `src/runtime/companionClient.ts`、`src/runtime/protocol.ts` |
| 离线模拟流 | `src/runtime/simulator.ts` |
| 环形缓冲/事件匹配 | `src/runtime/eventStore.ts` |
| 触发器 | `src/runtime/triggerEngine.ts` |
| 音频分析 | `src/runtime/audio.ts` |
| 渲染引擎 | `src/renderer/HudRenderer.ts` |
| v1.10.0 纤维光场（opt-in） | `src/shared/architecture.ts`、`src/renderer/HudRenderer.ts` 的 `drawFiberBed`/`drawFiberFocus`/`drawFiberBeadGlints`/`drawFiberBursts`、`src/runtime/components/FiberTrace.tsx`、`src/styles/runtime.css` 的 `11 — FIBER FIELD` 段 |
| 预设 Schema 与校验 | `schema/hud-config.schema.json`、`src/shared/config.ts` |
| 伴侣 | `companion/server.mjs`、`companion/telemetry.ps1`、`companion/notifications.ps1`、`companion/eventlog.ps1`、`companion/localEvents.mjs` |
| v1.9.0 托盘与启动入口 | `companion/start-elevated.ps1`、`03-启动完整功能伴侣.cmd`、`03-启动完整功能伴侣-托盘.vbs` |
| AI Bridge / 厂商适配器 / 控制台 | `ai/bridge.mjs`、`ai/providers.mjs`、`ai/admin.*` |
| v1.11.0 DeepSeek 云端语音识别 | `ai/providers.mjs` 的 DeepSeek `sttKind`；`ai/bridge.mjs` 的 `resolveAssistantSttTarget`/`transcribeAssistantAudio`；`ai/admin.js`/`ai/admin.html` 的语音设置与启用/禁用提示 |
| 桌面 AI 助手 / 语音 helper | `ai/assistant.mjs`、`ai/assistantVoice.mjs`、`ai/assistant-voice.ps1`；入口在 `src/runtime/components/TopBar.tsx` 与 `ai/admin.*` |
| AI HUD 客户端与视觉 | `src/runtime/aiClient.ts`、`src/runtime/components/HudStage.tsx`、`src/renderer/HudRenderer.ts`、`src/renderer/neural.ts` |
| Preset Studio | `src/studio/App.tsx`、`src/studio/tabs/*` |
| 自动化测试 | `tests/unit/*.test.ts`、`tests/e2e/run.mjs`、`tests/e2e/ai.mjs`、`ai/tests/*.test.mjs` |
