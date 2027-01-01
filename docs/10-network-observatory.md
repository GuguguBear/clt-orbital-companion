# 10 · 网络观测站（v2.2.0）

适用版本：**v2.2.0**（唯一版本来源：[package.json](../package.json)）；**v2.3.0 起**支持 SHIPBOARD 舰载终端皮肤展示（数据、权限与 DRY RUN 边界不变），见 [11](11-shipboard-theme.md)  
关联文档：[验证报告](07-verification.md) · [伴侣协议](04-companion-daemon.md) · [Rust 后台迁移](09-rust-backend-migration.md) · [Schema](02-config-schema.md)

> **v2.5.0 更新：** 默认 Rust 伴侣改为单进程/单托盘图标，网络观测站的采集、权限校验、token/Origin 边界、DRY RUN 标记与探测目标均未改变；最新验证以 [07](07-verification.md) 的 v2.5.0 节为准。界面与单进程架构见 [12](12-companion-ui.md)。

> **v2.6.0 更新：** 正式启动入口改为直接双击独立 GUI exe / 桌面 `CLT ORBITAL` 快捷方式（`03` 仅兼容），网络观测站的采集、能力通告、token/Origin 校验、DRY RUN 标记、探测目标与结果裁剪均未改变；最新验证以 [07](07-verification.md) 的 v2.6.0 节为准。入口与单进程架构见 [12](12-companion-ui.md)。

> **v3.0.0 更新：** 默认 Rust 伴侣新增原生动作/自动化、Mini HUD 与桌面应用化；网络观测站的采集、能力通告、token/Origin 校验、DRY RUN 标记、探测目标与结果裁剪均未改变，`--dry-run-controls` 同时用于网络诊断与动作引擎的演练模式。最新验证以 [07](07-verification.md) 的 v3.0.0 节为准；动作/规则见 [13](13-native-actions.md)，Mini HUD/桌面化见 [14](14-native-hud-and-desktop.md)。

## 1. 定位

网络观测站不是一个「自动判定 VPN」的按钮，而是一组**只在用户点击后运行**的真实网络证据工具，嵌入原有的「网络流量 → 网络诊断与详情」弹窗。它不重复抓包、不读取浏览器历史、不读取剪贴板、不常驻轮询。

三个标签页：

| 标签 | 作用 |
|---|---|
| `LINK` | 原有网络链路面板与五个即时探针（网关 Ping、公网 Ping、DNS、TCP、HTTP）；行为和 v2.1.0 一致。 |
| `EXIT AUDIT` | 出口 IP 多源观察、本机网卡/路由/DNS、代理与 PAC、隧道适配器、DNS 出站与 ASN 比对、出口迹象归纳、10 次线路质量采样。 |
| `ROUTE` | 可选的用户自装 NextTrace 路径追踪：版本检测、目标输入、GeoIP 开关、逐跳表格与 RTT 条。 |

所有新能力由 Rust v2.2+ 后台提供；`clt-hud` 新增 `net-audit` 与 `nexttrace` 能力（均只在 token + 可信 Origin 下、且在 `net-probes` 可用时通告）。Node legacy 回退不实现这些能力，界面会明确显示锁定/需要 Rust v2.2，而不是用假数据填充。

## 2. EXIT AUDIT

### 2.1 出口 IP 多源观察

点击「开始出口审计」后，后台并行访问**固定**的三个服务（不接受用户输入 URL）：

| 服务 | 用途 | 返回字段（规范化后） |
|---|---|---|
| [ipwho.is](https://ipwho.is/) | 出口 IPv4/IPv6、地区、ASN、ISP/组织、连接类型（如 `hosting`） | `ip`、`family`、`countryCode/country/region/city`、`isp/org/asn/connectionType/domain` |
| [api.ip.sb/geoip](https://api.ip.sb/geoip) | 第二出口视角、IPv6/ASN/运营商 | `ip`、`family`、`countryCode/country/region/city`、`isp/org/asn` |
| [myip.ipip.net](https://myip.ipip.net) | 中国大陆视角的 IPv4 出口与中文归属 | `ip`、`note`（原始归属摘要） |

- 每次点击产生 3 个并行的 HTTPS 请求；超时 8 秒，响应体上限 128 KB，禁止重定向；失败按 provider 分别显示错误，不阻断其它 provider。
- 不同服务可能看到不同出口（例如 IPv4 经 WARP、IPv6 走另一条路径，或服务本身走系统代理）；界面把这些差异作为**多源不一致**信号展示，而不是强行合并。
- 结果里的 `connectionType` 是服务给的分类；本工具不会把 `hosting` 直接等同于 VPN，也不会把 `isp` 直接等同于安全。

### 2.2 本机事实与代理/隧道

后台同时读取本机（只读）：

- 默认网卡/友好名称/描述、IPv4、IPv6、主网关、DNS 服务器和链路状态。
- 对 `1.1.1.1` 与 `2606:4700:4700::1111` 做本地 UDP 路由查询，得到 OS 选择的**路由源地址**（不发送探测报文）；它与主网卡地址不同时提示可能存在隧道/策略路由。
- Windows 的 `GetAdaptersAddresses` 全量适配器枚举（不再依赖会跳过未知类型的筛选），标记名称/描述含 `vpn/wireguard/wintun/tunnel/tailscale/zerotier/openvpn/clash/mihomo/sing-box/warp/proxy/accelerator/加速器/xunyou/leigod/uu booster` 的适配器；因此 Cloudflare WARP、WireGuard/Clash 等 TUN 适配器能被列出。
- `HTTP_PROXY/HTTPS_PROXY/ALL_PROXY/NO_PROXY`（大小写兼容）环境变量；用户信息（`user:pass@`）在 Rust 端替换为 `***@`，超长值截断。
- WinINET/Internet 设置（当前用户）的 `ProxyEnable`、`ProxyServer`、`AutoConfigURL`（PAC）。PAC URL 同样做凭据脱敏。
- 不执行 PAC 脚本、不调用 WinHTTP 自动发现、不读取浏览器配置；这些边界会写进 UI 的提示。

### 2.3 DNS 出站

- 对系统配置的每个 DNS 服务器（最多 4 个）直接发送一个固定域名 `whoami.akamai.net` 的 A 查询（UDP/53，1.8 秒超时）；解析 A 记录得到「Akamai 看到的解析器出口 IP」。
- 对返回的公网解析器 IP 再用 `ipwho.is/{ip}` 查询 ASN/组织/地区（最多同样 4 个）；私网/回环/链路本地结果不做外部查询。
- 将解析器出口 ASN 与出口 IP 的 ASN 集合比较：
  - 同 ASN → `DNS 出站与出口属于同一网络`；
  - 不同 ASN → `DNS 出站与出口网络不一致（疑似 DNS 泄漏）`；
  - 无法取得分类 → 明确显示「未取得 DNS 出站分类」。
- 这是**针对系统解析器的检查**，不等同于完整 DNS 泄漏测试：不测试浏览器 DoH/DoT、不测试所有应用、不保证第三方解析器策略。

### 2.4 迹象归纳（不是 VPN 判定）

前端 `src/runtime/netAudit.ts` 从原始观察推导迹象，后端不写结论。当前迹象包括：

- 环境变量代理已设置（warning）
- WinINET 系统代理启用（warning）
- PAC 自动代理已配置（notice）
- 检测到隧道/VPN/加速器适配器（notice）
- 不同服务看到的出口 IP 不一致（notice）
- 出口 IP 属于 hosting/云服务（notice；常见于 VPN/代理，但不是证明）
- 出口 IP 与本地网卡地址不同（info；NAT/代理均可导致）
- 路由源地址与主网卡地址不同（notice；可能是 VPN/代理/加速器隧道）
- 系统 DNS 指向本地/内网解析器（info；路由器/VPN/本地代理常见）
- DNS 出站与出口不同 ASN（warning）/同 ASN（good）/未知（info）
- 没有任何 warning/notice 时显示「未发现明显代理/隧道/泄漏迹象」

UI 始终附带声明：第三方站点/游戏使用不同 IP 库和检测策略，这不是 VPN 的最终判定。尤其不能回答「某流媒体/游戏是否把我识别为 VPN」，只能给出可解释的本地和出口网络证据。

### 2.5 线路质量（本机当前路由）

- 固定 10 次 ICMP Echo，单次超时 700 ms；目标：默认网关、`CLT_NET_PROBE_HOST`（默认 `223.5.5.5`）和可选自定义目标（域名或 IPv4/IPv6 字面量，校验后使用）。
- 统计 `sent/received/lossPct/min/avg/max/jitter`，并显示该目标的路由源地址。网关/公网/自定义目标并发采样，最多约 7 秒。
- **边界**：测量的是本机当前网络栈到目标的 RTT/丢包，因此若加速器只接管指定游戏进程、端口或 TUN 接口，本探测可能不经过加速隧道。界面明确写出这一点；不做「加速器出口」的虚假保证。需要更贴近时，可把目标设为加速器实际对外的目标，并比较开启/关闭加速器前后的采样与路由源地址。
- 小样本（10 次）用于快速观察，不代表长期 SLA；100% 丢包可能是目标/本地防火墙屏蔽 ICMP，界面会区分「超时」与可用的 RTT 数据。

## 3. ROUTE（NextTrace 可选外挂）

### 3.1 明确不随项目分发

- 上游 [NextTrace](https://github.com/nxtrace/NTrace-core) 为 **GPL-3.0**，Windows 支持在官方文档中仍标注实验性；TCP/UDP 模式需要 WinDivert/管理员，ICMP 模式需要防火墙允许。因此本项目**不捆绑、不自动下载、不自动安装** NextTrace 或 WinDivert。
- 用户可自行安装（如 `winget install nexttrace`，或从官方 Release 取得），或用 `--nexttrace-bin <path>` / `CLT_NEXTTRACE_BIN` 指定路径。`clt-backend` 启动时检测：显式路径 → 自身目录 → `PATH` → WinGet Links / Scoop shims / Chocolatey bin 的 `nexttrace(.exe)` / `nexttrace-tiny(.exe)`；检测结果通过 `nexttrace` 能力与状态动作暴露。安装后若后台已启动，需重启后台再检测。
- 本项目仅解析 NextTrace 的 `--json` 输出；不链接其库、不抓取其内部状态、不使用它的 WebUI/MCP/Globalping/--deploy 等功能。

### 3.2 调用边界

- 仅在用户点击 `TRACE` 且目标通过严格校验（域名/IPv4/IPv6 字面量，拒绝空白、斜杠、`-` 开头、控制字符）后启动进程；不经过 shell，参数是固定列表 + 单个已校验目标。
- 参数：`--json --no-color --no-rdns -M -m 24 -q 2 --timeout 800 -i 400`；**默认追加 `--data-provider disable-geoip`**，不访问 NextTrace/第三方 GeoIP 服务。只有用户勾选 GeoIP 开关时才不追加该参数；界面明确提示会向 NextTrace 相关服务发送跳点 IP。
- 只传 ICMP 相关参数；不传 `--init`、不安装 WinDivert、不请求提升权限、不执行 TCP/UDP 模式。
- 45 秒总超时；stdout 上限由解析路径约束；每次只允许一个网络工具请求（与旧探针共用互斥门），不后台重试。
- 解析并聚合 `Hops[ttl][]`：每 TTL 的发送/接收、丢包率、min/avg/max/jitter（NextTrace JSON 的 RTT 是纳秒，转毫秒）、首个成功地址/主机名、可选 Geo 字段（ASN、国家、省/市、ISP/组织）；`TraceMapUrl` 不进入客户端契约。
- 输出 `dryRun` 标记；`--dry-run-controls`（仅测试/诊断）返回文档范围测试数据并明确标注 DRY RUN，生产 03 不传该参数。
- 不验证 NextTrace 版本的任意后续变更；若该可执行文件拒绝固定参数，界面显示失败原因，不会自动以更宽松参数重试。

### 3.3 许可证与标题

NextTrace 的版权与 GPL-3.0 属于其作者；本项目只提供兼容的可选外挂适配层。相关选择说明、上游链接与安装提示在 UI 和本文件中都明确标出。

## 4. 隐私、安全与失败语义

- **触发**：新动作只由已连接、共享 token 正确、Origin 可信的 HUD 客户端发起；能力仅在 `net-probes` 可用时通告。无 token 的本地伴侣不开放。
- **仅在点击后**：启动时不会查询任何出口服务；不会后台定时审计；`net-quality`/`net-audit`/NextTrace 都需要显式控制消息。
- **不落盘**：审计结果、线路采样和路径结果只在 HUD 内存中，不写 localStorage、不写日志文件、不进入 WE 项目/预设导出。页面刷新或重连后不保留旧结果；重新点击重新采样。
- **脱敏**：代理 URL 的 userinfo 在 Rust 端替换为 `***`；面板中的本机 IP、DNS、路由源地址按既有 `mask_account` 设置遮蔽（`displayAddress`）；退出 IP 是本次审计的核心内容，界面直接显示（文档截图使用 DRY RUN 数据，避免公开真实出口）。
- **超时/失败**：provider 失败独立显示；DNS 查询失败显示错误；NextTrace 缺失显示安装提示；网络工具忙碌显示「上一次诊断仍在运行」；连接中断时 pending 清除并提示结果未知。不会用上一轮结果冒充新结果。
- **外部端点**：审计仅访问 ipwho.is、api.ip.sb、myip.ipip.net（以及 DNS 出站查询的 whoami.akamai.net；解析器 IP 分类时访问 ipwho.is/{ip}）；NextTrace 仅在 GeoIP 开关开启时由其自身访问上游服务。全部为 HTTPS/固定主机，DNS 查询使用系统配置的服务器；不接受任意 URL/任意探测目标用于 HTTP。
- **可用性**：公共 IP 服务可能被网络环境屏蔽、限流或变更字段；界面按 provider 显示真实错误，不会伪造成功。中国大陆环境至少可以尝试 myip.ipip.net 与 ip.sb，ipwho.is 不可达时会显示失败。

## 5. 命令与配置

```powershell
# 直接双击桌面 CLT ORBITAL 快捷方式或 %LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe（无参数）
# 启动完整功能入口（自动检测 PATH 等位置的 NextTrace）。
# 兼容入口（仍可启动同一程序）：
03-启动完整功能伴侣.cmd

# 手动后台并指定 NextTrace
clt-backend.exe --port 17890 --token <shared-token> --nexttrace-bin "C:\Tools\nexttrace.exe"

# 或环境变量
$env:CLT_NEXTTRACE_BIN = "C:\Tools\nexttrace.exe"

# 测试/诊断：返回明确标记的 DRY RUN 夹具，不访问外网
clt-backend.exe --port 17890 --token <test-token> --dry-run-controls
```

- 不新增 WE 属性、语言区域或持久化 HudConfig 字段；审计通过现有 `clt-hud` 控制通道扩展。
- 新增 Rust CLI：`--nexttrace-bin`（env `CLT_NEXTTRACE_BIN`）；`--dry-run-controls` 同时覆盖网络观测站测试夹具。
- `clt-hud` hello 能力：`net-audit`（Rust，token + Origin + net-probes）、`nexttrace`（同前，且启动时检测到/DRY RUN）。

## 6. 测试与验收

- Rust 单元（`net_audit::tests`、`nexttrace::tests`）：provider JSON/text 解析、非法响应、目标校验、DNS A 记录构造/解析、公网过滤、NextTrace JSON 聚合（纳秒 RTT、丢包、Geo、停止原因）、注入目标拒绝、DRY RUN 文档地址与标记。
- 前端单元（`tests/unit/netAudit.test.ts`）：结果清洗边界、proxy/tunnel/hosting/多出口/DNS ASN/路由差异等迹象、错误码映射、NextTrace/质量结果尺寸与字段裁剪。
- 浏览器 E2E（`tests/e2e/run.mjs`）：Node legacy 路径断言新标签锁定且不伪造；Rust 路径用 `--dry-run-controls` 验证审计 3 个 provider、DNS、quality 3 个目标、NextTrace 状态与 4 个 hop 的可视化，DRY RUN 标记可见。真实网络手工 live 诊断记录见 [07 验证报告](07-verification.md)。
- 没有自动化真实外网请求；真实出口/NextTrace 数据需要用户本机点击并在有网络的环境验证。

> **v2.3.0 说明：** 网络观测站的 EXIT AUDIT / ROUTE 界面现在随 `appearance.skin = shipboard` 采用舰系标题带、切角 MFD 卡片与状态灯；`LINK / EXIT AUDIT / ROUTE`、所有探测按钮、数据清洗、权限校验、DRY RUN 标记和“不是 VPN 最终判定”的说明不变。舰系下的观测站截图（DRY RUN 夹具）见 [11](11-shipboard-theme.md)。v2.3.0 时完整 `npm run verify` 统计（96 单元、21 步 E2E、AI 37、Rust 132+4）见 [07](07-verification.md) 的 v2.3.0 节；最新 v2.4.0 数据见同报告的 v2.4.0 节。

## 7. v2.2.0 本机实测摘要

以下为最终 v2.2.0 已安装 release + 用户自行下载的 NextTrace v1.7.7 在本机的非自动化 live 诊断（完整数据见 [07](07-verification.md)）：

- 出口：ipwho.is 与 ip.sb 都返回同一 Cloudflare IPv6 出口；ipip.net 返回 Cloudflare IPv4 出口；三者 `ok=true`。ipwho 分类 `hosting`，ASN `AS13335`。
- 本机：Windows `GetAdaptersAddresses` 检测到 `CloudflareWARP` 隧道适配器；系统默认 Ethernet IPv4 为 `10.10.10.9`，但 `1.1.1.1` 的路由源为 `172.16.0.2`（IPv6 为 `2606:4700:cf1:1000::1`）；DNS `127.0.2.2/127.0.2.3` 的 whoami 解析器出口 IP 经 ipwho 查询为 AS13335 / Cloudflare HK。界面据此显示隧道、多出口、hosting、路由源差异与 DNS 同网信号；未给出“VPN 已确认”的结论。
- 线路质量：内置 2.2.0 release 对网关 10/10（平均 0 ms）、`223.5.5.5` 10/10（平均 3.3 ms、抖动 0.9 ms）、自定义 `1.1.1.1` 10/10（平均 1.7 ms、抖动 1.2 ms）；公网/自定义的路由源都是 `172.16.0.2`。这些是当时、当前路由下的 RTT/丢包，不构成长期 SLA。
- NextTrace v1.7.7：`available=true`；`1.1.1.1` 返回 2 跳，TTL1 超时，TTL2 `1.1.1.1` 2/2、平均 1.61 ms，停止原因 `destination_reached`；该次未开 GeoIP，因此无 ASN/地理字段。
- 注意：在工作区（可能带 Low Integrity 标签）直接运行 debug 构建时，ICMP API 可能超时；在 `%LOCALAPPDATA%` 的安装版/Medium Integrity 进程中同一代码正常。这与项目的既有 Low Integrity 平台说明一致。
- 自动化验收：`npm run verify` v2.2.0 退出码 0；单元 91、AI 37、主 E2E 20（Node legacy 与已安装 Rust release 各一轮）、AI E2E 2、Rust 132 单元 + 1 wire + 3 native；详见验证报告。
