# 02 · 自定义配置 Schema

> **v2.1.0 说明：** 新增槽位源类型 `core` / `cpuRank` 及对应可选字段 `coreIndex`（1–64，core 时必需）与 `processRank`（1–40，cpuRank 时必需），并新增 WE 槽位包 `realtime64`；既有字段不重命名、不删除。Schema 由 `scripts/generate-schema.ts` 生成，旧配置缺省字段仍有效。默认原生 Rust 后台与安装方式见 [09](09-rust-backend-migration.md)。
>
> **v2.2.0 说明：** 网络观测站通过 `clt-hud` control 通道提供，不新增 WE 属性、Schema 字段或持久化 HudConfig 字段；NextTrace 为可选外挂，详情见 [10](10-network-observatory.md)。

> **v2.3.0 说明：** `appearance` 新增 `skin: "orbital" | "shipboard"`（缺省回退 `orbital`）；`theme` 枚举新增 `oxide` / `harbour` / `drift`，对应 SHIPBOARD 三套舰系。WE 新增 `skin` 组合框并扩展 `theme` 选项；Schema、默认值、映射与三端皮肤说明见 [11](11-shipboard-theme.md)。旧配置没有 `skin` 时继续按 ORBITAL 处理。

机器可读 Schema：[`schema/hud-config.schema.json`](../schema/hud-config.schema.json)（JSON Schema 2020-12，由 `scripts/generate-schema.ts` 生成，`npm run schema` 可重新生成）。
运行时校验器：[`src/shared/config.ts`](../src/shared/config.ts)；默认值/预设：[`src/shared/defaults.ts`](../src/shared/defaults.ts)；Studio 预设：[`src/studio/presets.ts`](../src/studio/presets.ts)。

## 1. 顶层结构

```jsonc
{
  "$schema": "https://clt-orbital.local/schema/hud-config.schema.json",
  "version": 1,
  "meta": { "name": "CLT // ORBITAL — Live HUD", "description": "…", "updatedAt": "2026-12-29T00:00:00.000Z" },
  "appearance": { },
  "slots": [ ],
  "privacy": { },
  "triggers": [ ],
  "quietHours": { },
  "aggregator": { },
  "companion": { }
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `$schema` | string（可选） | 仅用于编辑器提示；导出时省略。 |
| `version` | `1` | 配置格式版本；迁移入口。 |
| `meta.name / description / updatedAt` | string | 预设名称（≤80）、描述（≤240）、ISO 时间。不参与运行时行为。 |
| `appearance` | object | 视觉、动效、模块开关（见 §2）。 |
| `slots` | array（1–96） | 槽位绑定数组；运行时只显示前 `appearance.ring.slotCount` 个，其余保留为隐藏槽位。 |
| `privacy` | object | 脱敏/黑名单策略（§4）。 |
| `triggers` | array（≤64） | 触发器列表（§5）。 |
| `quietHours` | object | 免打扰时段（§6）。 |
| `aggregator` | object | 事件窗口/UI 节流/Ring Buffer（§6）。 |
| `companion` | object | WebSocket 伴侣连接设置（§7）。 |

导入校验规则（`validateConfig` / `parseConfigText`）：

- 允许**部分对象**——缺省字段与默认配置深合并；未知顶层键产生 warning 而非崩溃；完全无法识别的对象（没有任何已知顶层字段）会被拒绝。
- 数字必须落在范围；`slotCount`/`windowSec` 等必须为整数；颜色必须 `#RRGGBB`；枚举不得越界。
- 槽位 `id` 需匹配 `^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$` 且唯一；`flowTarget` 指向不存在/自身时自动回退到 `core`；非法正则在导入时报错。
- 触发器 id 唯一；`when` 为 metric 或 event；`then.pulse/elevate` 0–1；时长为 0–600000 ms；`alert` 为 `none/info/notice/warning/critical`。
- 未知嵌套字段被忽略（`validateConfig` 仅组装白名单字段）。

导出：

- `configToJson()`：稳定 2 空格缩进 JSON，省略 `$schema`。
- `configToYaml()`：`yaml` 库序列化，供离线迁移/审阅；导入 JSON/YAML 共用 `parseConfigText()`。
- Studio 自动保存为 `localStorage['cltOrbitalStudio.v1.workspace']`，备份为 `…v1.backups`（最多 8 条）；WE 侧栏则保存属性值本身。

## 2. `appearance`

| 字段 | 类型/范围 | 默认 | 说明 |
|---|---|---|---|
| `theme` | `silver｜frost｜gold｜ember｜violet｜custom` | `silver` | 非 custom 时 `colors` 使用对应色板；custom 时使用显式颜色。 |
| `architecture` | `orbital｜command｜bento｜sidecar｜cinema｜cockpit｜zenith｜twinrack｜spine｜monolith｜fiber` | `orbital` | 界面架构主题：从根本上重排主舞台、六个面板和顶部/底部栏，与配色、字体、动效独立。`fiber`（11 纤维光场）还启用独立的纤维渲染分支与抽屉因果追踪。WE 对应属性 `layout_theme`，旧配置缺省回退 `orbital`。 |
| `colors.primary / accent / alert` | `#RRGGBB` | `#edf1f5 / #9bcfeb / #ff6b57` | 主银白、强调辉光、告警色。 |
| `fonts.display` | `Rajdhani｜Orbitron` | `Rajdhani` | 标题/数字拉丁字体（本地 woff2）；中文回退系统字体。 |
| `fonts.mono` | `JetBrains Mono｜Share Tech Mono` | `JetBrains Mono` | 等宽/微标签字体。 |
| `fonts.scale` | 0.75–1.35 | 1 | DOM rem 基准与 Canvas 标签字号缩放；任何已声明字号的实际渲染值都不低于 12px（WE 侧栏滑块范围 0.8–1.25）。 |
| `ring.scale` | 0.72–1.1 | 1 | 圆环直径比例；有视口上限防止标签被裁切。 |
| `ring.offsetX / offsetY` | -0.12–0.12 | 0 | 圆心相对视口的偏移比例（受边距钳制）。 |
| `ring.rotationSpeed` | 0–2.5 | 0.35 | 度/秒；决定条形码矩阵/槽位/标签/帧随时间的旋转。 |
| `ring.rotationDirection` | `cw｜ccw` | `ccw` | 顺时针/逆时针；同时影响汇聚光丝旋向。 |
| `ring.slotCount` | 12–64 整数 | 24 | 可见扇区数量。 |
| `ring.matrixDensity` | 0.5–2.5 | 1 | 条形码每扇区条数/粗细（0.6–2.2 在 WE 属性中暴露）。 |
| `ring.filamentDensity` | 0.25–2 | 1 | 光丝粒子数量/亮度（0.25–2）；同时影响树突侧枝长度、节点/末端光晕与自发信号间隔（密度越高越活跃）。低于 0.55 时每槽只保留 1 个突触节点。 |
| `ring.showLabels` | bool | true | 是否绘制外环标签。 |
| `material.frost` | 0–1 | 0.55 | 面板磨砂/半透明：越低面板越通透，越高越不透明并略增 backdrop blur（仅作用于静态背景上的侧栏面板；抽屉保持不透明避免对动态内容做模糊）。 |
| `material.scanlines / grain / vignette` | 0–1 | 0.16 / 0.06 / 0.65 | 扫描线/颗粒纹理/暗角强度。 |
| `motion.level` | `full｜calm｜static` | `full` | 全动态/克制（最多 2 粒子、树突侧枝从简、神经信号并发上限降低约 35%、自发间隔约为 1.75 倍）/静态省电（15FPS、仅变化时重绘、神经冲动与核心反馈冻结）。 |
| `motion.performanceTier` | `quality｜balanced｜eco` | `balanced` | FPS 附加封顶：∞ / 60 / 30；同时调整条码、粒子、突触节点与树突预算。神经冲动并发上限为 quality 36 / balanced 28 / eco 14，节点每槽为 3 / 2 / 1（64 槽或 calm 每槽最多 2）；eco/低密度缩短光晕步长。 |
| `motion.audioReactivity` | 0–2 | 1 | 0 关闭音频律动；1 默认；>1 放大音频对光环/光丝/粒子的影响。 |
| `modules.leftRail / rightRail` | bool | true | 整栏显示开关。 |
| `modules.processes / network / events / media` | bool | true | 对应面板/模块开关（受所属栏约束）。 |
| `modules.clock / footer` | bool | true | 核心时钟（关闭后显示徽标）与底部状态条。 |

配色主题色板（`src/shared/defaults.ts`；只影响颜色，不改变界面结构）：

| 主题 | primary | accent | alert |
|---|---|---|---|
| silver 银白 | `#edf1f5` | `#9bcfeb` | `#ff6b57` |
| frost 霜蓝 | `#e8f4ff` | `#63c9ff` | `#ff6d7f` |
| gold 曜金 | `#f4ead2` | `#e5bd70` | `#ff7c58` |
| ember 余烬 | `#f3ede8` | `#ff9964` | `#ff4d4d` |
| violet 星紫 | `#efeaff` | `#b49cff` | `#ff6d9b` |

> 自定义主题建议选择明亮 `primary`（银白系）；过暗的 primary 会同时压暗所有以主色绘制的线条与文字。

### 2.1 界面架构主题（`src/shared/architecture.ts`）

`architecture` 与 `theme` 正交：任何架构都可搭配任意配色、字体、槽位包和动效档。运行时在 `.clt-root` 上输出 `data-arch="<id>"`，`src/styles/runtime.css` 用 11 组网格模板重新组织 `.hud-stage` 与 `.clt-panel`。桌面横屏且 `≥1700×900` 时启用；更窄、矮或竖屏时自动回退到原本的左右栏堆叠布局，保证 12px 字号与内容可达。模块开关仍有效：若只启用单侧栏或关闭全部侧栏，对应架构的复杂网格会回退为当前屏型的默认布局。

| id | 名称 | 结构构思 |
|---|---|---|
| `orbital` | 01 轨道中枢 / ORBITAL CORE | 默认均衡三栏：左遥测、中央圆环、右网络/信号/媒体。 |
| `command` | 02 舰桥指挥 / COMMAND DECK | 左侧全高指挥席；主舞台在右上；网络/信号/媒体组成右下横向控制坞。 |
| `bento` | 03 矩阵舱室 / BENTO OPS | 主舞台占左上 2×2 大格；遥测横跨右上，流程/宿主在中右，网络/信号/媒体在底部拼块。 |
| `sidecar` | 04 侧舷仪阵 / SIDECAR MATRIX | 主舞台独占左侧；六个面板在右侧排成 2×3 仪表阵。 |
| `cinema` | 05 幕场影院 / CINEMA STAGE | 上部宽幅主幕；六个仪器面板压缩成底部六联控制坞。 |
| `cockpit` | 06 舱盖全息 / COCKPIT VEIL | HUD 主舞台铺满全幅并叠加雷达网格；左右半透明控制席悬浮在两侧。 |
| `zenith` | 07 天穹天桥 / ZENITH ARRAY | 顶部三联、中间横向全景舞台、底部三联；浅面板使用紧凑规则。 |
| `twinrack` | 08 双列机架 / TWIN RACKS | 中央通高门户舞台；左右各三块横向面板机架，顶部遥测/网络横跨两块。 |
| `spine` | 09 脊线终端 / SPINE TERMINAL | 顶部栏变成左侧竖向指挥脊：品牌、DND/隐蔽与链路状态纵向排列；主界面与底部条移入右列。 |
| `monolith` | 10 黑碑终端 / MONOLITH | 左侧 3×2 密集面板墙；右侧为通高、通风式的黑碑核心门户。 |
| `fiber` | 11 纤维光场 / FIBER FIELD | 圆环舞台放大、两侧收窄为玻璃仪舱；仅此选项启用纤维束/珠链底图、事件径向脉冲和抽屉因果追踪。 |

浅面板中的次要行会按架构让位（例如 `zenith` 的遥测快捷 chips、宿主最后两格、端口行和部分信号行隐藏；`twinrack` 在 1080p 高度的相似收敛；`fiber` 在 1080p 高度隐藏端口行、常规高度只显示四条信号行），但每个面板标题、关键数值、核心时钟与所有抽屉/检查器入口都保留。E2E 在 2560×1440 与 1920×1080 下检查 11 套架构的六面板可见、内容不溢出、核心在屏内、几何签名互不相同，并验证 `spine` 架构的 DND 按钮仍可点击。`fiber` 的视觉模式/因果追踪只在其激活时存在，切换回 `orbital` 后关闭。配置 Schema 只增加 `architecture` 枚举的 `fiber` 值，默认仍是 `orbital`；WE `layout_theme` 同步增加 `11 · FIBER FIELD` 选项，不新增/重命名属性。

## 3. `slots[]` 槽位绑定

```json
{
  "id": "im",
  "label": "即时消息",
  "short": "IM",
  "enabled": true,
  "sourceType": "bucket",
  "bucket": "im",
  "group": "signal",
  "keywords": ["微信", "WeChat"],
  "regex": "^(?!.*广告).*",
  "flowTarget": "core",
  "colorOverride": "auto"
}
```

| 字段 | 必填 | 约束 | 说明 |
|---|---|---|---|
| `id` | ✓ | 唯一，≤40 字符 | 扇区身份；重排时随对象移动；触发器/流向通过它引用。 |
| `label / short` | ✓ | label 1–24；short 1–8 | 外环标签文字与短标签。 |
| `enabled` | ✓ | bool | 关闭后不绘制条码/标签、不计未读、不响应脉冲。 |
| `sourceType` | ✓ | `metric｜bucket｜process｜core｜cpuRank` | 遥测指标 / 事件桶 / 指定进程实时 CPU / 第 N 个逻辑处理器负载 / 第 N 名 CPU 实时进程。 |
| `metric` | metric 时必需 | 17 个指标见 §3.1 | 绑定指标。 |
| `bucket` | bucket 时必需 | `notification, im, mail, calendar, clipboard, task, download, build, security, media, system, reserve` | 事件来源桶。`system` 显示规则告警；`reserve` 是空白预留通道。 |
| `processName` | process 时必需 | 1–80 字符 | 与进程名（去 `.exe`、忽略大小写）匹配；读取该进程实时 CPU%。 |
| `coreIndex` | core 时必需 | 整数 1–64 | 读取 `metrics.cpuCoreLoads[coreIndex-1]`；只接受 `source=live` 快照，否则显示 `--`。 |
| `processRank` | cpuRank 时必需 | 整数 1–40 | 读取当前真实快照中按 CPU 降序的第 N 个进程；只接受 `source=live` 快照，否则显示 `--`。 |
| `group` | ✓ | 1–24 字符 | 自由分组（compute/memory/storage/network/signal/work/ambient/system 等），用于槽位整理与扇区图着色。 |
| `keywords` | ✓（可空） | ≤24 项 | bucket 槽位：事件 `app + title + body` 命中任一关键词（忽略大小写）才计入。应用名/IM 归类的核心。 |
| `regex` | ✓（可空） | ≤256，需合法 | bucket 槽位：与 `keywords` **同时生效**（AND）；不区分大小写。 |
| `flowTarget` | ✓ | `core` 或另一可见槽位 id | 光丝主链路；扇区脉冲会从该槽位发出神经冲动，沿此链路到达目标槽位后最多继续级联 2 跳，最终抵达 `core`；hover 时关联光丝/节点/树突高亮。 |
| `colorOverride` | ✓ | `auto｜primary｜accent｜alert` | 条码/活动弧/标签/光丝的颜色角色；`auto` 时根据活动度/加权/告警自动选色。 |

内置槽位包：

- `telemetry`（默认，24）：CPU/GPU/内存/磁盘/上下行/温度/进程/端口/延迟 → 通知、IM、邮件、剪贴板、日程、任务、下载、构建、媒体、安全、电量、抖动、在线、规则。
- `signal`（24）：事件信号优先排列，前 10 位为通知→IM→邮件→安全→日程→任务→下载→构建→剪贴板→媒体。
- `minimal`（12）：CPU/GPU/内存/磁盘/上下行/延迟/通知/IM/邮件/剪贴板/媒体。
- `realtime64`（64，严格无模拟）：14 个系统指标（CPU、GPU、VRAM、内存、磁盘容量、磁盘读、磁盘写、下行、上行、延迟、抖动、进程数、端口数、在线时间）+ 16 个逐核负载（`coreIndex` 1–16）+ 34 个 CPU 排名进程（`processRank` 1–34）。64 个槽位的 id、标签、短标签和 `slotSourceIdentity` 全部唯一。选择该包强制 `appearance.ring.slotCount=64` 与 `companion.fallbackSimulation=false`，忽略 `slot_count` / `simulation_fallback`；`slots_json` 仍可覆盖绑定，但不足 64 个会补 `reserve` 通道且继续保持严格无模拟。离线时全部槽位显示 `--` 且不生成模拟事件。
- 超出定义数量时 `ensureSlotCapacity` 追加 `{ id:"aux-NN", label:"AUX NN", sourceType:"bucket", bucket:"reserve", short:"AUX" }`，保证唯一。

应用/流程归类的典型拖拽来源（Studio 信号源库）：

| 拖入卡片 | 绑定结果 |
|---|---|
| 微信 / 飞书 / Slack | `bucket=im`, `keywords=["微信","WeChat"]` 等 |
| Outlook | `bucket=mail`, `keywords=["Outlook","邮件","Mail"]` |
| CI Pipeline | `bucket=build`, `keywords=["CI Pipeline"]` |
| 日历 / 安全告警 | `bucket=calendar` 或 `security` + 对应关键词 |
| `Code.exe` 等进程 | `sourceType=process`, `processName="Code.exe"` |
| 任一遥测指标 | `sourceType=metric`, `metric="cpu.load"` 等 |
| 逻辑核心卡片（64 个） | `sourceType=core`, `coreIndex=1..64` |
| CPU 排名卡片（40 个） | `sourceType=cpuRank`, `processRank=1..40` |

### 3.1 指标键

`cpu.load`、`cpu.temp`、`gpu.load`、`gpu.temp`、`gpu.mem`、`mem.usedPct`、`disk.usedPct`、`disk.read`、`disk.write`、`net.down`、`net.up`、`net.latency`、`net.jitter`、`battery.level`、`proc.count`、`ports.count`、`system.uptime`。

单位/格式化规则见 `src/shared/metrics.ts`；传感器不可用的温度显示 `--`，不会伪造数值。

## 4. `privacy`

| 字段 | 取值 | 默认 | 行为 |
|---|---|---|---|
| `maskNotifications` | `full｜partial｜masked` | `partial` | 消息类桶（通知/IM/邮件/日程/剪贴板）展示策略。`partial` = 模式脱敏（邮箱/手机/卡号/长 token/密码赋值）+ 标题 38 字/正文 66 字截断。`masked` = 标题改「来自 App 的新动态」、正文固定提示。系统规则/媒体桶不套用内容隐藏。 |
| `maskClipboard` | bool | true | 剪贴板事件始终变成「剪贴板 · URL/CODE/TEXT/EMAIL/NUMBER + 首 8…尾 6」的摘要；即使 `maskNotifications=full` 也生效。 |
| `maskAccount` | bool | true | 隐藏主机名（前 2 字符+圆点）、账号（首字符+三点）、IP（前两段+圆点）；同时作用于隐私预览与主界面。 |
| `blurSensitive` | bool | true | 信息流中已脱敏的剪贴板正文以轻量 CSS blur 显示，悬停临时清晰；不用于原始未脱敏消息。 |
| `blacklistApps` | string[] ≤64 | `["1Password","KeePassXC","Bitwarden"]` | 入库前丢弃；归一化规则见 §5.1；末尾 `*` 表示前缀匹配；修改时清除已缓存对应事件。 |
| `redactKeywords` | string[] ≤64 | `[]` | 展示前在所有非隐藏事件（含系统/媒体事件）中把关键词替换为 `•••`，大小写不敏感；影响标题/正文/复制文本。 |

运行时隐蔽模式（`stealth`，点击圆环核心或顶栏 STEALTH）不是配置字段，而是每显示器的运行时状态；开启后所有消息类内容按 `masked` + 隐藏处理，复制同样只得到隐藏占位，关键指标读数不受影响。

## 5. `triggers[]`

```json
{
  "id": "rule-cpu",
  "name": "处理器负载越限",
  "enabled": true,
  "when": { "type": "metric", "metric": "cpu.load", "op": "gt", "value": 85, "forMs": 1200 },
  "target": "auto",
  "then": { "pulse": 0.85, "elevate": 0.55, "holdMs": 6000, "pinMs": 6000, "alert": "warning" },
  "cooldownMs": 15000
}
```

```json
{
  "id": "rule-keywords",
  "name": "关键告警关键词",
  "enabled": true,
  "when": { "type": "event", "field": "text", "op": "contains", "value": "宕机, 紧急, 失败, Critical, Outage" },
  "target": "auto",
  "then": { "pulse": 1, "elevate": 0.8, "holdMs": 6000, "pinMs": 9000, "alert": "critical" },
  "cooldownMs": 3500
}
```

**`when`（metric）**

| 字段 | 说明 |
|---|---|
| `metric` | 17 个指标键之一 |
| `op` | `gt / gte / lt / lte` |
| `value` | 阈值（同指标单位） |
| `forMs` | 需连续满足的毫秒数；条件中断即重置计时。 |

**`when`（event）**

| 字段 | 说明 |
|---|---|
| `field` | `text`（app+title+body）/ `app` / `title` / `body` / `bucket` |
| `op` | `contains` / `equals` / `regex` |
| `value` | `contains` 用逗号/顿号/换行分隔多个关键词，**任一命中**（忽略大小写）；`equals` 忽略大小写；`regex` 为 JS 正则（忽略大小写）。 |
| `bucket`（可选） | 先限定事件桶。 |

**动作 `then`**

| 字段 | 范围 | 说明 |
|---|---|---|
| `pulse` | 0–1 | 扇区条码/脉冲环/光丝彗尾的瞬时增亮强度，并决定神经冲动强度；`≥0.78` 的强脉冲会追加一个延迟回声。扇区自身的 `pulseStartedAt` 是触发源，正常事件无需额外配置。 |
| `elevate` | 0–1 | 持续加权亮度/线宽/粒子速度（在 `holdMs` 内平滑达到）。 |
| `holdMs` | 0–600000 | 加权/高亮的保持时间；指标规则也用它决定临时告警高亮时长（至少 3000ms）。 |
| `pinMs` | 0–600000 | 事件/规则告警在信息流中置顶的时间。 |
| `alert` | `none/info/notice/warning/critical` | 告警级别。`critical` **穿透免打扰与静音槽位**；指标规则的 warning/notice 在 DND 下被抑制且不生成系统告警事件。 |

`target`：`auto`（metric 匹配绑定该指标的槽位；event 匹配所有命中槽位）或明确槽位 id（即使未命中也会在槽位抽屉中通过 `slotId` 关联）。`cooldownMs` 0–3600000。

WE 侧栏默认用阈值属性（`rule_cpu_*`、`rule_gpu_*`、`rule_latency_*`、`rule_keywords`）生成 4 条内置规则；`rules_json` 非空且合法时**完全替换**它们（包括空数组 `[]` 可关闭全部触发规则）。无效 `rules_json` 会回退到内置规则并弹出 toast。

### 5.1 应用黑名单匹配规则

```text
normalize(x) = trim(x).toLowerCase().remove(/\.exe$/i).remove(/[\s_-]+/g)
命中 = normalize(app) == normalize(entry)  或  entry 以 * 结尾且 normalize(app).startsWith(normalize(entry去掉*))
```

例：`1password` 命中 `1Password`；`wechat` 命中 `WeChat.exe`；`WeChat*` 命中 `WeChat Work`；`WeChat` 不命中 `WeChat Work`。

## 6. `quietHours` 与 `aggregator`

| 字段 | 类型/范围 | 默认 | 说明 |
|---|---|---|---|
| `quietHours.enabled` | bool | false | 启用计划免打扰。 |
| `quietHours.start / end` | `HH:MM`（00:00–23:59） | `23:00` / `07:00` | 支持跨午夜（start > end）；start == end 视为未启用该时段；运行中等于 end 即结束。 |
| `aggregator.windowSec` | 2–30 整数 | 5 | 事件滑动窗口；影响槽位事件率与活动度目标。 |
| `aggregator.uiThrottleMs` | 100–2000 整数 | 250 | 结构/列表 UI 快照的最小间隔；事件/鼠标/时钟等即时操作仍可触发即时快照。连续数值、表计、媒体进度与示波器由独立显示层逐帧平滑（静态档吸附），不等待此节流。 |
| `aggregator.ringSizePerSlot` | 16–512 整数 | 96 | 每事件桶环形缓冲上限；全局最近队列上限 640。 |
| `aggregator.criticalFloor` | bool（当前恒为 true） | true | 关键告警保底开关；WE 映射强制 true，Studio 亦固定。 |

免打扰（计划时段或顶栏手动 DND 任一有效）会抑制非关键事件脉冲/加权/置顶、非关键指标规则视觉动作与系统告警事件；不隐藏遥测数据本身与阈值 intrinsic alert。`critical` 始终穿透。

## 7. `companion`

| 字段 | 类型/范围 | 默认 | 说明 |
|---|---|---|---|
| `enabled` | bool | false | 是否连接本地伴侣（`ws://127.0.0.1:<port>`）。WE 默认关闭，避免无意义重连。 |
| `port` | 1024–65535 整数 | 17890 | 仅回环地址；WE 属性中为文本输入，非法值回退 17890 并 warning。 |
| `token` | string ≤128 | `""` | 可选共享令牌；非空时以 `?token=…` 附加，伴侣用 `--token` 校验（不一致以 1008 关闭）。 |
| `fallbackSimulation` | bool | true | 伴侣离线时是否用模拟遥测驱动；false 时显示 `offline` 占位。关闭它不影响模拟事件流（事件流仍标注模拟）。 |

> **v1.9.0、v1.10.0 与 v1.11.0 均不增加 HudConfig 字段或 WE 属性。** v1.11.0 只在 AI Bridge/本地控制台内增加 DeepSeek 官方 ASR（`/v1/tools/asr`）的云端语音识别路径，沿用现有 `sttEngine`/`sttProvider`/`sttModel`/`sttLanguage` 字段与既有 DeepSeek Key；不改变壁纸预设、Schema、WE 属性或默认本机识别，音频仅在显式选择云端识别后上传。v1.10.0 只在已有 `layout_theme` 属性的选项列表中追加 `fiber`（11 纤维光场），对应 `appearance.architecture` 的新枚举值、专属 CSS/渲染分支与抽屉追踪；它不产生新的持久化字段，默认仍是 `orbital`，旧配置缺少/不识别 architecture 时继续回退 `orbital`。v1.9.0 的托盘宿主、日志目录/轮转、遥测阈值告警与 Windows 事件日志新记录都由伴侣侧实现，复用现有 `security` 事件桶和 `origin:"companion"` 来源字段；事件开关是命令行参数（`--local-events`），不是持久化壁纸配置。v1.8.0 的启动检查、单回合设置快照、语音试听/回退诊断、临时文件校验与云端转写错误提示保持不变。AI Bridge 由伴侣命令行 `--ai-bridge` 启用，默认监听 `companion.port + 1`（`--ai-port` 可覆盖），实际端口通过伴侣 `hello.data.aiPort` 告知壁纸；是否连接由运行时能力字段决定。桌面助手由 `--assistant` 启用，语音播报/只读桌面状态与 v1.7.0 的朗读音色 `voice`、回答语气 `persona`、识别方式 `sttEngine`/`sttProvider`/`sttModel`/`sttLanguage` 都保存在 `ai-config.json` 的 `assistant` 对象中，不属于壁纸预设；默认神经朗读需要联网且云端识别只在上传模式开启后发送录音，但均不经过壁纸。HUD 顶栏 AI 按钮只在本机语音 helper 就绪后出现，是否显示 ON 由 WebSocket 短状态决定。厂商 API Key、Base URL 与模型缓存同样只保存在本机用户目录（或环境变量），绝不通过 `HudConfig` 导入导出。详见 [08-ai-bridge.md](08-ai-bridge.md)。

## 8. Studio 预设与 WE 侧栏的映射

`src/shared/weSuggest.ts` 的 `configToWeSuggestions(config)` 将完整配置转为**每一侧栏属性的建议值**；`mapWeProperties(configToWeSuggestions(config))` 可还原所有映射字段（单测覆盖默认配置、4 个 Studio 预设和自定义主题/槽位/触发器）。对应关系：

| 配置 | WE 属性（`general.properties` key） |
|---|---|
| `appearance.theme / colors` | `theme`；custom 时 `primary_color / accent_color / alert_color`（空格分隔 0–1） |
| `appearance.architecture` | `layout_theme`（11 选 1；与 `theme` 正交） |
| `appearance.fonts` | `font_display / font_mono / font_scale` |
| `appearance.ring` | `ring_scale / ring_offset_x / ring_offset_y / rotation_speed / rotation_direction / slot_count / matrix_density / filament_density / show_slot_labels` |
| `appearance.material` | `material_scanlines / material_grain / material_vignette / material_frost` |
| `appearance.motion` | `motion_level / performance_tier / audio_reactivity` |
| `appearance.modules` | `show_left_rail / show_processes / show_right_rail / show_network / show_events / show_media / show_clock / show_footer` |
| `slots` + `slotCount` | `slot_preset` + `slot_count`；自定义 JSON 用 `slots_json`（优先级最高） |
| `privacy` | `mask_notifications / mask_clipboard / mask_account / blur_sensitive / blacklist_apps / redact_keywords` |
| `triggers` / `quietHours` | 内置阈值：`rule_*`；自定义：`rules_json`；`quiet_hours_enabled/start/end` |
| `aggregator` | `event_window / ui_throttle_ms / ring_buffer_size`（`criticalFloor` 恒为 true） |
| `companion` | `companion_enabled / companion_port / companion_token / simulation_fallback` |

WE 没有“粘贴全部属性”的接口：请把建议值作为参考逐项填入，或直接把 `slots_json` / `rules_json` 粘贴到对应高级属性。完整 JSON/YAML 文件是 Studio/本地备份/跨机迁移格式，不是 WE 侧栏输入格式。

## 9. 校验与测试

- 96 项单元测试覆盖：范围/类型/唯一性/流向回退、JSON/YAML 往返、全部预设符合 JSON Schema（Ajv 2020-12）、**64 路全实时矩阵（64 个唯一信号源、14+16+34 组成、Schema 的 coreIndex/processRank 边界、强制 64 槽/关闭模拟、协议清洗 `cpuCoreLoads`、Studio 完整预设）**、属性列表与本地化 token（107 个）、颜色往返 0–1↔Hex、WE 属性建议值往返、无效 JSON 降级、脱敏/黑名单（含进程路径账号段）、事件匹配、触发器时序/冷却、AudioAnalyzer 自动增益与衰减、**音乐→神经耦合（空间频段映射/音头触发/一次中继/持续电流/静音消退/静音扇区与 static 冻结/音频与事件计数隔离）**、协议清洗钳制（含进程路径/启动时间与网络字段上下限）、Simulator 场景、神经冲动调度（级联/核心命中/双脉冲/静态清空与恢复/自发信号静音过滤/分级预算/AI 视觉冲动不污染事件计数）、11 套界面架构枚举/Schema/配置往返与 WE `layout_theme` 映射、AMD Ryzen Master 温度输出解析、媒体控制 helper 白名单 dry-run、Windows 通知 helper 自测（仅通知桶、文本清理与长度边界）、Windows 事件日志 helper 自测（security 桶与合成事件）、真实遥测健康阈值监控（持续采样/锁存/冷却/间隙重置/忽略模拟快照）、伴侣 local-events 能力与 security 事件转发、托盘启动器 ASCII/语法与 03 启动方式静态检查、进程控制 helper 的 PID/名称/保护校验 dry-run、网络探测 helper 回环 Ping 指标、链路质量评分与速率格式、伴侣默认不启用 `process-controls`/`net-probes` 且无 token 时拒绝启用、遥测平滑完整性/帧率无关/静态吸附/空传感器/进程与端口归属、轨迹预热窗口、媒体进度、AiClient 握手/状态清洗/暂停断连/重连、版本单一来源/锁文件同步/显示接线、**12 语言映射/键完整/占位符一致/翻译比例/模拟事件/WE 14 区域块与支持链接**，以及全部样式表 `font-size` 的 12px 下限。AI 适配器/Bridge 的 37 项独立测试见 [08](08-ai-bridge.md)。
- E2E 额外验证了每个属性组实时生效、无效 `slots_json`/`rules_json` 的安全降级与 toast（不弹原生对话框）、原生 WE API 路径（无 shim）的监听注册/暂停零 rAF；`fiber` 还验证了玻璃面板样式、渲染缓存数量、真实事件脉冲计数、抽屉追踪、规则条件匹配高亮，以及切回 `orbital` 后追踪/纤维分支关闭。它不覆盖真实 WE 编辑器中的最终像素观感或长时帧率。
