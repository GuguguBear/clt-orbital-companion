# 11 · SHIPBOARD 舰载终端主题（v2.3.0）

适用版本：**v2.3.0**（唯一版本来源：[package.json](../package.json)）  
关联文档：[验证报告](07-verification.md) · [架构](01-architecture.md) · [配置 Schema](02-config-schema.md) · [WE 接入](03-wallpaper-engine-integration.md) · [AI Bridge](08-ai-bridge.md)

## 1. 定位与来源

**SHIPBOARD** 是 CLT // ORBITAL 的第二套界面皮肤，是一套原创的舰载操作终端视觉语言：切角细框的 MFD 面板、舰系识别色标题带、真实状态灯、高对比仪表和「GUI + 命令行证据」混排。它受硬科幻舰载界面的设计方法启发（阵营配色、操作者优先、真实设备感、克制的告警），但**不包含、不复制**任何影视作品的标识、截图、字体、角色图像或逐像素布局，也不使用影视作品的名称作为产品名。相关设计分析见对话记录；实现以本仓库为准。

三端共用同一设计语言：

| 端 | 主题入口 | 默认外观（无本地偏好时） |
|---|---|---|
| **HUD 壁纸 / 网络观测站** | WE 侧栏 `skin` + `theme`；Studio「界面皮肤」「配色主题与色彩」 | 经典 `orbital` + `silver`（不改变既有用户） |
| **Preset Studio** | 顶栏「界面」下拉；`cltOrbitalStudio.v1.skin` 本地持久化 | `OXIDE`（SHIPBOARD 样式，不改变导出的预设，除非用户点选皮肤/舰系卡片） |
| **AI 控制台** | 顶栏「界面」下拉；`clt.ai.skin` 本地持久化；仅影响控制台外观 | `OXIDE`（SHIPBOARD 样式） |

HUD 的 `skin` 与 `theme` 是两个独立轴：皮肤决定结构/材质，配色主题决定色板。Preset Studio 与 AI 控制台的「界面」下拉只是这两个轴的应用级快捷选择（`ORBITAL` / `OXIDE` / `HARBOUR` / `DRIFT`），不写入 HUD 配置或伴侣状态。

## 2. 三套舰系

| 舰系 | 主题 ID | 识别色 | 仪表色 | 常态注意 | 严重告警 | 气质 |
|---|---|---|---|---|---|---|
| **OXIDE · 绛红舰系** | `oxide` | `#7a2832` / 亮 `#d65a63` | 青 `#77d3e1` | 琥珀 `#f0bf57` | `#ff6259` | 近黑舰体、绛红标题带、青色仪表，最接近“军舰操作台” |
| **HARBOUR · 冷蓝旗舰** | `harbour` | 深蓝 `#1d4e75` / 亮 `#6fbbff` | 冷蓝 `#8fd3ff` | 橙 `#ffb65a` | `#ff6b5c` | 冷蓝仪表与略大读数，强调长时间值班可读性 |
| **DRIFT · 橙棕货船** | `drift` | 深棕 `#8a4f1e` / 亮 `#f08a2e` | 暖金 `#d8b36c` | `#f2c14e` | `#ff6650` | 煤黑底、CRT 绿状态（`#8fe3b0`）、Share Tech Mono 与更明显的旧设备质感 |

要点：

- **语义色与识别色分开**：绿 = 正常/成功，琥珀 = 注意/不确定/等待，红 = 严重告警或失败；舰系识别色只用于标题带、选中态、地图/环仪表与身份强调，不拿来充当告警语义。每套舰系的识别亮色都不等于其严重告警色。
- **对比度**：单元测试对三套舰系逐一校验：主文字/背景 ≥ 12:1、主文字/面板 ≥ 12:1、次级文字/面板 ≥ 6:1、仪表/面板 ≥ 6:1、识别亮色/正常/注意/告警 与面板 ≥ 4.5:1。
- **字体**：沿用项目已有的本地字体——Rajdhani（标题大写 + 字距）、JetBrains Mono（数据/CLI）；DRIFT 预设使用 Share Tech Mono 作为等宽字体。不新增字体、不在运行时下载资源。
- **材质**：SHIPBOARD 的 MFD 面板是实心深色板（关闭 backdrop blur），标题带与细线框承担层级；扫描线/颗粒/暗角仍由既有 WE 属性控制。HUD 中没有新增 CSS keyframe 动画；状态驱动仍走既有单一 rAF，`static` 档继续冻结。
- **字号**：SHIPBOARD 样式表不声明任何新的 `font-size`；沿用 HUD/Studio 的 ≥12px 下限。长文本与数字沿用既有 CJK 回退与布局约束。

候选 token 以 [`src/shared/shipboard.ts`](../src/shared/shipboard.ts) 为唯一事实来源；HUD 与 Studio 通过 CSS 变量注入，AI 控制台的镜像值与三套变体在 `ai/admin.css`，由单元测试校验一致性。

## 3. 画面示例

| OXIDE · HUD | HARBOUR · HUD | DRIFT · HUD |
|---|---|---|
| ![](screenshots/shipboard-oxide.png) | ![](screenshots/shipboard-harbour.png) | ![](screenshots/shipboard-drift.png) |

| OXIDE · 网络观测站（Rust `--dry-run-controls` 夹具，明确标注 DRY RUN） | Studio · OXIDE 皮肤 + OXIDE 预览 |
|---|---|
| ![](screenshots/shipboard-network.png) | ![](screenshots/studio-shipboard.png) |

| AI 控制台 · HARBOUR | AI 控制台 · DRIFT |
|---|---|
| ![](screenshots/ai-console-harbour.png) | ![](screenshots/ai-console-drift.png) |

E2E 截图在测试机上生成；网络观测站图中的出口/质量/路由为 **DRY RUN** 测试夹具（明确显示 `DRY RUN: 测试数据`），本地适配器/路由/DNS 为测试机当时的真实读数。AI 控制台截图使用了本机 mock 厂商、测试密钥（显示为掩码）和测试模型；不含真实 Key 或真实共享 token。

## 4. HUD 与网络观测站

- **HUD**：六块面板改为深色 MFD 板，顶部出现舰系识别色标题带，面板代码变成小标签，角落括号与边框改用仪表色/识别亮色；顶栏、底栏变成命令/状态轨；LED 指示点改为方形。原有 11 套布局架构保持不变（皮肤与布局正交），宽度/矮屏/竖屏回退规则未变。
- **网络观测站**：标题区与卡片沿用既有信息架构，仅换装：`LINK / EXIT AUDIT / ROUTE` 标签、出口卡片、本地事实、观察信号与线路质量块采用识别带 + 仪表左边线 + 状态色。**所有数据、锁定状态、DRY RUN 标记与“不是 VPN 最终判定”的边界说明原样保留**；皮肤不改变探测权限、目标、超时或任何结果字段。
- **非破坏性**：在 HUD 里把 `skin` 设回 `orbital`、`theme` 设回原色板即可完全回到经典银白；默认值仍是 `silver` + `orbital`。`skin=shipboard` 与经典色板混用时，舰系色改用经典调色板的 accent/alert，保留蓝/金等已有外观。

## 5. Preset Studio

- **Studio 自身外观**：顶栏「界面」下拉可在 `ORBITAL / OXIDE / HARBOUR / DRIFT` 间切换，本地保存，不影响预览配置；默认 `OXIDE`。切到 `ORBITAL` 时恢复原始银白 Studio 样式。
- **外观页新增**：
  - 「界面皮肤」两张卡片：`ORBITAL` 与 `SHIPBOARD`（写入 `appearance.skin`，与 `skin` WE 属性对应）。
  - 配色主题新增 `OXIDE / HARBOUR / DRIFT`；点击任意一张舰系卡片会同时把 HUD 预览皮肤切为 `SHIPBOARD`。经典配色卡片仍可与 SHIPBOARD 混用。
  - 所有修改实时反映到 HUD 预览 iframe（预览运行时同样接收 `skin` 字段）。
- **新增完整预设**：`舰载终端 · OXIDE`（`shipboard-oxide`）、`舰载终端 · HARBOUR`（`shipboard-harbour`）、`舰载终端 · DRIFT`（`shipboard-drift`）。它们分别设置皮肤、主题、推荐字体/材质与节奏，槽位仍使用默认遥测包；经典预设保留不变。
- **Studio 自身外观 vs HUD 预设**：顶栏下拉只改 Studio 界面；要让壁纸也使用舰系，请点外观页的皮肤/舰系卡片，或导出后在 WE 侧栏设置。

## 6. AI 控制台

- 顶栏右侧新增「界面」选择器（`OXIDE` 默认、`HARBOUR`、`DRIFT`、`ORBITAL` 经典），选择保存在 `localStorage` 的 `clt.ai.skin`。≤760px 收起以保留窄屏单列布局。
- 三套舰系只改变控制台自身 CSS 变量与结构样式：顶栏识别带、MFD 面板与切角框、方形状态灯、琥珀主按钮、聊天气泡的左/右识别边和 CLI 式证据文本；解锁门、厂商/模型/对话/语音功能与 API 完全不变。
- 控制台继续严格 CSP、只加载本地字体；没有新增网络请求。主题是纯展示层：不会修改 provider 配置、密钥、模型或聊天记录，也不会向 HUD 或伴侣发送任何主题字段。

## 7. 配置、Schema 与 WE

- **HudConfig**：`appearance.skin: 'orbital' | 'shipboard'`（缺省回退 `orbital`）；`appearance.theme` 新增 `oxide | harbour | drift`。旧配置（没有 `skin`）继续有效，不会意外进入舰系。
- **JSON Schema**：`appearance.required` 增加 `skin`，`theme` 枚举增加三值；[`schema/hud-config.schema.json`](../schema/hud-config.schema.json) 由 `npm run schema` 重新生成；全部 Studio 预设通过 Ajv 校验。
- **WE 属性**：新增 `skin` 组合框（默认 `orbital`）；`theme` 增加三个选项并排在自定义颜色之前：`silver, frost, gold, ember, violet, oxide, harbour, drift, custom`。`primary_color/accent_color/alert_color` 仍只在 `theme.value == "custom"` 时显示。`getPropertyDefaults().skin === 'orbital'`。
- **统计（v2.3.0）**：生成源有 **79 个属性条目**（含 7 个 group 与 7 个 groupend、6 条 text；可交互输入 **59** 个，其中 10 个 combo）；合并到 WE 自己生成的项目文件后另有 `schemecolor`，因此本机 WE 项目共 **80 个属性**。14 个语言区域块、**113 个 `user_*` 标签/选项 token**；布局选项仍 11 个，槽位预设仍 4 个，`workshopid` 与 `preview.jpg` 保留。
- **本地化**：`user_skin`、`user_skin_opt_0/1`，以及新主题选项 `user_theme_opt_5/6/7` 已补入全部 10 个翻译包；原“自定义配色”token 从索引 5 移到 8 并保留原译文。英文源由 `npm run locales:source` 重新生成并校验。
- **本机同步**：`wallpaper/index.html` + `wallpaper/assets/*` 共 13 个资源文件同步；WE 项目还必须合入新的 `project.json`（新增 `skin` 属性、主题选项与本地化）才能看到新下拉项。合并脚本保留 WE 的 `schemecolor`、`preview.jpg`、`workshopid` 等自管字段并自动生成备份。

## 8. 数据诚实、性能与隐私

- 主题不新增任何采集：不读取剪贴板、浏览器历史或抓包；不改变 companion token、Origin 校验、net-probe 权限、NextTrace 检测或网络观测站的 DRY RUN 标记。
- 网络结果/线路质量/路由跳点在舰系下仍是原来的内存态数据；没有为“未来感”添加假控制台日志、假扫描或假状态。
- 无新增第三方依赖、字体、图片或外部请求；HUD 皮肤只增加一次作用域 CSS，仍走单一 rAF；Studio/AI 控制台不改变后端数据面。
- AI 控制台主题仅本地展示；选择器在窄屏隐藏但默认值仍生效。

## 9. 测试与验证

- **unit（Node）**：96 项通过；新增 [`tests/unit/shipboard.test.ts`](../tests/unit/shipboard.test.ts) 5 项，覆盖三舰系唯一性、对比度阈值、配置/WE 映射往返、WE 标签与 14 语言区域、HUD/Studio 作用域与 AI 控制台 token 镜像一致性。`tests/unit/typography.test.ts` 同时检查两份新的 SHIPBOARD 样式表。
- **主 E2E（Node legacy 与已安装 Rust release 各一轮）**：21/21 通过；第 21 步 `Shipboard themes: OXIDE / HARBOUR / DRIFT on HUD, observatory and Studio` 验证三舰系 HUD 切换、经典主题回归、网络观测站舰系（Rust dry-run 为 3 个 provider + DNS + 3 条质量采样；Node 如实锁定）、Studio 三舰系与 `ORBITAL` 切换、皮肤/舰系卡片驱动预览、以及截图 `33`–`37`。
- **AI E2E（Node 与 Rust 各一轮）**：2/2 通过；新增 AI 控制台默认 OXIDE、`HARBOUR/DRIFT/ORBITAL` 切换与 localStorage 持久化断言，并保存 `ai-10/11` 截图。
- **AI Bridge 测试**：37/37；**Rust**：132 单元 + 1 wire + 3 native，15 项 live ignored；Rust release 6,405,120 bytes，`clt-backend 2.3.0`。
- 完整命令、时间与最终构建文件见 [07 · 验证报告](07-verification.md)。

## 10. 边界与后续

- SHIPBOARD 是视觉主题家族，不是影视作品素材包；对外发布请只使用本仓库生成的原创资源与本说明中的设计语言，不要加入受版权保护的作品标识或截图。
- 三套舰系的识别色/状态色是当前校准值；后续调整必须同步 `src/shared/shipboard.ts`、AI 控制台 CSS 镜像与对比度/一致性单测。
- HUD 默认仍是经典 `orbital` + `silver`，以保护既有用户与截图约定；要体验舰系，请选择 `SHIPBOARD` 皮肤并选一套舰系（Preset Studio 的舰系卡片一键完成）。
- Studio 与 AI 控制台顶栏主题是彼此独立的本地偏好；如果未来要共享同一偏好，需要在两者之间建立显式的本地设置文件，而不是复用 HUD 的 WE 属性。
