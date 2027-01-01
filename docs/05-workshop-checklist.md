# 05 · 创意工坊上架前自检清单

> **v2.0.0 说明：** 本清单的 WE 发布素材、项目文件与 Workshop 规则不变；本地 03 入口已默认使用原生 Rust 后台。发布前复验请以 [07 · 验证报告](07-verification.md) 的 v2.0.0 数据为准；旧版 Node/PowerShell 说明保留用于回退。

> **v2.1.0 说明：** 槽位预设新增「全实时 64 路 · 无模拟」；项目文件仍为 78 个属性条目（58 个输入属性、9 个 combo）、11 个布局选项、14 个语言区域块，本地化 token 由 106 增至 **107**（`user_slot_preset_opt_3`）。发布前复验请以 [07 · 验证报告](07-verification.md) 的 v2.1.0 数据为准。

> **v2.2.0 说明：** 新增网络观测站（EXIT AUDIT / ROUTE），不改变 WE 发布素材、属性条目、布局选项或 107 个 token；仅同步 `wallpaper/index.html` 与 `assets/`。发布前复验请以 [07 · 验证报告](07-verification.md) 的 v2.2.0 数据为准。

> **v2.3.0 说明：** 新增 SHIPBOARD 皮肤（`skin`、2 个选项）与 OXIDE / HARBOUR / DRIFT 三套舰系。生成源为 79 个属性条目、59 个可调输入、10 个 combo、113 个 `user_*` token、14 个 WE 语言区域块；合并到 WE 编辑器项目后连同 `schemecolor` 共 80 个属性。发布前需重新合并 `project.json`，并同步 `wallpaper/index.html` 与 `assets/`。主题为原创设计，不含影视作品标识/素材；发布前复验请以 [07 · 验证报告](07-verification.md) 的 v2.3.0 数据为准。

> **v2.4.0 说明：** 本版只改原生伴侣的图标、`--tray` 控制台隐藏与 Companion Center（Rust 桌面端），不改变 WE 发布素材、属性、下拉选项或 token；无需重新合并 `project.json`，只需同步构建后的 `wallpaper/` 静态资源。原生窗口、UAC/未签名边界见 [12](12-companion-ui.md)；发布前复验以 [07](07-verification.md) 的 v2.4.0 数据为准。

> **v2.5.0 说明：** 默认 Rust 伴侣改为**单进程、单托盘图标**：03 启动后任务管理器只应有一个 `clt-backend.exe`，`重启服务` 保持同一 PID；AI 语音不再单独占用托盘图标，改用 `Ctrl+Alt+Space` 或 HUD AI 按钮。WE 发布素材、80 个合并后属性、113 个 token 与 `project.json` 均不变，无需重新合并；同步构建后的 `wallpaper/` 静态资源即可。发布前复验以 [07](07-verification.md) 的 v2.5.0 数据为准；界面与限制见 [12](12-companion-ui.md)。

> **v2.6.0 说明：** 正式入口改为**直接双击独立 GUI 可执行文件或桌面 `CLT ORBITAL` 快捷方式**（release 为 Windows GUI 子系统，无参数启动自动请求 UAC、显示 Companion Center 与单进程/单托盘服务）；`03` 仅保留兼容。`npm run rust:install` 负责安装 exe、写入项目根 `project-root.txt` 与创建快捷方式；`--version`/`--help`/`--once` 仍可在终端/管道中使用。WE 发布素材、80 个合并后属性（含 `schemecolor`）、113 个 token、14 个语言区域块与 `project.json` 均不变，无需重新合并；只需同步构建后的 `wallpaper/index.html` 与 `assets/`。发布前复验以 [07](07-verification.md) 的 v2.6.0 数据为准；入口与限制见 [12](12-companion-ui.md)。

> **v3.0.0 说明：** 新增的是伴侣端原生动作/自动化（`actions.json`、原生确认/审计、AI/语音本地命令）、可选 **Mini HUD**、开始菜单/卸载脚本、托盘登录自启动选项与 `--check-update`；Companion Center 变为 7 按钮。WE 发布素材、80 个合并后属性（含 `schemecolor`）、113 个 token、14 个语言区域块、9 theme options、2 skin options 与 `project.json` 均**不变**，无需重新合并，只需同步构建后的 `wallpaper/index.html` 与 `assets/`。发布前复验以 [07](07-verification.md) 的 v3.0.0 数据为准（Rust 153 单元 + 4 集成、Node 96 单元/37 AI/主 E2E 21 步/AI E2E 2 步、Rust E2E 21/21 与 2/2；截图 59 张）。动作/自动化见 [13](13-native-actions.md)，Mini HUD/卸载/自启动/更新检查见 [14](14-native-hud-and-desktop.md)。

> 发布入口只有一个：Wallpaper Engine 编辑器 → **Workshop → Share Wallpaper on Workshop**。不要用 steamcmd、Steamworks SDK、Steam Web API 或任何脚本/自动化上传；官方明确说明此类方式会导致 Steam 账号封禁。本仓库不包含也不会生成任何上传工具。

## 1. 发布材料与项目文件

- [ ] **导入文件夹纯净**：只上传 `wallpaper/` 中的内容（`index.html`、`project.json`、`assets/`）。导入前确认该文件夹在独立目录中，不含 `studio/`、`companion/`、`docs/`、`tests/`、`node_modules/`、`.git/`、个人图片或 `.bak` 文件。
- [ ] **project.json 结构**：`type:"web"`、`file:"index.html"`、`tags:["Sci-Fi"]`（单一 genre）、`contentrating:"Everyone"`、`ratingsex:"none"`、`ratingviolence:"none"`；未混入第二个 genre/分辨率/自定义标签。分类选择理由：银白科幻 FUI 与系统遥测主题最贴合 `Sci-Fi`；内容仅为抽象界面与系统信息，适合全年龄 `Everyone`。
- [ ] **WE 管理的字段未被手改**：`preview`、`version`、`workshopid`、`workshopurl` 由编辑器写入；若你采用 `merge-we-project.mjs`，它只改 `general.properties`、`general.localization`、`general.supportsaudioprocessing`，不改上述字段，且在做任何 project.json 修改前已在编辑器中 **File → Quit**。脚本会保留编辑器生成的非空 `tags`/`title`/`rating*`；若导入后 `tags` 不是 `["Sci-Fi"]` 或分级不是 `Everyone/none/none`，请在编辑器中改正（不要直接上传错误的分类/分级）。
- [ ] **音频标记**：`general.supportsaudioprocessing` 为 `true`，且编辑器预览/保存后仍存在（编辑器中 File → Save 会按预览是否注册音频监听器来确认该标记）。
- [ ] **属性完整**：右侧栏出现全部主要分组与 59 个输入项（含顶层的「界面皮肤」`skin`、9 选 1「配色主题」`theme` 与 11 选 1「界面架构主题」`layout_theme`），以及顶部的自愿支持说明；12 种语言下标题、说明和下拉选项均无缺失。`schema/hud-config.schema.json` 与 `project.json` 由同一事实来源生成，可运行 `npm run test:unit` 复核。
- [ ] **属性键不再改名**：首次上传后，既有 key（`theme`、`slot_count`、`slots_json` 等）永不重命名或删除；以后只新增属性键，以保留用户设置与预设。
- [ ] **总体积**：`wallpaper/` 约 1.04 MB（14 个文件，含 12 套语言包），远低于 1,024 MB 上限；无隐藏文件/无用资源。

### 1.1 缩略图 / 预览图

- [ ] 仓库根部提供 [`store-preview.png`](../store-preview.png)：**1024×1024 正方形 PNG，≤ 1 MB**，主体（圆环、核心时钟、条形码矩阵）居中，缩放到 128/256 缩略图仍可辨认。
- [ ] 在编辑器的发布表单中用 **Capture preview** 重新截取，或用 **Import file** 导入 `store-preview.png`（JPG/PNG ≤ 1 MB，官方会从中心裁切并缩至 1024×1024；若使用 GIF 动图须为 256×256 以内且 ≤ 1 MB，建议 < 500 KB）。
- [ ] 预览图内容不含个人主机名、用户名、真实通知/剪贴板、第三方版权素材；默认缩略图来自**模拟遥测**画面或经过脱敏的真实画面。

## 2. 性能与功耗自检

实现层面已做（详见 [01-architecture §4](01-architecture.md#4-渲染管线与性能设计)）：

- [x] 静态圆环底盘与条形码矩阵基线使用两张离屏 Canvas 缓存，只在尺寸/配置变化时重建。
- [x] 无 `shadowBlur`、无每帧 `ctx.filter`、无每帧全屏渐变/`putImageData` 像素循环；发光来自预渲染径向 sprite，加法混合绘制；条码按描边粗细批量描边；颜色来自预计算 alpha ramp，热路径不新建渐变/数组/对象。
- [x] 单一 rAF；无 `setInterval` 驱动渲染/遥测/重连；无 CSS keyframe 动画；连续数值、表计、媒体进度与示波器轨迹在同一个 rAF tick 内按真实帧时间平滑推进，CSS `transition` 只用于交互反馈。
- [x] 应用用户 **FPS 上限**（初始 30 FPS，直到 `applyGeneralProperties` 到达），性能档附加封顶（quality 无、balanced 60、eco 30、static 15+按需绘制）。
- [x] `setPaused(true)`：取消 rAF、关闭 WebSocket、清空待处理队列；暂停期间 rAF 计算/DOM 更新/重连为零；恢复后动画时间连续。
- [x] Canvas 按 CSS 像素（`ResizeObserver`）设置尺寸，不乘 `devicePixelRatio`；支持 16:9 / 21:9 / 16:10 / 9:16。
- [x] 资源本地打包：无 CDN/外部字体/远程 API；伴侣可选且不随壁纸发布。
- [x] 固定上限：事件每桶 16–512、全局 640、已读 400、示波器历史 240 点（4 Hz × 60 s，CPU/RX/TX 三序列）；暂停/降级不保留失效连接；无未释放的 `objectURL`（预览 iframe 重载自动释放；媒体封面只在事件回调中替换单个 data URL）。
- [x] 结构 UI 快照节流（默认 250 ms）与事件脉冲上限；高频事件聚合为槽位事件率/活动度，关键告警保底。数值叶节点/示波器不触发 React 全量刷新，静态档停止逐帧平滑与重绘。

发布前人工在真实 Wallpaper Engine 中测量（本自动化环境无 WE 本体）：

- [ ] 应用壁纸到桌面后，打开任务管理器 → 详细信息，观察 `wallpaper32.exe`/`wallpaper64.exe`（WE 进程）在静置桌面时的 CPU/GPU 占用。预期：静止时应在低个位数 % CPU 内，GPU 视显卡/WE 纹理分辨率而定；若偏高，先切性能档 `eco`、`motion_level=static` 或降低 WE FPS 上限。
- [ ] 打开全屏 3D 游戏/全屏视频，触发 WE 暂停策略；确认 WE 进程 CPU/GPU 明显下降。若用 DevTools 调试，暂停期间 Performance 不应出现持续 rAF/脚本活动。
- [ ] DevTools → Performance 录制 5–10 s：确认脚本时间主要来自单 rAF 的 `draw()`，无长任务（>50 ms）、无内存持续增长；Memory 面板隔一段时间做两次堆快照确认无单调增长。
- [ ] 多显示器/低电量笔记本场景：检查每个显示器实例的占用；仅开启需要的伴侣（或关闭伴侣使用模拟流）。
- [ ] 若你修改了密度/粒子/标签逻辑，复测 64 槽位（最密）与 `quality` 档下的帧时间；必要时把 `matrix_density`/`filament_density` 默认值调低。

## 3. 功能与交互自检

- [ ] 首次加载（文件 → 应用壁纸）默认配置与 `project.json` 默认值一致：银白主题、24 槽位、完整三栏、模拟遥测、模拟媒体（仅浏览器预览；WE 中等待真实媒体/音频数据，无数据时为离线占位、不报错）。
- [ ] 界面架构：在 WE 侧栏切换 `layout_theme` 的 11 个选项，确认 `01 轨道中枢` 保持原布局，其余 10 套会整体重排主舞台与六个面板（`02 舰桥指挥` 的右下控制坞、`03 矩阵舱室` 的拼块、`04 侧舷仪阵` 的 2×3、`05 幕场影院` 的底联、`06 舱盖全息` 的全幅悬浮、`07 天穹天桥` 的上下翼带、`08 双列机架` 的中央门户、`09 脊线终端` 的左侧竖栏、`10 黑碑终端` 的右侧通高门户、`11 纤维光场` 的放大圆环与收窄玻璃仪舱）；每个主题的六个面板内容不裁切、关键读数与抽屉/进程/网络入口可用，DND/隐蔽仍可点击。切换配色只换色，不改变架构；1080×1920 等窄/竖屏自动回退堆叠布局。`11 纤维光场` 额外验证纤维束/珠链、事件径向脉冲与抽屉 TRACE 因果条，并确认切回 `01` 后恢复经典三栏与旧绘制路径。
- [ ] 逐项测试右侧栏：主题（含自定义颜色显隐）、槽位数量 12/24/36/64、旋转速度/方向、条形码密度、光丝密度、材质四个滑块（扫描线/颗粒/暗角/面板磨砂）、动态强度、性能档、音频律动、8 个模块开关、字体/缩放、隐私、规则阈值、免打扰、聚合参数、槽位包/`slots_json`、`rules_json`、伴侣设置。每一项修改都**立即生效**且无 Console 报错；在 WE 设置中切换 English、简体中文、Русский、Español、Português、Deutsch、日本語、Français、Polski、한국어、Türkçe、繁體中文，侧栏标签与 HUD 文案应同步跟随 `applyGeneralProperties.language`，不支持的语言回退英文。
- [ ] 支持说明：点击侧栏顶部 `support_note` 里的 **Buy Me a Coffee** / **Ko-fi**，WE 应先弹出确认，再在默认浏览器打开 `https://buymeacoffee.com/gugugubear` / `https://ko-fi.com/gugugubear`；壁纸页面本身不应出现链接或自动打开浏览器；README、Preset Studio「支持作者」与 AI 控制台链接也指向相同地址。
- [ ] 无效 JSON（故意粘贴坏 `slots_json` 或 `rules_json`）→ 出现 HUD 内 toast 警告并安全回退到当前槽位包/内置规则；**不弹出原生 alert/confirm/prompt**。
- [ ] 音乐神经反应：播放有鼓点的音乐/视频，内环感受膜与纤毛随频段起伏，对应角度的扇区/神经元先亮起并向邻近节点扩散；每次音头有柔和的动作电位沿光丝传播，强波可在下一级中继一次，抵达核心时出现温和小日冕而非告警冲击环。换到长音/铺底段落仍应有缓慢的神经电流与核心呼吸；停止音乐后约 2–3 秒感受响应消退，自发神经活动恢复。`audio_reactivity=0` 应停在静息态；`static` 完全不产生音频冲动；`calm`/`eco` 明显更稀疏且不改变信号流计数。若桌面无声，按 [03 §9 第 3 步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤)在编辑器保存后重新应用。
- [ ] 神经连接完整性与核心细节：默认 24 扇位下，每条神经元的轴突都应带有突触终扣并贴合核心外环（无法直接看诊断时，放大检查环内没有半途消失的主光丝）；`flowTarget` 指向其他槽位的神经元仍能看到通向外侧的细侧支，但不再因此缺少通向核心的主轴。核心外圈应可见多层刻度、珠点、卡尺弧、内层虹膜弧和慢速陀螺弧；高对比时钟、日期、状态与温度文字不裁切、不被装饰线穿过。切换 12/36/64 槽位、主题色、`calm`/`eco`/`static` 后这些连接关系仍成立。
- [ ] 神经光丝：默认 `full + balanced` 下内环节点呼吸、树突末端微光、弱自发冲动持续沿链路流动；触发一条 warning/critical 事件后，冲动从对应扇区发出（强事件双脉冲），沿 `flowTarget` 级联并点亮沿途节点，到达核心时出现与事件色一致的边缘日冕/径向火花/扩散环，文字仍清晰。悬停时关联回路高亮、其余压暗；`calm`/`eco` 下节点与并发冲动预算缩减；`static` 下冲动与核心反馈冻结，恢复后只响应新脉冲。
- [ ] 媒体集成：有播放时显示标题/艺术家/专辑/封面/取色/进度，暂停/停止/切歌正确；无媒体/关闭媒体集成时显示离线占位、不崩溃。
- [ ] 连续显示：在伴侣/模拟采样之间，CPU·GPU·内存·网络·温度等数值、进度条、环形标签和示波器轨迹应连续滑动而非每秒跳一下；静止观看 10 秒无明显停顿/瞬移；面板数值与控制读数一致；`motion_level=static` 时直接切换为新采样、不逐帧重绘；切换伴侣/模拟/离线时读数平滑过渡，缺失传感器显示 `--` 而不是伪造 0。
- [ ] 宿主信息：面板完整显示系统、处理器型号、显卡型号与显存总量、运行时间、架构、核心/线程、内存总量、本地 IP、账户；1920×1080 与超宽屏无裁切，长型号自动换行；开启主机脱敏时主机名/IP/账户仍保持遮蔽。
- [ ] 进程详情：点击热进程任意一行弹出详情窗口，显示 PID、排名、CPU、内存占用与占比、路径、启动时间和采样时间；支持复制 PID/信息/路径。模拟遥测或未连接伴侣时「结束进程」禁用；用 `03-启动完整功能伴侣.cmd`（或同时提供 `--allow-process-control` 与匹配 token）启动伴侣并连接后按钮解锁，点击后必须出现含名称与 PID 的二次确认，取消不发送请求。测试/自动验收使用 `--dry-run-controls`，不要用真实应用验证结束；`mask_account` 开启时路径中的 `\Users\<账号>` 段应显示为 `\Users\•••`。
- [ ] 网络面板：扩大后的网络卡片显示延迟/抖动/丢包/速率等紧凑指标与「网络诊断与详情」入口；点击后打开诊断弹窗，双通道 60 s 示波器随时间滚动，延迟/抖动/丢包/利用率、链路信息、评分环、TCP 状态条、端口排行、累计流量/包速率/错误和探测按钮完整显示。模拟或未配置 token 时五个探测按钮禁用并说明原因；连接带 token 的伴侣（`03-启动完整功能伴侣.cmd` 或 `--token`）后按钮解锁，五类探测只在点击后发送并显示结果或有限失败原因。探测历史最多保留最新 4 条，**结果区应直接显示全部 4 条、没有内层滚动条**；弹窗主体超出视口时，底部上/下翻页按钮可用鼠标左键点击访问全部内容（WE 不依赖滚轮），新结果出现后自动滚到结果处。`mask_account` 开启时本地 IPv4/网关/DNS 遮蔽，公网探测目标与解析结果保持公开；测试使用 `--dry-run-controls`，不要对真实网络大量探测。窄竖屏（如 1080×1920）网络卡片保留示波器与入口、细节收进弹窗，1200×1600 等较短竖屏隐藏媒体面板，均不得溢出。
- [ ] 媒体控制（连接本地伴侣时）：上一首、播放/暂停、下一首、音量−、静音、音量+均生效；断开伴侣或使用 `--no-controls` 时按钮禁用并提示。音量按 Windows 系统音量键步进；Wallpaper Engine 原生媒体 API 只读，不能单独控制播放器。
- [ ] Windows 通知（可选，默认关闭）：仅用 `03-启动完整功能伴侣.cmd`（自动带上 `--notifications` 与 `--local-events`）或手动给伴侣加 `--notifications` 启动时读取**启动后新到的 Toast**。信号流面板来源变「混合」，新通知卡片来源标「宿主」，旧模拟通知被清除；启动前已有的通知不重放，退出伴侣后通知桶回到「模拟」；无权限时遥测仍正常、通知自动回退模拟。03 同时启用其他完整能力；若管理员会话下通知不可用，可改用手动 `--notifications` 启动并在“需要 CPU 温度”与“需要通知”之间取舍。
- [ ] 本机真实事件（v1.9.0，可选，无需账号）：确认 `03` 以托盘运行且日志出现 `local events: telemetry health alerts on` 与 `Windows event log: live`；启用后 `security` 桶的旧模拟事件被清除，整体来源仍为「混合」。按 [03 §9 第17步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 在测试机创建一条**启动后新到**的 Application Error（或真实出现 System/Application Critical/Error），确认约数秒内以 `app=Windows Event Log` 进入安全桶、来源标「宿主」、时间/级别正确；额外记录不补发，重放旧记录或 Security 日志不出现；普通警告级/No-error 事件不进入。真实阈值告警需要实际连续命中 CPU 负载/温度、内存或磁盘条件，界面显示 `CLT Monitor`；自动化仅用合成遥测与 `--local-events-test`，不要制造高温或占满磁盘。确认没有读取微信/QQ 数据库、邮箱、日历、剪贴板或 Security 日志。
- [ ] AI Bridge（可选本机能力，不在壁纸包内）：用托盘菜单 `Open AI Console` 或 `--ai-bridge --token` 启动后，打开 `http://127.0.0.1:17891/`，先确认其视觉与桌面 HUD 同源——黑底银白、冰蓝强调、轨道刻度背景、方角细线面板与本地 Rajdhani/Orbitron/JetBrains Mono 字体，顶栏版本号与当前版本一致且浏览器没有外部字体/CDN 请求。再输入共享 token；保存测试厂商 Key/Base URL 后模型列表来自厂商接口并可手动/自动刷新，选择文本模型发送无敏感内容的测试问题。HUD 底部显示 AI 阶段浮层，回答时核心光环/神经视觉活动变化；`STEALTH` 隐藏对话字幕，完成后约 10 秒消失。确认 API Key 不出现在 WE 属性、项目文件、预设导出或 HUD 页面 DOM；确认上传包中没有 `.json` 配置/模型缓存或 `.clt-process-token`。没有真实 Key 时用 `npm run test:e2e:ai`（mock 厂商、临时数据目录）验收；不与真实通知正文/个人数据混测。
- [ ] 桌面 AI 助手（v1.6.0 起；v1.7.0 语音升级；v1.8.0 诊断与可靠性增强，可选，仅 Windows，不在壁纸包内）：确认 17891 由刚启动的新版完整功能入口（独立 exe/`CLT ORBITAL` 快捷方式；03 兼容）提供；控制台对话区顶部 `DESKTOP VOICE` 应显示「语音待命」，HUD 顶栏出现 **AI OFF** 按钮（旧 17891 进程仍是旧版；v1.7.0 helper 就绪即出现，不再要求本机识别器）。按 `Ctrl+Alt+Space` 或点击 HUD AI 按钮后（v2.5.0 默认 Rust 伴侣无独立 AI 语音托盘图标），只应打开一次默认麦克风并识别一句话，之后自动关闭；HUD 依次显示聆听/思考/回答/播报/完成，回答同时进入字幕。打开「语音设置」抽查默认神经音色「晓晓 · 温暖自然」、回答语气「温暖亲切」、识别方式本机；切换另一种神经音色（如云希）并点击 v1.8.0 的“试听当前音色”确认实际出声，再切回本机音色试听并确认离线可用；“最近朗读”应显示 Edge 神经语音/本机回退及原因；若依赖缺失，设置面板应提示并给出重新运行 03 的说明；如要验证云端识别：当前厂商为 DeepSeek 时在语音设置选「云端识别」并保持“当前厂商”，确认语言/模型字段禁用，触发无敏感短句后中文转写正确且临时文件删除；其他厂商则需选好支持 `/audio/transcriptions` 的 OpenAI 兼容厂商与模型。未配置或接口不支持时应预检报错、不开麦克风。测试语音播报开/关、`只读桌面状态` 默认关闭并可手动开启、清空语音上下文；开启后回答可引用 CPU/内存/磁盘/网络读数，但确认发送内容不含主机名、IP、DNS/网关、适配器、账户、路径、进程名、硬件型号、通知、剪贴板或屏幕。再次触发可取消聆听、取消语音回合或在朗读时打断；普通浏览器对话生成（思考/回答）期间 HUD AI 按钮应禁用并保持 OFF。确认从 `CLT Companion` 托盘菜单 `Quit CLT Companion` 后麦克风/录音/朗读/热键子进程随 Bridge 退出、日志与最终磁盘不残留音频或识别文本、API Key 不进入 HUD/控制台 DOM。注意：v1.7.0 默认朗读会把回答正文发送给 Microsoft Edge 朗读服务（可在语音设置切回本机离线音色）；默认本机识别不上传音频，仅显式启用云端识别（DeepSeek ASR 或 OpenAI 兼容转写）才上传触发后的一句录音。自动化 `npm run test:ai`（37 项）用 fake voice 与 mock 转写，并覆盖试听/冷却、单回合设置快照、拒绝非法/超大录音、辅助程序路径不可信与临时清理；`npm run test:e2e:ai` 只启动热键 helper 验证就绪/设置/入口/试听按钮可用状态与依赖探针，**不会真实打开麦克风或播放声音**；真实口述、神经语音听感和云端转写准确度必须按 [03 §9 第15步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 手动验收。
- [ ] 鼠标悬停扇区：tooltip 出现，关联光丝与扇区高亮；移出环外/静止数秒后 tooltip 消失。点击核心切换隐蔽模式；顶栏 DND/STEALTH 按钮生效并显示 toast。
- [ ] 点击扇区打开抽屉：全部/仅未读、标为已读、全部已读、复制（仅脱敏文本）、定位（关闭抽屉并高亮来源扇区）、静音/解除静音、上一页/下一页；逐页检查不依赖滚轮；关闭按钮/点击空白画布可关闭抽屉。
- [ ] 静音槽位 + 非关键事件：不产生脉冲/加权/置顶；`critical` 关键词事件与指标 intrinsic alert 仍可显示。
- [ ] DND（按钮或时段）：非关键事件/规则视觉脉冲被抑制；`critical` 仍穿透；遥测数据与阈值 intrinsic alert 不消失。
- [ ] 隐私：`mask_notifications` 三档、`mask_clipboard`、`mask_account`、`blur_sensitive`、`blacklist_apps`、`redact_keywords` 逐项修改后，历史事件/复制内容即时按新策略呈现；黑名单应用的事件从缓冲区消失且不再出现；主机面板与账户/IP 掩码正确。
- [ ] 免打扰时段跨午夜（23:00→07:00）与开始=结束的行为符合预期；`event_window`/`ui_throttle_ms`/`ring_buffer_size` 生效。
- [ ] 桌面图标双击启动不受影响；点击壁纸空白处（环外/核心外）不会打开抽屉或触发隐蔽；没有键盘/右键/滚轮依赖；HUD 页面内没有链接、iframe、`window.open` 或原生对话框（支持外链只在 WE 侧栏说明中）。
- [ ] 多分辨率/缩放：16:9、21:9、竖屏与 125%/150% 系统缩放下无溢出、无核心文字裁切；1080p 三栏无裁切。
- [ ] 字号：运行时、tooltip、抽屉、toast、Studio 自身界面与 SVG 扇区图的可见文字均 ≥12px；12 槽位的度数刻度不压住标签，36 槽位单行标签与 64 槽位编号不重叠；把界面缩放拉到 1.25 时侧栏自动收起次要面板且底部不裁切。
- [ ] 隐私/本地：断开网络后壁纸仍完整运行；DevTools Network 中壁纸资源全部来自项目文件夹；未开启伴侣时无任何 WS/HTTP(S) 请求。

## 4. 可选伴侣程序 —— 上架说明与审阅口径

壁纸本体是**纯前端静态资源**，不含 `.exe/.dll/.ps1/.bat` 或任何可执行文件，也不需要管理员权限/注册表/驱动。CPU/GPU/内存/网络/进程/通知/剪贴板等低层信息在 Wallpaper Engine 的网页沙盒内不可直接获得，因此：

- 默认开箱即用：**音频频谱 + 媒体信息 + 明确标注的模拟系统流**（+ 模拟消息信号）；
- 可选进阶：用户双击桌面 `CLT ORBITAL` 快捷方式或已安装的 `clt-backend.exe`（无参数；兼容的 `03-启动完整功能伴侣.cmd` / `.vbs` 亦可；仅本地回环 WebSocket，默认 `ws://127.0.0.1:17890`）并在 UAC 中允许后，由独立 GUI 伴侣运行（不保留常驻 CMD 窗口）并在管理员权限下接管真实系统遥测，一次启用当前全部能力：CPU 温度读取尝试、Windows Toast 通知桥、本机阈值告警与新到 Windows 事件日志、媒体控制、受保护的进程结束、按需网络诊断、本地 AI Bridge（`127.0.0.1:17891` 控制台/HUD 状态）与桌面 AI 助手语音（v1.6.0 起；v1.7.0 增加神经朗读/云端识别；全局 `Ctrl+Alt+Space`、HUD AI 按钮；v2.5.0 起无独立 AI 语音托盘）。自动生成的共享 token 可通过托盘菜单 `Copy Shared Token` 复制；把同一 token 填入 WE 侧栏后才能在已连接、来源本地的壁纸上解锁进程结束与网络探测，控制台也使用同一 token。若 Windows 通知访问不可用，通知桶保持「模拟」；安全桶由本机健康阈值/事件日志接管（读取不到事件日志时健康告警仍可用），IM、邮件、日历和剪贴板仍为模拟。网络探测按钮只在点击后发送，默认目标为网关、`223.5.5.5` 与 `example.com`（可用 `--probe-host`/`--probe-dns`/`--probe-url` 修改）；HTTP/TLS 探测使用 Windows 自带 `curl`，不抓包、不修改网络设置；桌面语音只在热键/HUD AI 按钮触发后采集一句话（legacy Node 回退还可使用其语音托盘），不常驻监听，不持久保存音频；默认本机识别不上传音频，只有显式选择云端识别（DeepSeek ASR 或 OpenAI 兼容转写）才上传触发后的一句临时录音，默认神经朗读只把回答正文发送给 Microsoft Edge 朗读服务（可切回本机离线音色），v1.8.0 的“试听当前音色”会实际发声，神经试听会把固定短句发给 Edge；
- 伴侣程序**不随壁纸发布/不放入创意工坊项目目录**，需要用户另行获取并手动运行；
- 伴侣只绑定 `127.0.0.1`，不上传遥测。默认网络流量仅为指向本机默认网关的 ICMP 延迟探测（可关闭或指定主机），以及点击后的按需网络诊断。显式启用 AI Bridge 并配置厂商 Key 后，模型列表刷新和用户主动发送的对话会由本机 Bridge 直接请求所选厂商 API；Key 与控制台状态不在壁纸内；未配置 Key 不请求云厂商。v1.7.0 起桌面语音只在主动触发后发送数据：识别默认本机、不上传音频；仅在显式选择云端识别时才把触发后的一句临时 WAV 上传给所选 DeepSeek/OpenAI 兼容转写厂商并删除；朗读默认由 Microsoft Edge 在线神经语音合成，只发送回答正文（不发送系统提示/上下文/用户识别文本/历史/音频，可切回本机离线音色）；`只读桌面状态` 默认关闭，开启时仅在该桌面回合附带白名单读数（无主机名/IP/账户/路径/进程名/硬件型号/通知/剪贴板/屏幕/文件），浏览器控制台对话不受影响。AI 控制台和 AI 配置/模型缓存不进入创意工坊包，详见 [08-ai-bridge.md](08-ai-bridge.md)。
- 03 完整功能启动器（托盘宿主）会请求一次 UAC，不保留常驻控制台窗口：在 AMD Ryzen 上尝试通过本机已安装的 AMD Ryzen Master SDK 读取 CPU 温度，同时管理员令牌也会扩大可结束进程的范围；请只在需要完整能力时使用。日志写入 `%LOCALAPPDATA%\CLT-ORBITAL\logs\` 并按启动轮转；共享 token 从托盘菜单复制。托盘化并不降低权限，完整模式下宿主、伴侣与 AI Bridge 仍共享管理员令牌。不安装驱动/服务、不上传遥测数据；若配置了厂商 AI Key，仅 AI Bridge 会按用户配置请求所选厂商的模型/对话 API。桌面语音的麦克风由一次性采集子进程在触发后打开，不需要管理员权限；没有 Windows 语音识别语言包时本机识别不可用（可安装语言包或改用云端识别/DeepSeek ASR），默认神经朗读需要联网（失败自动回退本机 Windows 语音），麦克风权限被拒时语音会报错，不影响文本对话。若希望非管理员或不启用进程控制/通知/本地事件/AI Bridge/桌面语音，可让用户手动运行 `npm run companion` 并按需加参数（桌面语音需 `--ai-bridge --assistant --token`）。

### 4.1 可直接使用的创意工坊描述文案（中文）

```text
CLT // ORBITAL — Live HUD：把桌面变成一台银白科幻风格的实时系统终端。

黑底、银白圆环、24 个条形码矩阵扇区、内环光丝与可呼吸的音频感受膜。音乐不是简单把整圈点亮：频段会按角度唤醒对应神经元，鼓点和音头触发柔和的神经冲动沿光丝传播，抵达核心时化为随低/中/高频呼吸的光晕。默认完全离线运行：将 Wallpaper Engine 的原生音频频谱与媒体播放信息融入圆环，并显示明确标注的模拟系统遥测与模拟消息流——不需要安装任何额外程序。

【可选】真实系统遥测伴侣
Web 壁纸的网页沙盒无法直接读取 CPU/GPU/内存/网络/进程等底层信息。若你想看到真实的本机遥测，可另行启动作者提供的本地 Companion 程序（Windows / 需 Node.js，不包含在本壁纸内、不会随创意工坊下载）。它只监听本机 127.0.0.1 的 WebSocket 端口，只在你的电脑上运行，不上传遥测数据。启动后，在 Wallpaper Engine 右侧栏 →「本地伴侣（可选）」打开开关即可连接；面板来源会从「模拟」变为「实时」，媒体控制按钮也会启用。最新版伴侣可由隐藏托盘宿主启动，不保留常驻 CMD 窗口（日志在 `%LOCALAPPDATA%\CLT-ORBITAL\logs\`，可从托盘复制 token/打开控制台）。默认事件信号流保持模拟；如用 `npm run companion -- --notifications` 启动并允许 Windows 通知访问，启动后新到的 Toast 通知会作为真实事件显示；如用 `--local-events`（完整启动器自动）启动，还会显示真实遥测阈值告警与新到的 System/Application Critical/Error 日志，两类事件分别进入通知/安全桶，旧的同桶模拟事件会被清除；启动前已有的通知与日志不会读取，不读取 Security 日志，IM/邮件/剪贴板仍为模拟。不启动伴侣时，壁纸依然完整可用。可选的本地 AI Bridge（仅 127.0.0.1；厂商 API Key 只保存在本机用户目录，绝不进入壁纸或创意工坊包）同样由伴侣另行启动；只有用户主动配置厂商 Key 后才会请求所选厂商的模型列表，并仅在用户发送对话时发送该次文本。最新版伴侣还可在 `--assistant`（03 启动器自动）下启用 Windows 桌面语音助手：按 Ctrl+Alt+Space、托盘或 HUD 的 AI 按钮后才采集一句话，没有唤醒词或常驻监听；识别默认为 Windows 本机语音组件，朗读默认为微软 Edge 在线中文神经音色（只发送准备朗读的回答正文，需要联网，失败自动回退本机，可切回本机离线音色）；用户也可显式选择云端识别：DeepSeek 使用官方 `/v1/tools/asr` 并复用现有 Key，或配置支持 `/audio/transcriptions` 的 OpenAI 兼容厂商；仅把触发后的一句临时录音上传给所选厂商（默认识别不上传音频），识别后删除；可选的“只读桌面状态”默认关闭，开启后只附带时间与 CPU/GPU/内存/磁盘/网络数值（不含主机名、IP、账户、路径、进程名、硬件型号、通知、剪贴板或屏幕）。本壁纸包本身不包含 AI 配置、语音组件或任何密钥。

【右侧栏可自定义】
界面架构主题（11 套完全不同的主舞台与面板排布，可在 `01 轨道中枢` 到 `11 纤维光场` 之间切换，不是换色；其中 `11 纤维光场` 额外提供纤维束、珠链与径向事件脉冲的专属视觉层，可随时切回旧主题）、配色主题（5 套 + 自定义三色）、字体与界面缩放、圆环直径/偏心/旋转速度/方向、槽位数量 12–64、条形码矩阵密度、内环光丝密度、材质（面板磨砂/扫描线/颗粒/暗角）、动态强度与性能档（画质/均衡/节能/静态省电）、8 个显示模块开关、通知脱敏级别、应用黑名单、关键词打码、触发器阈值、免打扰时段等。所有设置实时生效；高级槽位绑定与触发器 JSON 可在壁纸内复制，或使用单独的 Preset Studio 离线设计后粘贴。

【语言与支持】
HUD、右侧栏标签与模拟消息支持 12 种主流语言（跟随 Wallpaper Engine 的 General → Language 选择，侧栏与壁纸会同步切换）。
如果这个壁纸让您的桌面更合心意，可以通过以下链接完全自愿地支持后续更新（Wallpaper Engine 会在打开浏览器前先请求确认）：
https://buymeacoffee.com/gugugubear
https://ko-fi.com/gugugubear

【性能与隐私】
始终遵守 Wallpaper Engine 的 FPS 上限；暂停（全屏游戏/应用）时停止动画循环并关闭本地连接；静态圆环与条形码矩阵使用离屏缓存，无 shadowBlur；所有字体与资源本地打包，壁纸本体无需联网。通知默认智能脱敏，复制仅复制脱敏后的文本；黑名单应用在进入缓冲前即被丢弃。不收集、不上传任何遥测或用户数据；支持链接只在右侧栏/文档中显示，用户点击后由 Wallpaper Engine 或新标签页打开，不自动发起网络请求。可选 AI Bridge 的联网行为由用户在独立的本地伴侣侧显式配置和控制，详见项目 AI 文档。

提示：默认消息信号为模拟。可选伴侣用 `--notifications` 显式开启后，仅启动后新到的 Windows Toast 通知来自真实系统（已有通知不读）；用 `--local-events`（完整启动器自动）时，真实阈值告警与启动后新到的 System/Application Critical/Error 也来自真实系统（旧日志不读，Security 日志不读）。IM/邮件/日历/剪贴板仍为模拟，伴侣不读取剪贴板。音频反应需要在 Wallpaper Engine 中启用 Audio recording / 音频响应；媒体信息需要开启 Media integration support。
```

### 4.2 English Workshop description copy

```text
CLT // ORBITAL — Live HUD turns your desktop into a silver-on-black sci-fi system terminal: a machined ring with 24 barcode-matrix sectors and inner neurons that respond to music. Frequency bands awaken the sectors at their angle, drum hits and note onsets send soft action potentials along the filaments, and low/mid/high energy feeds a gently breathing halo at the core — an organic response rather than a flat equalizer.

Works fully offline out of the box: it uses Wallpaper Engine's native audio spectrum and media integration, combined with clearly labelled simulated telemetry and simulated message signals. No extra software is required.

OPTIONAL LOCAL COMPANION
Web wallpapers cannot read low-level system data (CPU/GPU/memory/network/processes) from the browser sandbox. For real host telemetry, you can separately run the author's optional Companion daemon (Windows, requires Node.js; it is NOT bundled with this Workshop item and is not downloaded with the wallpaper). It listens only on ws://127.0.0.1 and keeps telemetry on your computer. Once running, enable "Connect to local companion" in the Wallpaper Engine properties panel. Telemetry panels switch to LIVE and the media transport controls become available. The event feed stays simulated by default; if you launch the latest companion with `--notifications` and allow Windows notification access, new toast notifications that arrive after startup become real events. With `--local-events` (included by the full launcher), real telemetry threshold alerts and new System/Application Critical or Error event-log records also feed the security bucket; the full launcher runs without a persistent console window and provides a tray menu for the token, AI console, logs, restart, and quit. Existing notifications and older event-log records are not read, the Security log is never read, and IM/mail/calendar/clipboard remain simulated. The feed is labelled MIXED while any simulated buckets remain. The optional local AI Bridge (loopback only; provider API keys stay in the user's local profile and never enter the wallpaper or Workshop package) is started separately with the companion. It contacts configured vendor APIs for model-list refresh and only sends chat text the user explicitly submits. With `--assistant` (enabled by the 03 launcher), the companion can also offer a Windows desktop voice assistant: press Ctrl+Alt+Space, the tray item or the HUD AI button to capture one phrase — there is no wake word or continuous listening. Recognition defaults to Windows on-device speech; spoken replies default to natural Microsoft Edge neural Chinese voices, which send only the answer text to Microsoft's online speech service, fall back to local Windows speech, and can be switched to offline local voices. Users may explicitly opt into cloud Whisper transcription with a configured OpenAI-compatible vendor; only then is the captured WAV clip uploaded to that vendor (no audio is uploaded in local mode) and deleted after recognition. The optional read-only desktop context is off by default (when enabled it adds only time and CPU/GPU/memory/disk/network figures, never hostnames, IPs, accounts, paths, process names, hardware models, notifications, clipboard or screen). You can also paste custom slots/trigger JSON in the advanced properties, or design them offline with the separate Preset Studio that accompanies the project.

LANGUAGES & OPTIONAL SUPPORT
The HUD, sidebar labels and sample feed are localized into 12 major languages (English, Simplified Chinese, Russian, Spanish, Portuguese, German, Japanese, French, Polish, Korean, Turkish and Traditional Chinese). Both the sidebar and the wallpaper follow Wallpaper Engine's General → Language setting.
If this wallpaper earns a place on your desk, you can support future updates here — completely optional. Wallpaper Engine asks for confirmation before opening a link in your browser:
https://buymeacoffee.com/gugugubear
https://ko-fi.com/gugugubear

CUSTOMISE IN THE SIDEBAR
Colour themes (5 + custom 3-colour palette), local fonts and UI scale, ring diameter/offset/rotation speed/direction, 12–64 slots, barcode matrix density, filament density, panel frost/scanlines/grain/vignette, motion level and performance tier (Quality / Balanced / Eco / Static), eight module toggles, notification masking level, app blacklist, keyword redaction, trigger thresholds and quiet hours. Everything applies live.

PERFORMANCE & PRIVACY
Follows Wallpaper Engine's FPS limit, stops its animation loop and closes its local socket while paused, caches the static ring and matrix offscreen, and avoids shadowBlur. All assets are bundled locally. Notifications are masked by default and copying only copies masked text; blacklisted apps are dropped before buffering. No analytics, no cloud telemetry. Support links appear only in the sidebar/docs and open only after you click them (Wallpaper Engine asks for confirmation first); the wallpaper never opens links automatically. The wallpaper itself contains only static front-end files; any optional AI features live in the separately launched local companion and are explicitly configured by the user.

NOTE: Message events are simulated by default. With the optional companion and its explicit `--notifications` flag, newly arriving Windows toast notifications can be real; notifications already present at startup are ignored. IM, mail, calendar and clipboard remain simulated, and the clipboard is never read. Audio reactivity requires Wallpaper Engine audio recording; media info requires Media integration support.
```

### 4.3 审阅问答备用口径

| 可能的疑问 | 回答要点 |
|---|---|
| 壁纸是否包含可执行文件？ | 否。`wallpaper/` 仅 `index.html`、`project.json`、`assets/app.js`、`assets/app.css`、`assets/noise.png`、字体 woff2。伴侣在独立目录、用户自行运行。 |
| 为什么有“模拟”字样？ | 诚实标注来源：未连接伴侣或未提供事件源时系统遥测与消息流是合成的，不冒充真实数据。连接伴侣后遥测变「实时」；再用 `--notifications` 启用 Windows 通知桥后新到 Toast 变为真实，用 `--local-events`（完整启动器自动）后真实阈值告警与新到 System/Application 错误日志也变为真实；每个桶独立替换，未覆盖的 IM/邮件/日历/剪贴板等仍标「模拟」，面板总体为「混合」。 |
| 是否会联网上传？ | 壁纸本体默认无任何 HTTP(S)/WS 请求。启用伴侣后只连接本机 `127.0.0.1`；伴侣可选用 `--latency-host none` 完全禁用 ICMP。可选的 AI Bridge（需 `--ai-bridge` 且用户配置厂商 Key）例外：它由本机 Bridge 向所选厂商的模型列表/对话 API 发出请求，密钥不进入壁纸；未配置 Key 时不请求云厂商。 |
| 桌面 AI 助手会一直听我说话吗？ | 不会。最新版伴侣带 `--assistant` 时，仅在按 `Ctrl+Alt+Space` 或 HUD AI 按钮后打开一次默认麦克风（v2.5.0 默认 Rust 伴侣无独立 AI 语音托盘），识别/录音一句话后立即关闭；没有唤醒词、常驻监听或持久录音。识别默认为 Windows 本机 `System.Speech`（不上传音频，需要已安装语音识别语言包）；在语音设置里显式选择云端识别后，才会把触发后的一句临时 WAV 上传给所选 DeepSeek ASR（`/v1/tools/asr`）或 OpenAI 兼容转写厂商（`/audio/transcriptions`），识别后删除。v1.7.0 起热键 helper 即使没有本机识别器也能启动，控制台会提示本地识别能力缺失。 |
| v1.7.0 起有神经语音，v1.8.0 还改了什么？“有情感”的语音会把数据发到哪？ | 控制台「语音设置」默认使用微软 Edge 在线神经中文音色「晓晓 · 温暖自然」，可选晓晓/晓伊/云希/云健/云扬/云夏六种，并可选温暖亲切/自然随和/明快活泼/平静沉稳/专业利落等回答语气；朗读会发送准备朗读的回答正文（≤1,200 字）给 Microsoft Edge 朗读服务，不发送系统提示、只读上下文、用户识别文本、浏览器历史或麦克风音频。需要联网；失败会自动回退本机 Windows 语音。切换到「本机 Windows」后朗读完全离线，但音质较机械。v1.8.0 起合成失败会自动回退并进入 2 分钟冷却，控制台显示最近朗读的回退原因；试听按钮可强制重试神经语音。 |
| 中文语音识别准确度低怎么办？ | 本机模式使用 Windows 旧版 `System.Speech`，准确度有限，短句可能完全误识。请在「语音设置」把语音识别改为「云端识别」：当前厂商为 DeepSeek 时保持转写厂商“当前厂商”，使用官方 `/v1/tools/asr`，自动检测语种、无需模型、无需另配 Key；其他厂商需选择已配置 Key/Base URL 且支持 `/audio/transcriptions` 的 OpenAI 兼容厂商，并填写该厂商支持的转写模型（如 OpenAI 的 `whisper-1`/`gpt-4o-transcribe`、Groq 的 `whisper-large-v3-turbo`、硅基流动的 `FunAudioLLM/SenseVoiceSmall` 等），OpenAI 路径可把识别语言设为中文。只有云端模式会把触发后的一句 WAV 录音发送给所选厂商；DeepSeek 端点不支持/权限不足时通常会返回 400/401/404，其他厂商的 `/audio/transcriptions` 不支持时常见 404/405。升级后需重启旧伴侣进程才会加载 v1.11.0。 |
| 桌面语音的“只读桌面状态”会发送什么？ | 默认关闭。开启后只在该桌面语音回合发送：本地时间、OS/架构/核心线程/运行时间、CPU/GPU 负载与温度、内存/磁盘/电池/进程数量，以及网络模式/链路状态/协商速率/上下行/延迟/抖动/丢包/TCP/UDP 计数。不发送主机名、IP、DNS/网关、适配器、账户、路径、进程名、CPU/GPU 型号、通知正文、剪贴板、屏幕或文件；浏览器控制台对话不带该上下文。 |
| 为什么升级后没有看到桌面 AI 助手、试听或语音设置？ | 旧伴侣进程不会热加载新版本；从旧 `CLT Companion` 托盘菜单退出后重新运行 03 启动器，确认 AI 控制台版本显示 `v1.11.0`，且 17891 由新进程提供。新版 03 会检查运行时依赖（缺失时 `npm install`）并在 17891 被旧 CLT AI Bridge 占用时询问是否停止。桌面语音 helper 仅 Windows；运行 `ai/assistant-voice.ps1 -Mode selftest` 可检查 `recorders`/`recognizers`/`voices` 数量（不打开麦克风）。v1.7.0 起 helper 不再要求本机识别器才能显示 HUD AI 入口。 |
| 为什么默认没有真实通知、本地事件或剪贴板？ | WE 网页沙盒无法直接读取它们。伴侣保留隐私默认关闭：系统通知需显式 `--notifications` 才通过 Windows 通知监听读取新到 Toast；真实遥测阈值与新到 System/Application Critical/Error 需显式 `--local-events`，且不读取 Security 日志、旧记录、剪贴板、IM、邮件或日历，继续使用模拟信号。完整启动器会自动启用通知与本地事件；启用后壁纸端仍应用脱敏、黑名单与关键词规则。 |
| 本地伴侣现在还要一直开着 CMD 窗口吗？ | 不需要。v1.9.0 起 `03` 和 `.vbs` 都启动隐藏的 WinForms 托盘宿主，Node 伴侣在后台运行，菜单提供状态、Open AI Console、Copy Shared Token、Open Logs Folder、Restart Companion 与 Quit CLT Companion；日志写入 `%LOCALAPPDATA%\CLT-ORBITAL\logs\`。但 UAC/管理员令牌仍在：托盘化只改变窗口形态，没有降低权限，也没有自动开机自启。 |
| 纤维光场主题在哪里开启，不满意怎么回退？ | 在 WE 右侧栏「本地伴侣（可选）」上方的「界面架构主题」选择 `11 · 纤维光场`；Studio 外观页也会出现第 11 张架构卡片。若想恢复默认，把界面架构主题切回 `01 · 轨道中枢` 即可，布局、环的经典绘制和所有旧主题样式会回来，抽屉中的 `TRACE` 因果条也会消失；不需要迁移配置或预设。默认值没有被修改，`fiber` 只是现有属性的新增选项。 |
| 本地事件会读取微信/QQ、邮件、剪贴板或 Windows Security 日志吗？ | 不会。当前真实来源只有 Windows Toast、真实遥测阈值（CPU/温度/内存/磁盘）与新到的 System/Application 日志 Critical/Error；后者只取新记录，读取失败时只停该来源。它不读 Security 日志、不读取聊天/邮件/日历数据库、不抓屏、不做 OCR、不监听剪贴板，也不连接任何账号。事件标题可能包含本机路径/账户等消息文本，壁纸端仍按通知脱敏/账号掩码/黑名单/关键词规则处理。 |
| 结束进程需要什么？ | 需要用户在本地运行最新伴侣并显式加上 `--allow-process-control`、提供共享 token 并让 Wallpaper Engine 的 `companion_token` 与之匹配（`03-启动完整功能伴侣.cmd` 会自动生成，可从托盘菜单 `Copy Shared Token` 复制），以及壁纸页面是本地/受信任来源；页面里的结束按钮还会要求二次确认。系统关键进程与伴侣自身受保护，管理员进程可能需要以管理员身份启动伴侣；03 完整模式为管理员权限，若不需要这种权限请手动使用 `npm run companion -- --allow-process-control --token "..."`。强制结束不保存数据；不启用该能力时进程详情与复制功能仍可使用。 |
| 网络诊断是否会偷偷联网？ | 不会。实时网络卡片只使用本机计数器与网关延迟；按需探测仅在用户点击按钮后发送，且需要共享 token。默认只探测默认网关、`223.5.5.5` 和 `example.com`/`https://example.com/`；可用 `--probe-host`、`--probe-dns`、`--probe-url` 改为自己的目标；不抓包、不读取页面内容、不改变防火墙/代理/网络设置、不后台重复。 |
| 音频没有反应？ | 确认 WE 设置启用了 Audio recording（项目的 `supportsaudioprocessing` 为 true；在编辑器 File → Save 后重新应用壁纸），并检查右侧栏 `audio_reactivity > 0`、`filament_density` 不过低。 |
| 为什么暂停后伴侣仍显示运行？ | WE 暂停只暂停壁纸页面；本项目在暂停时主动断开 WS，伴侣进程本身不会自动退出（它仍可能采样）。不看遥测时右键 `CLT Companion` 托盘图标选 `Quit CLT Companion`；壁纸在伴侣退出后自动回退模拟。 |
| 自定义主题颜色让文字变暗？ | `primary` 同时决定主要线条/文字颜色；自定义时请选择明亮银白系主色，强调色可选冷色。 |

## 5. 发布操作顺序

1. 在编辑器关闭状态下运行 `npm run verify`；确认全部测试通过（当前 v3.0.0 基线：Node/legacy 96 单元测试、37 项 AI 测试、21 步主 E2E、2 步 AI E2E；Rust 153 项单元 + 4 项集成测试通过，15 项 live 诊断 ignored；Rust 浏览器 E2E 2/2 与 21/21）。确认 HUD 顶栏/底栏、Studio 顶栏、AI 控制台与 Companion Center 显示当前 `v3.0.0`；每次更新须递增版本号。若安装器发现已安装 exe 正在运行，会改名旧文件并以稳定路径安装新版本；旧 PID 不会被结束，需退出旧托盘后重新启动，详见 [14](14-native-hud-and-desktop.md)。
2. 在 Wallpaper Engine 中按 [03 §2.2](03-wallpaper-engine-integration.md#22-如何导入-wallpaper-engine) 导入/合并属性并打开项目；确认属性侧栏可编辑。
3. 播放音乐/打开媒体播放器，按 [03 §9](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 逐项验收；在编辑器预览中 **File → Save**。
4. 发布表单：Title = `CLT // ORBITAL — Live HUD`（或你的本地化标题），Description 使用 §4.1/§4.2 文案（可按需补充你的 Companion 获取方式；不要写必填的个人账号）。Genre = `Sci-Fi`（发布前确认编辑器中显示的值；如编辑器允许再选，保持唯一）。Age rating = `Everyone`。Visibility 按需选择 Public / Friends only / Private。
5. 预览图：Capture preview 或 Import file 导入 `store-preview.png`；确认缩略图居中、清晰、无个人数据。
6. 点击 **Share Wallpaper on Workshop** 发布。不要离开页面或刷新；首次上传后记录 Workshop 页面链接，勿用外部工具修改。
7. 更新：修改源码 → 重新构建 `wallpaper/` → 更新你本地的项目副本（保留编辑器 `project.json`）→ 编辑器 New Project Settings/预览自测 → 在同一项目下再次 **Share Wallpaper on Workshop** 发布更新；不要重命名任何属性 key。
8. 发布后：备份你的项目副本（编辑器发布不会自动备份项目）；保存 `store-preview.png`、CHANGELOG 与最终测试报告。

## 6. 一页纸最终勾选

- [ ] `npm run verify` 全部通过，无 console 错误。
- [ ] `wallpaper/` 纯净、约 1.04 MB、固定文件名、无外部资源请求/隐藏文件。
- [ ] `project.json` 只含允许键；`tags:["Sci-Fi"]`；`Everyone/none/none`；59 个输入属性、支持说明、113 个 `user_*` token 与 14 个语言区域块完整；`supportsaudioprocessing:true`。
- [ ] v1.10.0 纤维光场（可选，人工）：按 [03 §9 第18步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 验证默认仍为 `01 轨道中枢`、`11 纤维光场` 的放大圆环/玻璃仪舱/纤维束与珠链、warning/critical 事件径向脉冲、悬停纤维透镜和抽屉 `TRACE`；切回旧主题后布局、经典绘制与抽屉均恢复。自动 E2E 只证明结构、缓存/脉冲诊断计数与规则匹配，不代替真实 WE 的最终观感与长时帧率判断。
- [ ] 编辑器预览中所有右侧栏属性实时生效；保存项目成功。
- [ ] 真实 Wallpaper Engine 桌面：音频、媒体、鼠标交互、FPS 上限、暂停零占用、多屏/缩放通过。
- [ ] v1.8.0 桌面 AI 助手（可选）：重启 03 后控制台显示 `DESKTOP VOICE` 状态、开关与「语音设置」，HUD 顶栏 AI 入口在语音 helper 就绪时出现；确认默认神经音色「晓晓 · 温暖自然」与回答语气、六种神经音色/本机离线音色可切换、`语音设置` UI 持久化，默认本机识别与可选云端识别（DeepSeek ASR / OpenAI 兼容转写）的字段/厂商/模型/语言可配置且隐私边界清楚；新增检查“试听当前音色”可用性与实际发声、最近朗读/回退原因、`msedge-tts` 依赖探针、神经失败 2 分钟冷却/试听强制重试、录音期间修改设置只影响下一回合（自动测试覆盖），以及云端模式“OpenAI 兼容协议不等于支持转写”的提示；按 [03 §9 第15步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 确认真实口述、神经朗读听感/回退、云端转写准确度、取消/打断、只读上下文默认关闭与临时音频清理；自动化只用 fake voice/mock 转写和 helper 就绪检查，不打开真实麦克风或播放声音。
- [ ] v1.11.0 DeepSeek 语音识别（可选，人工）：重启旧 `CLT Companion` 后确认 AI 控制台显示 `v1.11.0`；在「语音设置」选「云端识别」，当前厂商为 DeepSeek 时保持“当前厂商”，确认显示自动识别语种/无需模型、语言与模型输入禁用；对默认麦克风说“你好，你叫什么名字”等无敏感短句，确认转写正确、HUD 正常问答、临时 WAV 被删除。切回「本机 Windows」确认不再上传。自动测试只 mock `/v1/tools/asr`，不调用真实 DeepSeek、不打开真实麦克风；真实账号权限、计费与识别准确度按 [03 §9 第19步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 人工确认。
- [ ] v1.9.0 托盘伴侣与本机真实事件（可选，人工）：按 [03 §9 第16–17步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 确认 `03` 与 `.vbs` 的 UAC、无持久 CMD 窗口、托盘菜单（状态、Open AI Console、Copy Shared Token、Open Logs Folder、Restart、Quit）、单实例、日志轮转和异常退出看门狗；确认 `--local-events` 带来真实阈值告警与新到 System/Application Critical/Error（不重放旧记录、不读 Security 日志、不读聊天/邮件/剪贴板、不制造高温/满盘），来源标「宿主」、未覆盖桶仍「模拟」。自动测试只覆盖合成遥测/测试事件、helper 自检和托盘脚本静态检查，不能代替真实 UAC 与 WinForms。
- [ ] `store-preview.png` 为 1024×1024、≤ 1 MB、居中、无个人数据，并已在发布表单中使用。
- [ ] Description 中明确说明“系统遥测、可选 Windows 通知、本机阈值/事件日志需显式启用本地伴侣程序，壁纸本体为纯前端静态资源；通知与本地事件默认关闭（完整启动器自动启用），其余消息与剪贴板为模拟信号；伴侣可托盘运行但完整模式仍请求 UAC”。
- [ ] 仅通过编辑器发布；发布后未改名/删除既有属性键。
