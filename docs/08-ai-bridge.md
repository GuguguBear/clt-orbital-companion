# 08 · 本地 AI Bridge 与多厂商 API 接入

> **v2.0.0 默认实现更新：** 本文描述的 AI 控制台网页、HTTP API、`clt-ai` WS、24 家厂商、配置/缓存格式与助手字段继续有效；默认 03 已改用原生 Rust AI Bridge（`rust/clt-backend` 内），Node `ai/bridge.mjs` 与 PowerShell 语音 helper 仅作为手动回退/对照保留。原生实现的模块、测试与已知差异见 [09](09-rust-backend-migration.md) 与 [rust/README.md](../rust/README.md)。

> **v2.3.0 主题更新：** AI 控制台新增原创 SHIPBOARD 舰载终端外观：默认 **OXIDE**，顶栏「界面」选择器可切换 OXIDE / HARBOUR / DRIFT / 经典 ORBITAL，选择保存在本地 `clt.ai.skin`（≤760px 自动收起）。主题仅是控制台展示层，不修改 provider、密钥、模型、聊天记录或 `/api/*` / WS 协议；镜像令牌与共享源的一致性由 `tests/unit/shipboard.test.ts` 校验。设计与令牌见 [11](11-shipboard-theme.md)。

> **v2.4.0 伴侣界面更新：** 默认 03 启动的 Rust 伴侣现在使用原创品牌图标、自动打开原生 **Companion Center**，并可从其中点击“打开 AI 控制台”或“复制共享令牌”。托盘单击/双击和右键 `Open Companion Center` 也可打开控制中心；旧的 `Open AI Console`、`Copy Shared Token`、`Open Logs Folder`、`Restart Companion`、`Quit CLT Companion` 菜单保留。AI Bridge 网页控制台、API、密钥与模型行为不变；窗口细节和权限边界见 [12](12-companion-ui.md)。本节下方 2.1 已按默认 Rust 入口更新，legacy Node/PowerShell 的说明保留作回退对照。

> **v2.5.0 单进程/单托盘更新：** 默认 Rust 伴侣只在唯一的 `clt-backend.exe` 进程内运行 AI Bridge 与桌面语音（服务线程内的 Tokio runtime）；任务管理器只有一个进程，`重启服务` 保持 PID 不变。AI 语音使用 `start_embedded()`：不再注册第二枚 AI 语音托盘图标，也没有 `Talk to AI`/`Quit CLT assistant voice` 菜单；`Ctrl+Alt+Space`、HUD 的 AI OFF/ON 按钮和 AI 控制台的语音设置/试听仍然可用。下文 §1 和语音 helper 章节中有关 Node 进程、PowerShell helper 与托盘语音菜单的具体描述属于 legacy 回退；默认 Rust AI 控制台、API、密钥、模型与隐私边界不变。单进程架构见 [12](12-companion-ui.md)。

> **v2.6.0 入口更新：** 正式入口改为**直接双击独立 GUI exe / 桌面 `CLT ORBITAL` 快捷方式**（无参数即完整 Companion；`03` 仅兼容）。双击启动后 `--ai-bridge --assistant` 由完整功能入口自动启用，AI Bridge 仍只监听 `127.0.0.1:17891` 并需要共享 token；发布版是 Windows GUI 子系统，但 `--version`/`--help`/`--once` 与手动服务模式仍可在终端/管道中使用。安装器写入 `project-root.txt` 并创建快捷方式，AI 配置/缓存位置（`%APPDATA%\CLT-ORBITAL\`）与 24 家厂商、协议、密钥与隐私边界均不变。启动入口细节见 [12](12-companion-ui.md)。

> **v3.0.0 动作/自动化更新：** AI 控制台新增动作中心（`#actions`）与 `/api/actions`、`/api/actions/run`、`/api/actions/reload`（沿用回环 + Origin + 共享 token）。交互动作必须通过原生 Windows 确认框（默认“否”）；动作定义固定，应用/脚本 allowlist 与自动规则只能手动编辑 `%APPDATA%\CLT-ORBITAL\actions.json`，API/AI 不可新增白名单或启用规则。`/api/chat` 在模型厂商调用前先匹配严格本地命令（如“静音”“把音量调到 35”“打开记事本”“锁定电脑”），匹配后由 Rust 动作引擎确认/执行，结果以 NDJSON `delta`/`done`（`provider=local`, `model=actions`）返回；未匹配文本才发给语言模型，**模型没有系统动作工具/执行权限**。语音转录后也走同一路径；云端 STT 设置仍按识别设置决定是否上传临时录音。`GET /api/actions` 在未启用动作的启动模式下返回 `enabled:false`；legacy Node Bridge 对该路径返回 `{ok:true, enabled:false, unsupported:true}`，让控制台明确显示不支持而不产生浏览器 404 错误，也不会伪造动作能力。动作、规则、命令与安全边界见 [13](13-native-actions.md)。AI 厂商、密钥、模型、聊天流与 HUD 数据面不变。

> 面向：想通过桌面 HUD 使用多个 AI 厂商、同时不希望把 API Key、遥测或通知正文交给壁纸页面或创意工坊内容的用户与开发者。
>
> 对应代码：[`ai/`](../ai/)（[providers.mjs](../ai/providers.mjs)、[bridge.mjs](../ai/bridge.mjs)、[assistant.mjs](../ai/assistant.mjs)、[assistantVoice.mjs](../ai/assistantVoice.mjs)、[assistant-voice.ps1](../ai/assistant-voice.ps1)、[vendored msedge-tts](../ai/vendor/msedge-tts/)、[standalone.mjs](../ai/standalone.mjs)、[admin.html](../ai/admin.html)、[admin.css](../ai/admin.css)、[admin.js](../ai/admin.js)）；壁纸侧：[`src/runtime/aiClient.ts`](../src/runtime/aiClient.ts)、[`src/runtime/HudEngine.ts`](../src/runtime/HudEngine.ts)、[`src/runtime/components/TopBar.tsx`](../src/runtime/components/TopBar.tsx)、[`src/runtime/components/HudStage.tsx`](../src/runtime/components/HudStage.tsx)、[`src/renderer/HudRenderer.ts`](../src/renderer/HudRenderer.ts)、[`src/renderer/neural.ts`](../src/renderer/neural.ts)。

## 1. 总览

AI 接入由四个部分组成：

1. **AI Bridge（本机回环服务能力）**：默认由 Rust 伴侣的服务线程在同一个 `clt-backend.exe` 进程内托管（带 `--ai-bridge`），监听 `127.0.0.1:17891`；legacy Node 回退由 `companion/server.mjs` 同进程托管。它负责保存/读取厂商密钥、请求厂商模型列表、代理流式对话、维护当前厂商与模型，并把「HUD 所需的短状态」通过独立 WebSocket 发出。
2. **AI 控制台（本机网页，`http://127.0.0.1:17891/`）**：读取厂商/模型列表、保存密钥与 Base URL、选择当前模型、发起文本或浏览器语音对话，并配置桌面 AI 助手的语音播报、只读桌面状态、朗读音色/回答语气、语音识别方式与语音会话。所有静态资源由 AI Bridge 自己托管，无外部 CDN、无远程/在线字体、无内联脚本；与 HUD 同源的本地字体随 Bridge 从同源路径提供。
3. **HUD 视觉反馈（壁纸/浏览器预览）**：壁纸只在 `companion hello` 暴露 `ai-bridge` 能力时，通过另一个回环 WebSocket 订阅 AI 状态（`idle / listening / thinking / answering / speaking / done / error`），不接触 API Key，也不主动请求厂商；桌面语音运行时就绪后，HUD 顶栏还会多一个 AI 按钮，通过同一已认证 WebSocket 发出开始/取消语音回合的短命令。
4. **桌面 AI 助手（可选，Windows）**：AI Bridge 带 `--assistant` 启动时，默认 Rust 在同一进程内运行语音 runtime：全局 `Ctrl+Alt+Space` / HUD AI 按钮触发、一次性的识别（默认 Windows 本机，可选 OpenAI 兼容云端转写）与朗读（默认 Microsoft Edge 神经中文音色，可切回本机 Windows 音色），**没有独立语音托盘图标**。legacy Node 回退才额外托管隐藏的 Windows PowerShell 语音 helper（含自己的托盘与 `Talk to AI` 菜单）。它是桌面驻留的 **push-to-talk 入口**，不自建模型、不做工具/函数调用；识别文本复用控制台当前厂商/模型，属于同一套密钥与回环安全边界。

```
厂商模型/对话 API  ▲ (用户配置密钥后，仅 AI Bridge 发起)
                   │
          [本机 AI Bridge 127.0.0.1:17891]
            ├─ HTTP/WS：控制台、/api/*、/ws（共享 token）
            ├─ 配置/模型缓存：%APPDATA%\CLT-ORBITAL\*.json
            ├─ 与服务线程同进程（默认 Rust）或 companion Node 同进程（legacy）
            └─ 可选桌面语音（--assistant）
                   ├─ 默认 Rust：Ctrl+Alt+Space / HUD AI → 同进程 voice runtime（无独立托盘）
                   ├─ legacy Node：assistant-voice.ps1 托盘/热键 → 一次性 listen/record 子进程
                   ├─ 可选 cloud STT：临时 WAV → 所选厂商 /audio/transcriptions
                   └─ 默认 Edge 神经语音（临时 MP3，失败回退）或本机 SAPI 朗读（可关闭）
                   │ companion hello: capability=ai-bridge, aiPort=17891
                   ▼
            [壁纸 HUD] 仅接收短状态 + AI 按钮 → 字幕浮层 / 光环 / 神经视觉反馈
```

### 1.1 为什么不在壁纸里直接调用厂商 API

- 壁纸是放在创意工坊、Studio 预览、浏览器 `file://` 中运行的页面。把 API Key 写进壁纸设置或脚本，会把它暴露给页面源码、预设、截图、浏览器存储和任何能读取壁纸配置的人。
- AI Bridge 只在回环地址监听，密钥只存在本机用户目录或环境变量；浏览器侧最多拿到 `provider/model/phase` 和一问一答的短字幕。壁纸无法反向读取 Bridge 的密钥。
- Wallpaper Engine 的属性列表没有为 AI 新增任何字段；没有 Bridge 能力时，壁纸的 AI 状态保持空闲、不显示 AI 浮层，也不会反复尝试联网。

## 2. 启动与控制台访问

### 2.1 一键启动

双击项目根目录的 [`03-启动完整功能伴侣.cmd`](../03-启动完整功能伴侣.cmd)（或可选的 [`03-启动完整功能伴侣-托盘.vbs`](../03-启动完整功能伴侣-托盘.vbs)），在 UAC 中允许。该启动器会：

- 以已安装的 Rust 伴侣（`%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe --tray`）在**同一个进程**内启动服务线程（不再有 `--parent-pid` 子进程），**不保留常驻 CMD 窗口**；宿主仍以管理员权限运行。v2.5.0 起只有一个 `clt-backend.exe`、一枚品牌托盘图标，并自动显示原生 Companion Center；
- 启用遥测、CPU 温度读取尝试、通知、本地阈值/事件日志、媒体控制、进程控制、网络诊断、AI Bridge 和桌面 AI 助手语音；
- 读取/生成仓库根目录的 `.clt-process-token`，可在 Companion Center 点击“复制共享令牌”，或从右键 `CLT Companion` 托盘菜单的 `Copy Shared Token` 复制；
- Companion Center 与托盘菜单都提供打开 AI 控制台（`http://127.0.0.1:17891/`）、打开日志、重启与退出；托盘保留 `Open AI Console`、`Open Logs Folder`、`Restart Companion`、`Quit CLT Companion` 等旧项，并新增 `Open Companion Center`。日志在 `%LOCALAPPDATA%\CLT-ORBITAL\logs\`，宿主每次启动时轮转；同一次运行内的服务重启追加到当前日志。桌面语音入口仍是 `Ctrl+Alt+Space` / HUD AI 按钮；默认 Rust 伴侣没有独立语音托盘，语音窗口在就绪前不会打开麦克风，只有按下热键或点击 HUD AI 按钮后才会采集一句话（legacy Node 回退另有 `Talk to AI` 托盘项）。

首次打开控制台时输入从 Companion Center 或托盘复制的同一 token。token 仅保存在当前标签页的 `sessionStorage`，不会写入 `localStorage`；如果使用 `?token=...` 打开，脚本读完立即用 `history.replaceState` 从地址栏移除。

### 2.2 手动启动（部分功能）

```powershell
# 基础遥测 + AI Bridge（不启用 UAC、通知、进程控制）
npm run companion -- --ai-bridge --token "use-a-long-random-token"

# 自定义 AI 端口（壁纸通过 hello.aiPort 得到实际端口，不需要改配置）
npm run companion -- --ai-bridge --ai-port 17892 --token "use-a-long-random-token"

# 同时启用桌面 AI 助手（Windows：全局热键、托盘、本机/可选云端识别与神经朗读）
npm run companion -- --ai-bridge --assistant --token "use-a-long-random-token"

# 仅启动 AI Bridge 控制台（不采集遥测；HUD 同步仍需带 --ai-bridge 的伴侣）
npm run ai -- --token "use-a-long-random-token"
```

- `--ai-bridge` 需要非空 `--token`。缺少 token 时只在日志中报告 `AI bridge disabled`，遥测服务继续运行，`hello.capabilities` 不会包含 `ai-bridge`。
- `--ai-port` 必须是 1024–65535，且不能等于伴侣 `--port`；默认是 `companion.port + 1`。如果 AI 端口被占用，错误只影响 AI Bridge，遥测继续，日志会提示换端口。
- `npm run ai` 未提供 token 时，如果仓库根目录已有 `.clt-process-token`，会读取它；否则提示先用 `03` 生成 token 或显式传 `--token`。独立模式的 `--data-dir <dir>` 可覆盖数据目录。
- 独立模式同样接受 `--assistant`，但没有 companion 遥测快照：只读上下文只会包含当前时间与 `unavailable`，HUD 同步仍需通过带 `--ai-bridge` 的伴侣连接。手动运行伴侣时，桌面语音必须同时带 `--ai-bridge` 与 `--assistant`；旧伴侣进程不会热加载新版本，需要先从旧 `CLT Companion` 托盘菜单退出。默认朗读会首次使用时联网调用微软 Edge 神经语音；默认本地识别不上传音频，只有显式切换为云端转写才会发送录音。
- `companion --once` 模式不启动 AI Bridge。

### 2.3 访问控制

- AI Bridge 固定绑定 `127.0.0.1`，不开放局域网/公网。
- HTTP 控制台页面本身不含密钥；所有 `/api/*` 请求都必须带 `X-CLT-AI-Token` 或 `Authorization: Bearer <token>`。
- HUD WebSocket 路径为 `/ws?token=<token>`（浏览器 WebSocket 无法自定义请求头，所以使用查询参数）。token 比较使用哈希后的定时安全比较。
- 所有 API/WS 会拒绝非回环网页来源（允许无 Origin 的非浏览器本地客户端、`null`/`file://` 以及 loopback 的 http/https 来源，但都必须同时持有 token）。
- 控制台响应带 CSP（`default-src 'self'`、`script-src 'self'`、`style-src 'self'`、`font-src 'self'`、禁止内联脚本、`frame-ancestors 'none'` 等）、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`。字体只能通过 `/assets/fonts/<精确文件名>` 白名单路由加载，路由只映射 `ai/assets/fonts/` 中 7 个 WOFF2，不接受任意路径。
- 请求体上限 512 KiB；对话最多 24 条消息、单条最多 12,000 字符、总计最多 60,000 字符；厂商生成的助手文本最多保留 32,000 字符，HUD 字幕上限更低（用户 1,600 / 助手 6,000 / 错误 360 字符）。桌面语音助手使用同一厂商/模型与认证边界：Bridge 内存会话最多 12 条消息 / 24,000 字符，识别文本最多 4,000 字符；它不能任意调用本机 API 或结束进程。云端转写仅接受本机 helper 生成的临时 WAV（≤4 MiB，最长约 14 秒录音，请求 60 s 超时），不会把音频交给壁纸或浏览器；朗读提示文本在语音清理后最多 1,200 字符。
- 错误文本在返回前脱敏（移除当前密钥、`Bearer ...`、`sk-...` 等模式）。

## 3. 支持的厂商与协议

内置 24 个入口。**模型列表与文本对话的主路径**分别是：OpenAI 兼容的 `GET /models` + `POST /chat/completions`（SSE）；Anthropic Messages 的 `GET /models`（分页）+ `POST /messages`（SSE）；Gemini 的 `GET /models`（按 `generateContent` 过滤 + 分页）+ `:streamGenerateContent?alt=sse`；Ollama 的 `GET /api/tags` + `POST /api/chat`（NDJSON）；阿里百炼通过 `/api/v1/models` 列出模型、通过 OpenAI 兼容路径对话。所有列表都只以厂商实际返回为准。

| 入口 ID | 名称 | 区域 | 默认 Base URL | 对话/列表协议 | 识别的环境变量（Key） |
|---|---|---|---|---|---|
| `openai` | OpenAI | Global | `https://api.openai.com/v1` | OpenAI-compatible | `OPENAI_API_KEY` |
| `anthropic` | Anthropic Claude | Global | `https://api.anthropic.com/v1` | Anthropic Messages | `ANTHROPIC_API_KEY` |
| `google` | Google Gemini | Global | `https://generativelanguage.googleapis.com/v1beta` | Gemini | `GEMINI_API_KEY`, `GOOGLE_API_KEY` |
| `xai` | xAI Grok | Global | `https://api.x.ai/v1` | OpenAI-compatible | `XAI_API_KEY` |
| `cohere` | Cohere | Global | `https://api.cohere.ai/compatibility/v1` | OpenAI-compatible（Compatibility API） | `COHERE_API_KEY` |
| `cerebras` | Cerebras | Global | `https://api.cerebras.ai/v1` | OpenAI-compatible | `CEREBRAS_API_KEY` |
| `nvidia` | NVIDIA NIM | Global | `https://integrate.api.nvidia.com/v1` | OpenAI-compatible | `NVIDIA_API_KEY`, `NVIDIA_NIM_API_KEY` |
| `deepseek` | DeepSeek | Global | `https://api.deepseek.com/v1` | OpenAI-compatible | `DEEPSEEK_API_KEY` |
| `mistral` | Mistral AI | Europe | `https://api.mistral.ai/v1` | OpenAI-compatible | `MISTRAL_API_KEY` |
| `groq` | Groq | Global | `https://api.groq.com/openai/v1` | OpenAI-compatible | `GROQ_API_KEY` |
| `openrouter` | OpenRouter | Global | `https://openrouter.ai/api/v1` | OpenAI-compatible | `OPENROUTER_API_KEY` |
| `together` | Together AI | Global | `https://api.together.xyz/v1` | OpenAI-compatible | `TOGETHER_API_KEY` |
| `siliconflow` | SiliconFlow (Global) | Global | `https://api.siliconflow.com/v1` | OpenAI-compatible | `SILICONFLOW_API_KEY` |
| `siliconflow-cn` | SiliconFlow (中国站) | China | `https://api.siliconflow.cn/v1` | OpenAI-compatible | `SILICONFLOW_CN_API_KEY` |
| `zhipu` | Zhipu BigModel / 智谱（中国站） | China | `https://open.bigmodel.cn/api/paas/v4` | OpenAI-compatible | `ZHIPU_API_KEY`, `ZHIPUAI_API_KEY` |
| `zhipu-global` | Z.ai / Zhipu (Global) | Global | `https://api.z.ai/api/paas/v4` | OpenAI-compatible | `ZAI_API_KEY` |
| `minimax` | MiniMax (Global) | Global | `https://api.minimax.io/v1` | OpenAI-compatible | `MINIMAX_API_KEY` |
| `minimax-cn` | MiniMax (中国站) | China | `https://api.minimaxi.com/v1` | OpenAI-compatible | `MINIMAX_CN_API_KEY` |
| `moonshot` | Moonshot Kimi (Global) | Global | `https://api.moonshot.ai/v1` | OpenAI-compatible | `MOONSHOT_API_KEY` |
| `moonshot-cn` | Moonshot Kimi (中国站) | China | `https://api.moonshot.cn/v1` | OpenAI-compatible | `MOONSHOT_CN_API_KEY` |
| `dashscope-cn` | 阿里百炼 Qwen（中国站） | China | `https://dashscope.aliyuncs.com/compatible-mode/v1` | OpenAI-compatible 对话 + `/api/v1/models` 列表 | `DASHSCOPE_API_KEY` |
| `dashscope-intl` | 阿里百炼 Qwen（国际站） | Singapore | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | OpenAI-compatible 对话 + `/api/v1/models` 列表 | `DASHSCOPE_INTL_API_KEY`, `DASHSCOPE_API_KEY` |
| `ollama` | Ollama（本机） | Local | `http://127.0.0.1:11434` | Ollama `/api/tags` + `/api/chat` | 无需 Key |
| `custom` | Custom OpenAI-compatible | Custom | 用户填写 | OpenAI-compatible | `CUSTOM_OPENAI_API_KEY`（可选） |

说明：

- 区域站点的账号与密钥通常不通用（Kimi 全球/中国、百炼中国/国际、SiliconFlow 全球/中国、智谱/Z.ai、MiniMax 全球/中国）。请在对应区域站点创建 Key；Base URL 可在控制台覆盖。
- `custom` 适合任何提供 `/models` 与 `/chat/completions` 的 OpenAI 兼容网关、自托管服务或公司内网代理；Base URL 必须填写。它允许无 Key（用于本地或无需鉴权的服务）。
- **没有原生协议适配**：Azure OpenAI 的 deployment/api-version 形式、AWS Bedrock（SigV4）、Google Vertex AI（OAuth/服务账号）、各厂 Java/Go 专属 SDK 等没有直接支持。若已有兼容 `/models` + `/chat/completions` 的网关，可走 `custom`；否则请使用厂商提供的 OpenAI 兼容入口或等待后续适配。
- 每个厂商的 `*_BASE_URL`（例如 `OPENAI_BASE_URL`）也受支持；可在[providers.mjs](../ai/providers.mjs)查看所有 `envBase` 名称。
- 文档/端点会随厂商变化；内置 URL 是编写时的官方兼容端点的默认值，真实可用性以厂商账户和 API 返回为准。

## 4. 模型列表自动更新

### 4.1 何时刷新

- **Bridge 启动时**：自动刷新所有「已配置」入口——保存了 Key 或环境变量中有 Key 的云厂商；Ollama（本地）；以及已填写 Base URL 的 Custom。没有 Key 的云厂商不会发请求。
- **保存 API Key 或 Base URL 后**：立即刷新该厂商。更换凭证/端点时会先清空该入口的旧模型列表，避免把旧账号的目录当成新账号的“当前可用”列表。
- **手动**：控制台的「刷新列表」刷新选定厂商；「刷新全部」刷新所有已配置入口。
- **定时**：默认每 6 小时自动刷新所有已配置入口；`CLT_AI_MODEL_REFRESH_MS` 可覆盖（最小 60 秒，最大 30 天；不合法则回退到 6 小时）。定时刷新在正在生成回答时会跳过当次，下一周期继续。
- **UI 更新**：控制台每 12 秒轮询一次（页面隐藏时暂停），以显示自动刷新带来的变化；刷新中的入口有状态标签。列表变化时已配置厂商的模型列表自动更新；正在编辑密钥/Base URL 的表单不会被轮询覆盖。

### 4.2 失败、缓存与排序

- 每个入口的模型缓存保存在 `ai-models.json` 的 `providers.<id>`：`models[]`、`updatedAt`、`lastAttemptAt`、`error`。
- 刷新失败（网络、401/429、权限、厂商 5xx）时**保留上次成功列表**，只在 UI/接口中显示脱敏后的错误；只有凭据/Base URL 主动变更才会清空旧列表。没有成功过时列表为空，不编造模型。
- 模型条目标准化为 `{ id, name, created, kind, contextLength }`。`created` 识别秒/毫秒时间戳；列表按 `created` 倒序，缺时间的条目不放在有时间的条目前面。`kind` 按模型名启发式归类为 `chat / embedding / audio / image / video / moderation`；只有 `chat` 可选作当前对话模型，其余仍显示并标注类型，但按钮禁用。
- 控制台的「最新」标签取厂商返回的带时间戳的文本模型中最新的那个；若厂商完全不提供时间戳，则不会给任何条目贴「最新」而只是按名称排序。
- **当前选择不会被普通刷新静默替换**。只有以下情况会自动选：首次没有任何当前选择；凭据/Base URL 改变后当前模型槽位被清空；或者有当前厂商但没有当前模型。自动选时优先有 Key 的云端入口，再选 Custom，再选本地 Ollama；若当前显式模型仍存在但已从目录消失，UI 会保留选择并在对话时报错，要求刷新/重新选择。
- 所有厂商列表请求只向对应厂商的模型 API 发起，不会把本地模型缓存上传到其他厂商。

## 5. 配置、密钥与本地存储

- 默认数据目录：`%APPDATA%\CLT-ORBITAL\`（即当前 Windows 用户的 Roaming AppData）。文件：
  - `ai-config.json`：`version:1`、`activeProvider`、`activeModel`、`providers.<id>.apiKey / baseUrl`，以及 `assistant` 对象。字段为（v1.7.0 起；v1.8.0、v1.9.0、v1.10.0 与 v1.11.0 未新增或改变持久化设置）`desktopContext`（默认 `false`）、`speech`（默认 `true`）、`voice`（默认 `edge:zh-CN-XiaoxiaoNeural`）、`persona`（默认 `warm`）、`sttEngine`（默认 `local`）、`sttProvider`（默认空 = 当前厂商）、`sttModel`（默认 `whisper-1`）、`sttLanguage`（默认 `auto`）。旧配置缺少新字段时逐项使用默认值；非法持久化值在加载时被忽略/修正，不会让 Bridge 启动失败。
  - `ai-models.json`：每个入口的模型缓存与错误。
- 覆盖数据目录：环境变量 `CLT_AI_DATA_DIR`（优先于 `%APPDATA%`，测试即以此隔离）；独立模式还支持 `--data-dir`。
- **密钥是明文 JSON**，由操作系统当前用户目录权限保护，**没有额外加密**。不要分享这两个文件；需要更强隔离时使用环境变量或专用低权限 Windows 账户。`03` 通过托盘宿主启动的 Node 仍以管理员令牌运行 AI Bridge，写入的仍是启动该任务的 Windows 用户 profile（因为进程环境中的 `APPDATA` 仍指向该用户）；数据目录权限应保持仅当前用户可读写。托盘化不改变权限边界。
- **优先级**：本机保存的 `apiKey` 优先于环境变量；删除本机保存的 Key 后会回退到仍存在的环境变量。Base URL：本机保存覆盖 > `envBase` > 官方默认（Custom 无默认）。
- 环境变量的值在 AI Bridge 启动或刷新时读取；Bridge 不会把环境变量 Key 复制到配置文件（除非你在界面里另存一份）。
- 对外 API/WS 只返回 `keySource`（`stored / env / none`）、`keyMask`（仅末尾少量字符）与 `storedKeyPresent`；不会返回完整 Key，也不会返回环境变量的值。Base URL 会以当前有效值返回（它通常不是秘密），但环境变量的值会以来源名标注。
- 控制台表单中 Key 输入始终为 `type=password`、`autocomplete=off`；保存后立即清空输入框并只显示来源/掩码。HTML 源码不包含 token 或 Key。
- 写配置/缓存采用「先写临时文件再重命名」的原子方式，并对并发刷新做串行化；损坏的 JSON 会复制为 `.corrupt-<timestamp>.bak` 后以空状态启动，不静默丢弃原文件内容。

## 6. 控制台使用

- 顶栏标题旁显示当前版本号（唯一来源为本项目 [package.json](../package.json)，与 `/api/status`、WS `hello` 中的 `version` 一致；本版为 `v2.3.0`）。每次用户可见更新都会递增版本，便于确认是否已刷新到新版本。
- **与 HUD 同源的视觉系统**：控制台现在与动态桌面使用同一套语法——近黑底（`#030506` 与面板深色渐变）、银白主墨（`#edf1f5`）、冰蓝强调（`#9bcfeb`）、琥珀提示（`#e6c07a`）和珊瑚告警（`#ff6b57`）；面板使用 1px 细线、方角、左上/右下角标与顶部发丝高光，而不再是圆角蓝色玻璃卡片。背景由同心轨道环、重复锥形刻度、机械条码弧、极慢旋转扫描弧、细网格、扫描线与暗角组成，统一放在可读内容之后；`prefers-reduced-motion` 下停止所有旋转与脉冲。
- **本地字体**：Rajdhani（界面与正文）、Orbitron（版本号、序号等机械标记）、JetBrains Mono（状态、模型 ID、时间与输入）均来自 [ai/assets/fonts/](../ai/assets/fonts/)，随 Bridge 同源提供并附 SIL OFL 许可证文件。字体不进入壁纸包，也不从 CDN/在线字体加载；所有 `@font-face` 都指向 `/assets/fonts/*.woff2`，由严格 CSP 的 `font-src 'self'` 约束。
- **排版与控件**：标题、厂商/模型列表、消息卡、输入框与操作按钮统一为细边、方角、紧凑大写索引与等宽状态读数；银色主按钮、描边次按钮、珊瑚危险按钮和高对比冰蓝聚焦边框构成固定层级。解锁门与侧栏底部继续提供两个自愿支持链接；对话气泡仍把厂商文本作为纯文本渲染，不引入 HTML/Markdown 执行面。
- 顶栏用本地轨道标志、版本号、loopback 状态与状态胶囊表达「本机 AI 通道」，并为 1440×960、1180、1080、760、390 宽视口保留三栏/两栏/单列回退；支持按钮、输入框、滚动区域与筛选控件在窄屏下重排。控制台自身 UI 仍以中文为主；AI 回答会遵循用户语言。
- 解锁门面板与侧栏底部提供自愿支持链接（Buy Me a Coffee / Ko-fi），它们只在新标签打开，不随控制台启动发起任何外部网络请求；壁纸本体与 WE 侧栏的多语言/支持链接见 [README 语言支持](../README.md#语言支持)。
- **桌面语音区（v1.6.0 起；v1.7.0 增加语音设置）**：对话区顶部固定显示 `DESKTOP VOICE` 状态，以及 `语音播报`、`只读桌面状态`、`语音设置`、`清空语音上下文` 控件。未启用桌面语音时状态为「未启用」并提示使用 03 完整功能启动器；启动中显示「启动中」，就绪后显示「语音待命」，并按实际阶段切换「正在聆听/思考中/正在播报/语音错误」。状态来自 `/api/providers` 与 `/api/assistant`，轮询刷新；未连接/未解锁时控件禁用，保存中短暂锁定，失败会回滚勾选并 toast。`语音设置` 展开后包含朗读音色、回答语气、语音识别（本机/云端）、识别语言、转写厂商、转写模型、`试听当前音色` 按钮与“最近朗读”状态；本地模式隐藏云端字段；面板内说明会提示神经语音/云端识别的数据边界、本机识别器/合成语音缺失、`msedge-tts` 依赖是否可用，以及“OpenAI 兼容协议不等于支持 `/audio/transcriptions`”。试听会实际发声，神经试听会把固定短句发给 Microsoft Edge 在线语音；它不进入聊天历史也不改变 HUD 阶段。详见 §6.4。

### 6.1 厂商与模型

- 左栏列出所有内置入口，可按名称/地区/说明过滤；圆点/标签区分当前、未配置、异常、使用环境变量、刷新中。
- 中栏显示所选厂商的说明、文档链接、区域、协议标签、Key 状态、Base URL 来源、最后更新/上次尝试时间与错误。模型列表支持搜索和「仅文本对话」过滤；最多一次渲染前 350 个筛选结果（同时显示总数），搜索覆盖完整列表。
- 点击可用的 chat 模型可将其设为当前；调用 `POST /api/active`。切换在对话生成期间会被拒绝，避免中途换模型。
- 厂商文档链接只允许 `https://` 并在新标签打开（`rel=noopener noreferrer`）。

### 6.2 流式文本对话

- 每次只能有一个对话流；再次发送会得到 409。对话由控制台把消息历史（非系统生成的 user/assistant 消息）发送到 `POST /api/chat`；最多取最近 24 条，单条 ≤ 12,000 字符，总长 ≤ 60,000 字符。
- Bridge 统一添加固定的桌面 HUD 系统提示（简洁、匹配用户语言、不声称能读取未提供的系统数据），然后按厂商协议转发。**不会**自动添加遥测、通知、剪贴板、屏幕、文件或隐藏上下文。只有桌面语音回合使用 `assistant: true` 的语音优先提示；当且仅当控制台勾选「只读桌面状态」时，该轮才会附带 §6.4 所述的本机只读白名单上下文。浏览器控制台的普通发送永远不带 `assistant` 标志，也不会附带遥测。
- 响应为 NDJSON（见 §9.3）：`start → delta* → done | error`。控制台逐行解析并用 `textContent` 显示，不解析 Markdown/HTML，不把厂商输出当 DOM。
- 错误时：在控制台显示脱敏错误，保留已收到的部分文本并标记未完成；HUD 进入 `error` 阶段。用户点击「停止生成」时调用 `/api/stop`，服务端中止上游请求并发送 `done(stopped:true)`，部分回答标为「已停止」且不进入后续上下文。
- 「新对话」清空当前消息历史并调用 `/api/presence` 回到 idle；不删除厂商侧的计费/日志记录。

### 6.3 浏览器语音（MVP）

- **语音输入**：如果浏览器支持 `SpeechRecognition`/`webkitSpeechRecognition`，点击「语音输入」开始聆听，再次点击取消。浏览器通常会在检测到停顿后结束；识别到的文本会填入输入框/自动发送。没有识别到语音、权限被拒绝、浏览器不支持时会给出提示并回退文本输入。
- **语音朗读**：勾选「朗读回答」后，完成的回答交给 `speechSynthesis` 朗读；完成后发送 `done`，失败则发送 `error`。可随时「停止朗读」。
- **重要边界**：浏览器语音识别可能将语音发送到浏览器厂商的在线服务（是否联网取决于浏览器/系统实现语言）；浏览器朗读使用浏览器/系统语音合成，可能需要本地语音包。浏览器控制台路径不提供离线 STT/TTS；可选桌面助手的本机识别走 Windows `System.Speech`，神经朗读走 Edge 在线服务（§6.4）。云端桌面识别会把一句临时 WAV 上传给所选 OpenAI 兼容厂商；浏览器控制台自身不录音，桌面音频临时文件由助手 helper 清理。
- 浏览器语音输入/朗读期间控制台标签页必须保持打开；全局快捷键、系统托盘和桌面识别/朗读仅用于可选桌面语音助手（`--assistant`，§6.4）。HUD 字幕是壁纸内浮层，不是系统级置顶窗；没有唤醒词或本地 Whisper 集成。默认桌面识别不上传音频，只有显式切换为云端识别后才上传；神经朗读只发送回答文本，无法联网时回退本机语音。
- 语音阶段通过 `/api/presence` 同步给 HUD；presence 不会在对话流正在思考/回答时覆盖它。朗读结束或语音错误会进入 done/error 并约 10 秒后回到 idle；listening/speaking 持续由浏览器回调驱动，停止朗读、取消聆听或正常关闭控制台标签页时发送 idle（浏览器异常崩溃时可能需要刷新壁纸或重启伴侣来清除该状态）。

### 6.4 桌面 AI 助手（v1.6.0 起；v1.7.0 音质与识别升级，v1.8.0 可靠性收尾；v1.11.0 增加 DeepSeek ASR，仅 Windows）

> **v2.5.0 默认 Rust 运行时：** 语音 runtime 与唯一的 `clt-backend.exe` 同进程，只注册隐藏的热键窗口线程（`Ctrl+Alt+Space`）；没有独立的 AI 语音托盘图标，也没有 `Talk to AI`/`Quit CLT assistant voice` 菜单。入口为 `Ctrl+Alt+Space` 或 HUD 的 AI OFF/ON 按钮，AI 控制台的设置与试听不变。本节下方关于隐藏 PowerShell `assistant-voice.ps1` helper、托盘、`Talk to AI` 与一次性 `listen`/`record`/`speak` 子进程的细节是 **legacy Node/PowerShell 回退**；默认 Rust 用同进程语音线程完成等价功能，同样只在触发后打开麦克风、不被监听。

- **定位与启用**：桌面助手是一个桌面驻留的 **push-to-talk** 入口，不是新的模型、Agent 框架或自动化执行器。它只在伴侣同时带 `--ai-bridge --assistant --token` 时工作（`03` 启动器自动带齐）；未启用时控制台 `DESKTOP VOICE` 显示「未启用」，HUD 不显示 AI 按钮。旧伴侣进程不会热加载新功能，升级后必须从旧 `CLT Companion` 托盘菜单退出再启动 03。`npm run ai -- --assistant` 可启动独立 Bridge 的语音 helper，但没有伴侣遥测快照，HUD 同步仍需 `--ai-bridge` 伴侣。
- **入口与一个回合**：全局 **`Ctrl+Alt+Space`**、AI 助手托盘菜单 **`Talk to AI`**（双击该托盘图标同样触发）或 HUD 顶栏 **AI OFF/ON** 按钮发起一次语音提问。Bridge 先让隐藏的热键 helper 注册热键/托盘；触发后按当前设置启动一次性采集：本机识别启动 `listen` 子进程（Windows `System.Speech` 听写，7 s 初始静音/14 s babble/约 1.2 s 结束静音）；云端识别启动 `record` 子进程（`winmm` 录成 PCM WAV，约 6.5 s 无声、开始说话后约 1.1 s 静音或总长 14 s 结束），再由 Bridge 上传到所选转写厂商。识别文本经内部回环 `POST /api/chat`（带 `assistant:true`）送到发送聊天请求时的当前厂商/模型，回答显示在 HUD 字幕；若 `语音播报` 开启，回答由触发时捕获的音色与语气朗读（默认 Edge 神经语音：临时 MP3 → PowerShell 播放；不可用则回退本机 `speak` 子进程）。聆听/上传中再次触发可取消（上传期间 HUD 仍保持 ON 并显示「思考中」）；朗读中触发会打断朗读并开始下一次聆听；语音回合思考/回答中再次触发会中止该回合并回到 `idle`（不会覆盖成错误）；浏览器控制台对话生成期间按钮禁用，热键也不会打断它（识别/上传期间 `/api/chat` 另外返回 409）。麦克风只在触发后打开，说完/取消/超时/出错即关闭；**没有唤醒词、常驻监听或持久录音**。只有云端识别模式会发送这一句音频，发送后删除临时 WAV。触发时还会固定该回合的音色、回答语气，以及已解析的转写厂商/模型/语言；录音或上传期间在控制台修改这些设置只影响下一回合。
- **与控制台的分工**：浏览器控制台仍是配置入口（厂商、Key、Base URL、模型、语音播报、只读桌面状态、语音设置、清空会话）与备用文本/浏览器语音对话入口。控制台 `DESKTOP VOICE` 区显示当前实际状态（未启用/启动中/语音待命/正在聆听/思考中/正在播报/语音不可用/语音错误）和展开式「语音设置」：朗读音色、回答语气、语音识别、识别语言、转写厂商、转写模型；当有效转写厂商为 DeepSeek 时，界面禁用识别语言与模型输入并显示自动检测/无需模型提示。这些控件通过需要 token 的 `POST /api/assistant/settings` 立即保存；保存期间禁用并在失败时回滚。`试听当前音色` 调用 `POST /api/assistant/test-speech`，使用固定短句按当前音色/语气播放，不写入对话历史也不改变 HUD 阶段；忙碌时返回 409。试听等待播放完成才返回，失败/超时分别返回 502/504；测试期间 `assistant.busy` 与 `testingSpeech` 为真。`语音播报` 默认为开，按 `voice` 播放（默认 Edge 神经语音，可选本机 Windows），与控制台 `朗读回答`（浏览器 `speechSynthesis`）和浏览器语音输入互不影响；`只读桌面状态` 默认为 **关**，只影响桌面语音回合，不影响浏览器对话；`清空语音上下文` 只清空桌面语音的内存会话，浏览器对话历史保留。重置在聆听/识别上传/思考/回答/播报/试听/浏览器对话流进行时返回 409，错误会以 toast 显示。
- **朗读音色与回答语气（v1.7.0）**：`voice` 可选 `windows` 或六个 Edge 神经中文音色：`zh-CN-XiaoxiaoNeural`（晓晓·温暖自然，默认）、`zh-CN-XiaoyiNeural`（晓伊·活泼明亮）、`zh-CN-YunxiNeural`（云希·阳光亲切）、`zh-CN-YunjianNeural`（云健·热情有力）、`zh-CN-YunyangNeural`（云扬·沉稳专业）、`zh-CN-YunxiaNeural`（云夏·少年灵动）。Edge 音色由随项目放置的 MIT 许可 `msedge-tts` 2.1.1 客户端调用 Microsoft Edge Read Aloud 神经语音合成，输出 24 kHz/96 kbps MP3，临时文件仅用于播放并在成功、取消或出错后删除；**需要互联网**，服务/客户端不可用或合成失败时自动回退本机 Windows SAPI 朗读（不会取消回答）。朗读只发送 `prepareAssistantSpeech` 清理后的回答文本（≤1,200 字符，已移除 Markdown/代码块/URL），不发送 system prompt、只读上下文、用户识别文本、浏览器历史、Key 或 token。`persona` 可选 `warm`（默认）/`natural`/`cheerful`/`calm`/`professional`：它加入桌面助手系统提示（更自然、有温度，避免播报腔/客服腔），并在 Edge 朗读时分别对应语速 -3%/0%/+5%/-7%/0%、音高 -1/0/+4/-2/0 Hz；本机 SAPI 音色不受语调参数影响。神经合成失败时本机回退会在伴侣日志记录警告，并进入 2 分钟冷却；冷却期内自动语音回合直接走本机，冷却结束后自动重试神经合成，手动“试听”通过 `bypassCooldown` 可立即重试。`/api/assistant` 暴露 `lastSpeech`（最近一次朗读的请求音色、实际引擎、是否回退、原因、是否成功/中断）与 `edgeTtsAvailable`（启动时探测 `msedge-tts` 是否可加载），控制台的“最近朗读”只展示这些有限状态，不暴露底层异常或任意文本。此能力仅影响桌面助手朗读，不改变浏览器控制台的「朗读回答」。
- **云端语音识别（v1.7.0 起；v1.11.0 增加 DeepSeek ASR，显式 opt-in）**：`sttEngine='local'`（默认）使用 Windows 语音识别器；`sttEngine='cloud'` 时，`sttProvider=''` 表示触发时解析并固定当时的当前厂商，否则是某个已配置厂商 id。转写能力由厂商定义决定：DeepSeek 的 `sttKind='deepseek'`，其他 `protocol='openai'` 厂商的默认 `sttKind='openai'`（是否支持以各厂商端点为准）；不支持的厂商会在保存和预检时报错。触发时在打开麦克风前先验证厂商、Key/Base URL 与所需参数，并把解析后的厂商、Key/Base URL、模型（如有）、语言和端点固定在待处理回合中；不满足时 HUD 直接显示错误，麦克风不会启动。
  - **DeepSeek**：向官方 `<baseUrl>/v1/tools/asr` 发送 multipart，只有 `file`（`speech.wav`，`audio/wav`）。默认 Base URL 为 `https://api.deepseek.com/v1`，最终请求 `https://api.deepseek.com/v1/tools/asr`。服务自动检测语种；`sttModel` 不参与请求、可以为空也不会要求用户填写，`sttLanguage` 被禁用/忽略。响应读取 `text`，使用现有 DeepSeek API Key/环境变量，不另存凭据。DeepSeek 文档限制 8 MiB / 120 s；本程序的录音器仍限制约 14 s、文件上限 4 MiB。参见 [DeepSeek ASR 官方文档](https://api-docs.deepseek.com/zh-cn/guides/asr/)。
  - **OpenAI 兼容厂商**：向 `<baseUrl>/audio/transcriptions` 发送 multipart：`file`（`speech.wav`，`audio/wav`）、`model`、可选 `language`。`sttModel` 默认 `whisper-1`，`sttLanguage` 为 `auto`/`zh`/`en`；使用现有 API Key（`Authorization: Bearer`）与 Base URL。模型非空是必需的；OpenAI 兼容协议不等于一定支持转写，400/404/405 时请更换厂商或模型。
  - **录音与错误**：录音优先 16 kHz 单声道 16-bit PCM WAV（16 kHz 不被设备接受时回退 44.1/48 kHz），默认约 6.5 s 未检测到语音、开始说话后约 1.1 s 静音或总长 14 s 自动结束；Bridge 在读取前用 `lstat` 拒绝符号链接、非普通文件、空文件与超过 4 MiB 的录音，读取后再校验大小与 RIFF/WAVE 头；上传超时 60 s。401/403 提示检查 Key/权限，404 提示端点/模型不存在（DeepSeek 会提示检查 Base URL），405 提示当前接口不受支持，408/504 提示识别超时，413 提示录音过大，429 提示请求频繁或额度不足，503/5xx 提示稍后重试，400/422 提示格式/字段/模型/语言；厂商错误经密钥脱敏并截断。上传成功后文本才进入助手回合；上传失败/取消/成功都会删除临时 WAV。录音路径由 Bridge 在操作系统临时目录生成（`clt-assistant-<uuid>.wav`）并只通过本机 helper 的 `-OutFile` 传入；Bridge 只使用并删除自己生成/校验的路径，忽略辅助程序上报的其他路径。HTTP API 不接受客户端上传音频。上传期间 `assistant.listening` 保持 true、HUD 阶段为 `thinking`、再次热键会中止上传并回到 `idle`；没有显式开启此模式时音频不会离开本机。
- **会话与记忆**：桌面语音的 user/assistant 历史只存在本进程内存中，最多 12 条消息、合计最多 24,000 字符；只保存已正常结束的完整/部分回合（部分文本为空则不入历史），重启 Bridge 即清空，不写磁盘。它**不读取、不写入**浏览器控制台的 `state.messages`，所以两边的上下文互不共享；要在浏览器里继续同一主题，请在控制台再说明。若希望换对话主题，点「清空语音上下文」或重启。
- **只读桌面上下文（显式 opt-in，默认关）**：`desktopContext` 关闭时，系统提示明确写明「本轮没有提供桌面上下文」，并禁止声称能读取系统遥测、通知、屏幕、剪贴板或文件。开启后，每次语音提问由本机 `buildDesktopAssistantContext` 生成最多 1,800 字符的只读块，字段白名单为：本地时间与 UTC 偏移；OS 版本、架构、核心/线程数、运行时间、采样来源与年龄；CPU/GPU 负载与温度；内存已用/总量/百分比、磁盘使用率、电池百分比、进程数量；网络模式、链路状态、协商速率、上下行速率、延迟、抖动、丢包、TCP 连接数、UDP 端点数量。**绝不包含**主机名、账户、IP/IPv4、网关、DNS、适配器名、路径、进程名、CPU/GPU 型号、通知内容、剪贴板、屏幕或文件内容。它是本地遥测快照的固定投影，不是函数调用或可自由查询的工具；快照不可用时会写明 unavailable 而不是编造读数。发送范围可审计：它只在该轮 `/api/chat` 的 system 消息中发送给您选定的厂商。
- **状态与安全边界**：桌面语音 helper 没有 API Key 或共享 token 的访问权，只通过 stdout JSON 行报告事件；它不对外监听端口，也不暴露任意系统命令接口。热键 helper 不打开麦克风；`listen`/`record`/`speak`/`playaudio` 是独立的一次性子进程。音频临时路径由 Bridge 生成并校验；启动时仅清理系统临时目录中超过 24 小时且名称符合 `clt-assistant-<uuid>.wav` 或 `clt-tts-*` 的本程序残留。HUD 只有握持 token 的 `clt-ai` WebSocket 可以发送 `assistant-command`（`toggle`/`stop`），这不涉及直接注入厂商文本或控制桌面；热键与托盘是本地用户操作。语音识别失败原因被映射为有限中文提示；云端转写的厂商错误在脱敏 API Key 后截断显示。Bridge verbose 日志不打印音频、识别文本或朗读文本。神经朗读会把回答文本发往 Microsoft Edge 在线服务，云端转写会把触发后的一句录音发往所选厂商；两者都需要用户主动触发且可通过设置切回本地/关闭。语音 helper 出错不会影响控制台文本对话、伴侣遥测或壁纸渲染。
- **就绪条件与能力**：`/api/assistant` 的 `voiceReady` 只在热键 helper 报告 `ready` 后为真（现在不再要求本机必须有语音识别器，因为云端识别和 Edge 神经朗读不依赖它）；同时 `hello.capabilities` 增加 `desktop-voice`。`recognizers`/`voices` 给出本机 `System.Speech` 识别器/合成语音数量，供控制台对本地方式显示缺失提示。`speech`、`desktopContext`、`voice`、`persona`、`sttEngine`、`sttProvider`、`sttModel`、`sttLanguage` 是持久化设置；`listening`/`speaking`/`busy`/`testingSpeech`/`historyMessages`、`sttReady`/`sttMessage`、`edgeTtsAvailable` 与 `lastSpeech` 是运行时派生值。`assistantActive` 仅在桌面语音的聆听（含云端上传）、思考/回答或播报中为真，普通控制台对话不会使其为真；HUD 顶栏按钮据此显示 ON/OFF。
- **已知边界**：桌面语音 helper 仅支持 Windows 10/11 + Windows PowerShell 5.1；本机识别需要已安装 `System.Speech` 识别语言包，本机朗读需要已安装 Windows 合成语音；缺失时 helper 仍可启动，控制台提示对应本地能力缺失，可改用云端识别或 Edge 神经音色。边缘朗读（Edge TTS）依赖联网和微软在线服务，属非官方 Read Aloud 接口，服务变化会导致合成失败并回退本机；云端转写支持 DeepSeek 官方 `/v1/tools/asr` 与提供 `/audio/transcriptions` 的 OpenAI 兼容厂商；不是所有 AI 厂商都提供转写，模型/接口可用性以厂商为准。本版没有内置现代本地语音识别模型（如 Whisper/SenseVoice）或离线神经 TTS、没有本机 SAPI 音色选择器（Edge 音色可选）、没有音频设备选择器；不是系统级置顶悬浮窗；不能控制电脑、结束进程或访问文件/通知/剪贴板。人工验收与系统设置检查见 [03 §9 第15步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 与 [04 §2.6](04-companion-daemon.md#26-桌面-ai-助手语音可选仅-windows)。

## 7. HUD 同步与视觉反馈

### 7.1 能力通告与客户端

- 只有 AI Bridge 成功启动后，companion `hello.data` 才包含 `capabilities: [..., 'ai-bridge']` 与 `aiPort`（实际监听端口）。HUD 的 `CompanionClient` 校验 `aiPort` 为 1024–65535 的整数，或退回 `companion_port + 1`。
- `HudEngine` 只在 `companion_enabled`、伴侣 WebSocket 处于 linked、当前 hello 含 `ai-bridge`、共享 token 非空时配置 `AiClient` 连接 `ws://127.0.0.1:<aiPort>/ws?token=<token>`。
- AI 客户端重连由壁纸唯一的 rAF tick 驱动（1.5s 起、指数退避到 30s），不新增 `setInterval`/`requestAnimationFrame`；`pause()` 时和伴侣客户端一起断开，恢复/重新 hello 后重连。伴侣断开、换端口、换 token 或关闭 AI 能力时，AI 客户端立即禁用并清空 HUD AI 状态。桌面语音 helper 就绪/失效时，Bridge 会向已连接 HUD 重新广播 `hello`（能力更新）和 `state`。
- 状态帧是 `{protocol:'clt-ai',v:1,type:'state',ts,data:{phase,provider,model,userText,assistantText,error,assistantAvailable,assistantActive}}`。`assistantAvailable` 表示可选 Windows 桌面语音 helper 就绪；`assistantActive` 只在桌面语音聆听/思考/回答/播报时为真（普通控制台对话不点亮它）。客户端只接受该协议/版本和合法 phase，并再次截断字符串/清理控制字符；其他帧忽略。连接/状态变化只让 `HudEngine` 标记 dirty，UI 快照仍按既有节流更新（phase/连接变化立即），不增加 React/事件循环负担。顶栏 AI 按钮仅在 `connected && assistantAvailable` 时出现，显示 ON 当且仅当 `assistantActive`；控制台浏览器对话生成中（非桌面回合）按钮禁用，点击不会误触发或覆盖控制台回答。
- HUD WebSocket 入站除 ping 外新增 `{protocol:'clt-ai',v:1,type:'assistant-command',action:'toggle'|'stop'}`：客户端只能在已完成 token 握手的连接上发送，Bridge 将 `toggle` 映射到与热键相同的语音回合控制、`stop` 取消当前聆听/朗读/语音回合（不会中断控制台发起的对话）。未知 action 被忽略；不带 token 的升级在握手阶段即被拒绝。

### 7.2 阶段语义

| phase | 触发 | HUD 显示 |
|---|---|---|
| `idle` | 完成/错误后约 10 秒、控制台新对话、presence idle、桌面语音取消/回合中止 | 隐藏 `.hud-ai`，无 AI 光环；桌面语音 ON→OFF |
| `listening` | 浏览器语音输入开始（`/api/presence`），或桌面助手热键/托盘/HUD AI 按钮开始一次聆听 | 「正在聆听」+ 等待提示、脉动点/刻度光环；桌面语音活动时顶栏 AI ON |
| `thinking` | `/api/chat` 开始、尚无 delta（控制台或桌面语音） | 「正在思考」+ 等待提示；神经向核心注入视觉冲动 |
| `answering` | 首个厂商 delta 到达 | 「正在回答」+ 流式字幕（≤6,000 字符）；核心光环与神经冲动 |
| `speaking` | 浏览器朗读开始（presence），或桌面语音的 Windows 朗读开始 | 「正在播报」+ 字幕；对应光环/波形；桌面语音活动时顶栏 AI ON |
| `done` | 流完成或停止；朗读结束或桌面语音回合被取消并清理 | 「回答完成」+ 回答文本；约 10 秒后 idle |
| `error` | 厂商/网络错误、语音权限/识别/朗读错误、桌面语音未就绪或模型未配置 | 红色「发生错误」+ 脱敏错误；约 10 秒后 idle |

- HUD 字幕 `.hud-ai` 绝对定位在舞台底部中央，`pointer-events:none`，不阻挡 WE 扇区/核心交互。所有可见字体（阶段、来源/模型、用户提示、回答、错误）实际字号不低于 12px；回答最多显示三行，错误最多两行，用户文本单行省略。
- 桌面语音与浏览器语音共用阶段表，但顶栏 AI 按钮只看 `assistantActive`（桌面语音回合），因此用控制台文本/浏览器语音对话时按钮保持 OFF，不会让人误以为麦克风已打开；控制台对话处于思考/回答阶段时按钮禁用，点击/热键不会覆盖或中断该回答。桌面语音不可用时按钮根本不渲染。HUD 仍不新增 WE 属性、rAF 或定时器。
- `stealth` 模式下隐藏用户/助手/错误文本，只保留阶段和“对话内容已隐藏（隐私模式）”占位；这优先于显示。
- `motion_level=static` 时 `.hud-ai.is-still` 关闭 CSS 动画，Canvas 不向神经池注入新冲动、也不因 AI 状态持续重绘（状态变化触发一次按需绘制）；`eco`/`calm` 档降低 AI 视觉冲动节奏。
- `stealth` 不会自动停止厂家的远程日志/账单，也不会撤回已经发送的对话；它只改变壁纸显示。

### 7.3 Canvas 视觉

- `HudRenderer` 在 core 与标签之间绘制 AI 光环：聆听刻度、思考旋转弧/点、回答快速多弧、播报波形、完成固定弧、错误破碎红色弧；外加基于预渲染径向 sprite 的 `lighter` 混合光点。全部复用颜色 ramp/离屏 sprite，无 `shadowBlur`/滤镜/逐帧对象分配。
- 思考/回答/聆听/播报期间，`advanceAiNeural` 向 `NeuralNetwork.injectAi` 注入视觉冲动。这些冲动标记为 `ambient=true`，复用既有 pool、流能量、到达闪光和核心日冕反馈；**不增加** `spawnedEvents` / `eventPropagations` / `eventCoreHits` 或通知/规则语义，有独立诊断计数 `spawnedAi`。默认倾向于选择终止于核心的已启用链路，且跳过静音扇区。
- `motion_level=static` 冻结冲动；`sleep()` 在切到静态时清空活动冲动；`spawnedAi` 随 `configure()`/重建 UI 重置，属视觉诊断而非数据指标。
- 既有的 11 套界面架构（含 v1.10.0 的 `fiber` 纤维光场）不新增槽位或 AI 配置属性；AI 浮层位于舞台内，核心/环几何、`slotCount`、rAF 数量、性能档/eco 限制不变。新主题只改了环/抽屉的视觉与规则追踪展示，不改变 AI 权限、消息内容或只读上下文白名单。

## 8. AI Bridge 协议摘要

### 8.1 HUD WebSocket（`/ws`）

握手只接受路径 `/ws`、允许来源及 token。连接后服务端依次发送：

```json
{"protocol":"clt-ai","v":1,"type":"hello","ts":0,"data":{"server":"clt-ai-bridge","version":"2.3.0","capabilities":["chat","models","voice-browser","desktop-voice"],"activeProvider":"openai","activeModel":"gpt-...","providerName":"OpenAI"}}
{"protocol":"clt-ai","v":1,"type":"state","ts":0,"data":{"phase":"idle","provider":"openai","model":"gpt-...","userText":"","assistantText":"","error":"","assistantAvailable":true,"assistantActive":false}}
```

示例中的 `desktop-voice` 只在 `--assistant` helper 就绪时出现；未启用/未就绪时能力列表只有前三项，`assistantAvailable` 为 `false`。状态变化会广播 `state`；`/api/active` 成功后会广播新的 `hello` 与 `state`；语音 helper 就绪/失效时也会重发两者。服务端每 30 秒 ping/pong；客户端可发送 `{protocol:'clt-ai',type:'ping'}` 收到 `pong`，或发送 `{"protocol":"clt-ai","v":1,"type":"assistant-command","action":"toggle"}`（`stop` 同理）控制桌面语音。慢客户端通过 `bufferedAmount` 跳过发送保护；不发送厂商密钥或完整聊天历史之外的任何配置。

### 8.2 HTTP API（全部需要 token）

| 方法与路径 | 作用 |
|---|---|
| `GET /`、`/admin.html`、`/admin.css`、`/admin.js` | 本地控制台静态文件；无外部资源 |
| `GET /assets/fonts/:name` | 仅列出 7 个本地 WOFF2 字体（Rajdhani、Orbitron Medium、JetBrains Mono）；`font/woff2`、`font-src 'self'`、`no-store` |
| `GET /api/status` | 当前阶段、active 厂商/模型、是否 busy、刷新周期、`capabilities` 与 `assistant` 摘要 |
| `GET /api/providers` | 脱敏后的全部厂商状态、模型缓存、错误、来源、更新/尝试时间、active 选择，以及 `assistant` 摘要 |
| `GET /api/assistant` | `{ok, assistant:{enabled,voiceReady,hotkey,hotkeyRegistered,culture,recognizers,voices,listening,speaking,testingSpeech,busy,desktopContext,speech,voice,persona,sttEngine,sttProvider,sttModel,sttLanguage,sttReady,sttMessage,edgeTtsAvailable,lastSpeech,historyMessages,error}}` |
| `POST /api/assistant/settings` | `{speech?, desktopContext?}` 布尔；`voice` 白名单；`persona` 白名单；`sttEngine` 为 `local|cloud`；`sttProvider` 为空或 OpenAI 兼容厂商 id；`sttModel` 为 1–120 字符；`sttLanguage` 为 `auto|zh|en`。至少一项，全部通过后持久化并返回更新后的 `assistant` 摘要；`sttReady`/`sttMessage` 即时反映当前预检结果 |
| `POST /api/assistant/reset` | 清空桌面语音内存会话；语音聆听/录音上传/回合/朗读/试听或浏览器对话流进行中返回 409 |
| `POST /api/assistant/test-speech` | 用固定短句按当前音色/语气试听，不写入对话历史或 HUD 阶段；等待播放完成后返回 `{ok,assistant}`，失败返回 502、超时 504、忙碌/未就绪返回 409 |
| `POST /api/providers/:id` | `{apiKey}`/`{clearKey:true}`/`{baseUrl}`/`{clearBaseUrl:true}` 任选；变更即原子写配置并在可用时刷新 |
| `POST /api/refresh` | `{}` 刷新所有已配置入口；`{provider:id}` 手动刷新单个入口（无 Key 会返回该入口错误但不发网络请求） |
| `POST /api/active` | `{provider,model}`；必须在该厂商当前缓存目录中且 kind=chat；忙时 409 |
| `POST /api/chat` | `{messages:[{role:'user'|'assistant',content}], assistant?:boolean}`；200 返回 `application/x-ndjson`：`{"type":"start","phase":"thinking",...}` → `{"type":"delta","text":"..."}`* → `{"type":"done","text":"...","provider":"...","model":"...",...}` 或 `{"type":"error","error":"..."}`。`assistant:true` 仅由桌面语音内部请求使用，启用语音优先提示、所选回答语气与（若开启）只读上下文；桌面语音正在聆听/识别上传时返回 409 |
| `POST /api/stop` | 中止当前对话流；返回 `{ok,stopped}`。空闲时为 `stopped:false` |
| `POST /api/presence` | `{phase:'listening'|'speaking'|'done'|'idle'|'error',userText?,assistantText?,error?}`；对话流忙时返回 `ignored:true,busy:true`；不接受 `thinking/answering` |

常见错误：`400` 参数/URL/JSON 不合法或助手设置不在白名单；`401` 令牌缺失/错误；`403` 来源不允许；`404` 未知路由/厂商；`405` 方法不允许（带 `Allow` 头）；`409` 已有对话/桌面语音识别上传中/试听忙碌/模型不可用/凭证不足；`413` 请求体过大；`415` 非 JSON 的请求体；`500` 本地存储等内部错误；试听专用的 `502` 播放失败与 `504` 超时。

### 8.3 会话与忙碌规则

- 一次只处理一个流；`/api/stop` 会中止上游请求，生成 `done(stopped:true)`。上游错误在已经发送 200/NDJSON 后以 `error` 事件结束，并广播 HUD `error`。桌面语音回合也占用同一个流槽：`/api/active`、浏览器发送和新的语音回合在已有流时会被拒绝或忽略，避免两条回答并发写入 HUD；语音识别文本到达时若流槽已被控制台占用，桌面回合以错误态结束而不打断原流。
- 助手回复超过 32,000 字符会被截断并带 `truncated:true`；HUD 仍只保留前 6,000 字符。
- 对话完成后 `done` 广播，约 10 秒后如果既没有新对话也没有新的 presence/朗读活动，自动广播 `idle` 并清空字幕；任何非 idle 状态都会取消上一个 idle 定时器。
- 当前选中的模型/厂商只在 idle 时可切换；配置更改在对话流进行中被拒绝（409）。模型刷新可以在流期间运行，但不会静默改变当前显式选择。
- 桌面语音的 `listening/speaking` 不建立第二个对话流：本机聆听只占用麦克风子进程；云端聆听在录音完成后保持 `listening=true` 并进入 `thinking` 阶段上传/转写，期间 `/api/chat` 返回 409，第二次热键会中止上传并回到 `idle`。识别文本到达后才进入 `/api/chat`；语音回合思考/回答中由第二热键取消时，Bridge 会标记该内部客户端已离开并让 `/api/chat` 清理回 `idle`，不会把取消显示成语音错误。触发的语音回合会捕获当时的 STT 设置，之后在控制台修改 `voice`/`persona`/`stt*` 只影响后续回合（保存立即生效）；`speech` 关闭会立即停止当前朗读。`/api/assistant/reset` 在任一语音活动（含识别上传）或浏览器流期间返回 409；`GET /api/assistant` 始终可读。`/api/status` 与 `/api/providers` 的顶层 `busy` 仍只表示浏览器发起的主对话流；`assistant.busy` 额外包含语音回合/聆听/朗读，供控制台禁用「清空语音上下文」。

## 9. 测试、诊断与故障排查

### 9.1 自动化

```powershell
npm run build        # 生成 wallpaper/ 与 studio/
npm run test:unit    # 96 项：既有单测 + AiClient + AI neural injection + 音乐→神经耦合 + 本机事件/托盘守卫 + 版本/多语言/文档链接守卫
npm run test:ai      # 37 项：厂商适配器 + Bridge + 桌面助手（fake voice）+ 云端转写 mock + 运行时依赖/临时清理/冷却测试 + 本地字体/CSP（无真实 Key/麦克风/外网）
npm run test:e2e     # 21 步主 E2E
npm run test:e2e:ai  # 2 步 AI 集成 E2E（临时 CLT_AI_DATA_DIR）
npm run verify       # 以上全部
```

- 所有 AI 测试都只访问 `127.0.0.1` 的 mock 服务，使用临时 `CLT_AI_DATA_DIR`。若测试断言失败，先确认没有其他进程占用测试端口；测试脚本使用动态空闲端口。
- `test:ai` 位于 [ai/tests/](../ai/tests/)；集成 E2E 位于 [tests/e2e/ai.mjs](../tests/e2e/ai.mjs)，其截图/结果在 `tests/e2e/artifacts/`。
- `test:ai` 的桌面助手用例使用 `FakeAssistantVoice` 注入，覆盖热键/WS toggle、识别文本→内部 `/api/chat`、语音回合内存、只读上下文字段白名单与排除项、设置读写/白名单校验/重启持久化（含 `voice`、`persona`、`sttEngine`、`sttProvider`、`sttModel`、`sttLanguage`）、朗读选项、重置 409 与思考中按第二次热键取消；**云端转写用例**用 `FakeAssistantVoice.emit('recorded')` 注入临时 WAV，mock `/audio/transcriptions` 验证 OpenAI 兼容 multipart（Bearer Key、模型、语言、RIFF 音频）、识别文本进入助手回合、音频不进入聊天请求、未配置厂商时预检不启动麦克风、上传中第二次热键取消、成功/失败/取消路径都会删除临时 WAV。**v1.11.0 增加 DeepSeek 用例**：仅配置 DeepSeek Key 时，云端引擎可解析当前厂商并预检为 ready；请求发往 mock `/v1/tools/asr`，只带 `file`，不含 `model`/`language`；返回 `text` 进入助手回合并删除临时 WAV，同时确认默认 `sttEngine` 仍为 `local`。v1.8.0 进一步覆盖：试听接口成功/失败与 `lastSpeech` 状态；录音期间切换当前厂商仍只用触发时捕获的具体转写厂商；音色/语气修改只影响下一回合；辅助程序上报的其他路径不会被读取/上传/删除；非法 WAV/超大文件不发起上传；`README`/docs 本地链接守卫；`check-deps` 检测缺失/版本不匹配/文件链接依赖；神经朗读失败冷却与显式试听绕过；系统临时目录过期残留清理。**不打开真实麦克风或扬声器**，也不访问真实厂商；试听测试用 fake voice 自动结束。`test:e2e:ai` 在 Windows 上用 `--assistant` 启动真实伴侣、等待语音 helper 就绪，验证控制台 `DESKTOP VOICE` 状态、两个开关、v1.7.0 `语音设置`（音色/语气/云端识别/厂商/模型/语言）的真实 UI 接线与持久化、v1.8.0 的试听按钮可用性/神经依赖探针/最近朗读初始状态/云端转写警示文本、HUD AI 入口显示与 OFF；v1.11.0 还会在本机 mock 上通过真实 UI 保存 DeepSeek Base URL/Key 并把转写厂商切到 DeepSeek，验证自动语种/无需模型字段、`sttReady=true` 与 `/v1/tools/asr` 提示（截图 `ai-09-console-deepseek-asr.png`，不调用真实 DeepSeek）；它只启动热键 helper，不点击会打开麦克风或触发朗读/试听的入口。Edge 神经语音真实合成与微软服务连通性不在自动化中调用，需按 [03 §9 第15步](03-wallpaper-engine-integration.md#9-真实-wallpaper-engine-中的人工验收步骤) 手动试听。`ai/vendor/msedge-tts/` 为 MIT 2.1.1 的本地运行时副本，npm 安装不运行上游的 pnpm-only preinstall 钩子。
- HUD 运行时可在浏览器控制台查看 `__CLT_HUD__.diagnostics().ai`：`{connected, assistantAvailable, assistantActive, phase, provider, model}`；`__CLT_HUD__.getUi().ai` 是界面看到的字幕状态。`ai.assistantActive` 只在桌面语音活动时为真。`/api/assistant` 额外提供 `recognizers`/`voices`（本机识别器/合成语音数量）、`voice`/`persona`/`stt*` 设置、`sttReady`/`sttMessage`、`edgeTtsAvailable`、`testingSpeech` 与有限的 `lastSpeech` 状态；这些设置不会进入壁纸 DOM 或 WE 属性，`lastSpeech` 也不包含底层异常文本。

### 9.2 常见问题

| 现象 | 检查 |
|---|---|
| 打不开 `http://127.0.0.1:17891/` | 确认 `CLT Companion` 托盘状态为 running，并从 `Open Logs Folder` 打开 `%LOCALAPPDATA%\CLT-ORBITAL\logs\companion.log` 查看 `AI Bridge: http://...`；只有 `--ai-bridge` 且 token 非空才启动；17891 被占用时用 `--ai-port` 或环境变量 `CLT_AI_PORT` 指定其他回环端口。 |
| 控制台提示令牌无效 | 右键 `CLT Companion` 托盘选 `Copy Shared Token`，粘贴同一共享 token（即 `.clt-process-token` 中的值）。`03` 会复用已有文件；手动启动时传匹配的 `--token`。不要把 token 发到聊天/截图。 |
| 保存 Key 后模型列表为空 | 看厂商错误：401/403 多为 Key 或区域不匹配；404/路径错误检查 Base URL；网络错误检查代理/防火墙。没有 Key 的云厂商不会发请求。厂商返回空列表时不伪造模型。 |
| 模型列表有但 HUD 没有 AI 浮层 | HUD 只在伴侣通过 hello 通告 `ai-bridge` 且 AI WS 已连接、phase 非 idle 时显示；检查 `diagnostics().ai.connected`。如果改用了默认以外的 AI 端口，`--ai-port` 会通过 hello 自动通告，无需在 WE 配置（没有 AI 端口属性）。 |
| 浏览器语音按钮不可用 | 浏览器不支持 Web Speech 时按钮禁用，请用文本；Chrome/Edge 的识别可能需要联网，检查麦克风权限/浏览器语音服务。浏览器朗读需要系统语音包。 |
| 控制台显示「桌面语音未启用/语音不可用」，HUD 没有 AI 按钮 | 桌面语音需要新版伴侣同时带 `--ai-bridge --assistant --token`（03 自动带齐）；旧 17891 进程必须从托盘退出并重启。`语音不可用` 表示热键 helper 启动失败，先看伴侣日志目录的 `companion.log` 是否有 `desktop voice ready`；`selftest` 的 `recorders`/`recognizers`/`voices` 可用于确认本机设备与语音包（启动 helper 本身不要求本机识别器）。控制台 `hotkey` 提示为「托盘」表示快捷键被占用但仍可用 AI 助手托盘/HUD 触发。 |
| 按热键或点击 HUD AI 无反应/无文字 | 先看控制台 `DESKTOP VOICE` 状态与提示：未选模型/厂商无可用 Key 时 HUD 会显示「请先在 AI 控制台选择厂商和文本模型」。若进入聆听但一直无识别，检查默认麦克风与 Windows 麦克风隐私权限；`no-match`/`no-speech` 是没听清的有限提示。浏览器控制台正在生成回答时按钮禁用且热键不会打断它。 |
| HUD AI 按钮一直 OFF | OFF 是空闲；只有在桌面语音聆听/思考/回答/播报时才 ON。用控制台文本或浏览器语音对话时它应保持 OFF（这是防止误以为麦克风打开的预期行为）。 |
| 开启「只读桌面状态」后模型仍说不知道/没有上下文 | 该设置只影响**之后**的桌面语音回合，不影响已发送回合和浏览器对话；确保通过热键/托盘/HUD AI 触发，而不是在浏览器控制台聊天。若伴侣遥测未就绪，上下文中显示 `unavailable`；检查 companion 连接和 `/api/assistant` 的 `desktopContext` 是否为 true。 |
| 语音上下文没有保留/与浏览器对话不连贯 | 桌面语音会话只存在 Bridge 内存（最多 12 条），与浏览器控制台对话不同步；重启伴侣或清空语音上下文后历史清空。需要在两边继续同一话题时请在当前通道说明。 |
| 中文识别准确度低 | 默认 `sttEngine=local` 使用的是 Windows 旧版 `System.Speech` 听写模型，准确度有限，这是该旧引擎的固有限制，且对“你好，你叫什么名字”这类短中文句可能出现完全错误的转写。在「语音设置 → 语音识别」中改为「云端识别（更准，上传录音）」：**当前厂商为 DeepSeek 时**保持转写厂商为“当前厂商”即可使用官方 `/v1/tools/asr`，自动检测语种、无需模型、无需另配 Key；**其他厂商**须选择一个已配置 Key/Base URL 且支持 `/audio/transcriptions` 的 OpenAI 兼容厂商，并填写该厂商实际支持的转写模型（如 `whisper-1`、`gpt-4o-transcribe`、`whisper-large-v3-turbo`），中文可把识别语言设为「中文」。OpenAI 兼容协议不等于支持转写；只提供文本或只提供文本模型的厂商通常会返回 400/404/405。升级后旧伴侣进程必须重启，控制台才能显示新选项并加载新逻辑。`Fake`/mock 测试不验证真实厂商模型可用性；真实 DeepSeek 转写需按 03 §9 第15步用无敏感内容的短句手动验收。 |
| 默认神经朗读还是没有声音/仍然机械 | 检查「语音设置 → 朗读音色」是否仍为神经音色、`语音播报` 是否开启、默认输出设备是否正常。展开设置后看“最近朗读”是否显示“已回退本机（神经合成失败/冷却中）”以及 `edgeTtsAvailable` 是否为 `false`；若依赖缺失，重新运行 03（会自动检查 `npm install`）或手动执行 `npm install`。默认音色需要联网访问 Microsoft Edge 朗读服务，失败会自动回退本机 Windows 音色并在伴侣日志记录警告，且进入 2 分钟冷却；可点“试听当前音色”强制重试，或切到本机音色确认系统合成语音可用。语音文本只发送回答正文或固定试听短句，不发送上下文/提示词；若组织网络禁止访问该服务，请使用本机音色。 |
| 神经语音/云端识别失败或切换后没生效 | v1.8.0 起，一次语音回合在触发时固定音色、回答语气与已解析转写目标；修改设置只影响下一回合。转写厂商为“当前厂商”时使用触发时解析出的具体厂商；文本聊天仍使用发送聊天请求时的当前模型。确认控制台 `语音设置` 回显（失败会 toast 并回滚）；神经朗读失败会回退本机并冷却 2 分钟，云端转写失败会以 HUD 错误显示 401/403/404/405/408/413/429/5xx/超时等可操作原因。DeepSeek 的 Base URL 应为官方 `https://api.deepseek.com/v1`（或指向相同 `/v1/tools/asr` 的兼容网关）；旧 17891 进程必须重启才会出现 v1.7.0 起的语音设置、v1.8.0 诊断与 v1.11.0 DeepSeek 支持。 |
| 试听按钮不可用/没有声音 | 仅当语音 helper 就绪、没有正在进行的语音/对话/试听时可用；点击后按钮忙碌，播放完成才返回。试听会使用当前音色和语气实际发声，不写入会话，也不改变 HUD 阶段。若“最近朗读”显示失败，检查默认输出设备、系统合成语音与（神经音色）网络和 `msedge-tts`。旧伴侣需重启。 |
| 语音识别语言不对/本地朗读音色不对 | 本机识别器按 `CLT_ASSISTANT_CULTURE` → Windows UI 语言 → zh-CN/en → 第一个已安装识别器选择，本机 SAPI 朗读按回答文字选择已安装语音；本版没有本机 SAPI 音色/输入输出设备选择器。OpenAI 兼容云端识别可在「识别语言」选择自动/中文/English；**DeepSeek ASR 自动检测语种**，控制台会禁用语言与模型输入。神经朗读音色可直接在「朗读音色」选择，不受 Windows 本机语音包限制（但需要联网）。到 Windows 设置添加本机语音识别语言包或默认合成语音，并确认控制台「语音播报」开启。 |
| HUD 字幕被隐藏 | `stealth` 开启时只显示“对话内容已隐藏”；在 HUD 顶栏关闭隐蔽或调用 `toggleStealth()` 恢复。`motion_level=static` 会关闭 AI 光环动画。 |
| 重启后 Key 不见了 | 数据目录由用户 profile 决定：检查启动账户；是否设置了 `CLT_AI_DATA_DIR`；是否清了 `%APPDATA%\CLT-ORBITAL`。本机保存优先于环境变量。 |
| `03` 以管理员运行安全吗 | 它通过隐藏托盘宿主复用完整伴侣的管理员令牌；AI Bridge 同进程继承管理员权限。若不需要 CPU 温度/进程控制，改用 `npm run companion -- --ai-bridge --token "..."` 以普通权限运行。 |
| AI 端口和遥测端口冲突 | `--ai-port` 必须不同于 `--port`；默认 +1 若超出 65535 需显式指定合法端口。 |

### 9.3 隐私检查表

- [ ] 我确认 AI Key 只存放在本机（`ai-config.json` 或环境变量），没有贴进壁纸/预设/创意工坊说明/公开仓库。
- [ ] 我理解模型列表刷新会在启动/定时/保存时向已配置厂商的 API 发送带 Key 的请求；`03` 会启动 AI Bridge，因此配置了环境变量 Key 时首次启动也会刷新。
- [ ] 我理解在控制台点击发送会把该次对话文本发往所选厂商；本 HUD 不会自动附带遥测/通知/剪贴板/屏幕/文件内容，但厂商自身会按其政策处理已发送内容。
- [ ] 我理解只有按下桌面热键/托盘或点击 HUD AI 按钮后才会打开一次麦克风；桌面识别默认走 Windows 本机、不上传音频；只有显式切换为「云端识别」才会把这一句临时 WAV 上传给所选 DeepSeek ASR（`/v1/tools/asr`）或 OpenAI 兼容转写厂商（`/audio/transcriptions`）并在识别后删除。没有唤醒词、持续监听或持久录音。
- [ ] 我理解朗读默认使用 Microsoft Edge 在线神经语音，会把准备朗读的回答正文（最多 1,200 字符）发送给微软的 Edge 朗读服务；不会发送系统提示、只读上下文、用户识别文本、浏览器历史或麦克风音频。我可以在「语音设置」中选择本机 Windows 音色来改为完全离线朗读（音质较机械）。
- [ ] 我了解「只读桌面状态」默认关闭；若开启，每个后续桌面语音回合会附带时间与白名单 CPU/GPU/内存/磁盘/网络读数（不含主机名/IP/账户/路径/进程名/硬件型号/通知/剪贴板/屏幕），浏览器控制台对话不受影响。
- [ ] 我理解浏览器语音识别可能使用浏览器厂商的在线服务；浏览器朗读由浏览器/系统合成，桌面语音默认朗读使用 Edge 在线神经服务（失败自动回退本机 `System.Speech`）；切换「云端识别」后录音会发送给所选转写厂商（DeepSeek 或 OpenAI 兼容转写）。
- [ ] 我理解“试听当前音色”会实际发声；选择神经音色时会把固定试听短句发送给 Microsoft Edge 在线语音，试听不写入对话历史。
- [ ] 我理解本地 AI 配置文件是明文 JSON，依赖 Windows 账户权限；共享电脑应使用低权限账户或环境变量。
- [ ] 我理解模型列表返回不代表我的账户一定能调用每个模型（额度、地区、权限以厂商为准）。
- [ ] 所有测试只用 mock 厂商和临时数据目录；真实使用前确认参数中的 `CLT_AI_DATA_DIR` 等环境变量没有指向测试目录或反之。

## 10. 后续可扩展（未在本次实现）

- 本地 Whisper/其他离线神经 TTS、本机 SAPI 音色/输入输出设备选择器、唤醒词、系统级置顶语音浮窗；v1.7.0 已提供 Edge 神经音色/回答语气、可选 OpenAI 兼容云端转写、Windows 本机 `System.Speech` 识别/朗读回退、`Ctrl+Alt+Space` 与托盘入口；v1.8.0 补上依赖自检、回合设置快照、试听/回退诊断、冷却与临时文件边界；
- Azure OpenAI 部署、AWS Bedrock、Google Vertex 等需要专用认证/部署模型的协议；
- 厂商额度/价格查询、工具调用/函数调用、多轮结构化记忆；
- 更细的 Key 加密存储（例如 Windows DPAPI）与按模型限速/自动重试策略。

本次实现的核心是：**真实多厂商、可自动刷新的模型目录、本地安全的密钥边界、可用的文本/浏览器语音控制台、可选的桌面驻留语音助手（神经音色与可选云端转写）与只读白名单桌面上下文，以及与现有 HUD 视觉系统一体化的状态反馈**。
