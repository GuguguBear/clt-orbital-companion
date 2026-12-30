# `clt-hud v1` 协议（伴侣端）

默认端点：`ws://127.0.0.1:17890`；如启用 token，则使用 `ws://127.0.0.1:17890/?token=<token>`。所有消息都是 UTF-8 JSON 文本帧。

## 1. 服务端 → 客户端

### `hello`

客户端连接后立即收到：

```json
{
  "protocol": "clt-hud",
  "v": 1,
  "type": "hello",
  "ts": 1798520000000,
  "data": {
    "server": "clt-companion",
    "version": "1.0.0",
    "capabilities": ["host", "metrics", "processes", "network", "ports", "activeWindow", "latency", "controls", "notifications", "process-controls", "net-probes"],
    "eventBuckets": ["notification"]
  }
}
```

`eventBuckets` 列出本进程当前实际提供的事件桶。默认（未使用 `--notifications`）为空；使用 `--notifications` 且 Windows 通知访问可用时为 `["notification"]`，IM/邮件/剪贴板始终不会出现。

`capabilities` 中的 `notifications` 表示通知桥已就绪。通知 helper 稍后就绪、失效或重启时，服务端会向已连接客户端**再次发送 `hello`**；客户端应以最新的 `eventBuckets` 为准，并在停止模拟某个已覆盖桶时清理该桶的旧模拟事件。`controls` 表示伴侣接受白名单媒体控制指令（见 §2）；`--no-controls` 时不出现。`process-controls` 仅在同时使用 `--allow-process-control`、非空共享 token 且当前连接来源被允许时出现（见 §2、§3）。`net-probes` 需要非空 token、`net-probe.ps1` 与来源检查，无需 `--allow-process-control`。

### `snapshot`

随后立即发送最近一次快照（如果已有），之后默认每 2000 ms 推送：

```json
{
  "protocol": "clt-hud",
  "v": 1,
  "type": "snapshot",
  "ts": 1798520000000,
  "data": {
    "ts": 1798520000000,
    "source": "live",
    "host": {
      "hostname": "WORKSTATION",
      "os": "Windows 11 Pro 10.0",
      "arch": "AMD64",
      "uptimeSec": 123456,
      "cpuModel": "Example CPU",
      "cores": 8,
      "threads": 16,
      "totalMemBytes": 34359738368,
      "gpuModel": "Example GPU",
      "gpuMemBytes": 8589934592,
      "diskLabel": "C:",
      "account": "user",
      "ip": "192.0.2.10"
    },
    "metrics": {
      "cpuLoad": 12.5,
      "cpuTemp": null,
      "cpuFreqGhz": null,
      "gpuLoad": 30,
      "gpuTemp": null,
      "gpuVramUsedPct": 42.5,
      "memUsedPct": 51.2,
      "memUsedBytes": 18360985190,
      "memTotalBytes": 34359738368,
      "diskUsedPct": 43.4,
      "diskUsedBytes": 487794950144,
      "diskTotalBytes": 1024209543168,
      "diskReadBps": 0,
      "diskWriteBps": 12345,
      "netDownBps": 12345,
      "netUpBps": 2345,
      "netLatencyMs": 2,
      "netJitterMs": 1,
      "batteryPct": null,
      "processCount": 200,
      "portCount": 120
    },
    "processes": [
      { "pid": 1234, "name": "example", "cpu": 2.5, "memPct": 1.2, "memMb": 384.5,
        "path": "C:\\Program Files\\Example\\example.exe", "startedAt": 1798500000000 }
    ],
    "network": {
      "iface": "Ethernet - Example Adapter", "mode": "direct", "detail": "192.0.2.1",
      "adapter": "Example PCIe 2.5GbE Controller",
      "ipv4": "192.0.2.10", "prefixLength": 24, "gateway": "192.0.2.1",
      "dns": ["192.0.2.53"], "linkSpeedMbps": 2500, "linkStatus": "Up",
      "rxBytes": 123456789, "txBytes": 23456789, "rxPackets": 123456, "txPackets": 23456,
      "rxPps": 120, "txPps": 80, "rxErrors": 0, "txErrors": 0, "rxDropped": 0, "txDropped": 0,
      "utilPct": 1.25, "lossPct": 0, "latencyMinMs": 1, "latencyAvgMs": 1.4, "latencyMaxMs": 2.1,
      "latencyTarget": "192.0.2.1", "tcpConnections": 48, "tcpEstablished": 24, "tcpListen": 18,
      "tcpTimeWait": 4, "tcpOther": 2, "udpEndpoints": 9,
      "ports": [
        { "port": 443, "proto": "TCP", "count": 2 }
      ]
    },
    "activeWindow": {
      "app": "example",
      "title": "Example Window"
    }
  }
}
```

约定：

- `processes`、`network.ports` 均有数量上限；`count` 是同一 `proto:port` 的聚合计数。
- 进程对象包含可执行路径 `path`（最多 260 字符，受保护进程可能为空）和 Unix 毫秒启动时间 `startedAt`（可能为 `null`）；最多 28 项，客户端仍应自行限制长度并脱敏。
- `network` 的链路字段均为可选且已钳制：`dns` 最多 4 项；`tcp*`/`udpEndpoints` 为非负整数；`linkSpeedMbps`、`utilPct`、`lossPct`、延迟范围可能为 `null`；`latencyTarget` 是当前连续延迟探测的目标（`--latency-host` 或网关）。壁纸端应在 `mask_account` 开启时脱敏本地 IPv4、网关与 DNS；公网探测目标不必脱敏。
- `cpuTemp`、`gpuTemp`、`cpuFreqGhz`、`batteryPct`、`netLatencyMs`、`netJitterMs` 等可能为 `null`。
- 采样节拍是错开的：CPU/内存每拍；GPU/延迟每 2 拍；磁盘/进程每 3 拍；端口每 6 拍；路由/系统盘每 20 拍。因此同一快照内不同字段可能有不同的最近更新时间。
- `data.activeWindow` 可能为 `null`。
- 壁纸/客户端必须对长度、范围、HTML 转义和隐私脱敏做自己的防御性处理。不要将字段直接拼入 HTML。

### `pong`

收到应用层 ping 后返回：

```json
{ "protocol": "clt-hud", "v": 1, "type": "pong", "ts": 1798520000000 }
```

### `events`

通知桥就绪时，服务端会为新出现的 Windows Toast 通知推送 `events`；没有新通知时不发送：

```json
{
  "protocol": "clt-hud",
  "v": 1,
  "type": "events",
  "ts": 1798520000000,
  "data": [
    { "id": "win-1a2b3c4d5e-12345-1798520000000", "ts": 1798520000000,
      "bucket": "notification", "app": "Example App", "title": "示例标题", "body": "示例正文", "severity": "info" }
  ]
}
```

当前仅产生 `notification` 桶的真实 Toast 事件（`--notifications` 时）。不要假设 IM、邮件、日历或剪贴板内容来自真实系统；这些桶没有事件适配器。仅凭 `hello` 中的声明不足以信任事件——客户端仍需自行做字段钳制、脱敏和 HTML 转义。通知 helper 默认忽略启动前已有的 Toast，只转发启动后新出现且仍在操作中心的 Toast 文本。

### `control-result`

对 `kill-process` 与 `net-probe` 控制请求返回：

```json
{
  "protocol": "clt-hud", "v": 1, "type": "control-result", "ts": 1798520000000,
  "data": { "requestId": "proc-abc-1", "action": "kill-process", "ok": true,
            "pid": 1234, "name": "example" }
}
```

```json
{
  "protocol": "clt-hud", "v": 1, "type": "control-result", "ts": 1798520000000,
  "data": { "requestId": "net-abc-1", "action": "net-probe", "ok": true,
            "probe": "ping-gateway", "target": "192.0.2.1",
            "result": { "sent": 4, "received": 4, "lossPct": 0, "minMs": 0.8,
                        "avgMs": 1.5, "maxMs": 2.2, "jitterMs": 0.4 } }
}
```

失败时带有限原因字段 `reason`：`kill-process` 可能是 `disabled`、`forbidden-origin`、`protected`、`name-mismatch`、`not-found`、`access-denied`、`busy`、`bad-request`、`helper-error` 或 `kill-failed`；`net-probe` 可能是 `disabled`、`forbidden-origin`、`no-gateway`、`timeout`、`helper-error`、`unavailable`、`dns-failed`、`connect-failed`、`http-failed`、`busy` 或 `bad-request`。`ok:false` 时不包含底层异常文本。`result` 字段随 probe 不同：Ping 为 sent/received/lossPct/minMs/avgMs/maxMs/jitterMs；DNS 为 addresses/durationMs；TCP 为 port/durationMs；HTTP 为 httpStatus/dnsMs/connectMs/tlsMs/ttfbMs/totalMs。

## 2. 客户端 → 服务端

只处理小型的 `ping` 和白名单 `control`：

```json
{ "protocol": "clt-hud", "v": 1, "type": "ping" }
{ "protocol": "clt-hud", "v": 1, "type": "control", "action": "next" }
{ "protocol": "clt-hud", "v": 1, "type": "control", "action": "kill-process",
  "pid": 1234, "name": "example", "requestId": "proc-abc-1" }
{ "protocol": "clt-hud", "v": 1, "type": "control", "action": "net-probe",
  "probe": "ping-gateway", "requestId": "net-abc-1" }
```

- `control.action` 为 `kill-process` / `net-probe` 时走对应控制路径（见下）；其余只接受 `prev`、`next`、`playpause`、`voldown`、`mute`、`volup`，未知动作会被丢弃。
- 控制指令没有 ack；动作是否生效取决于当前 Windows 媒体会话/系统音量设置。
- 每次最多排队 8 个动作并串行发送；通道可用性以 `hello.data.capabilities` 是否包含 `controls` 为准。
- `--no-controls` 完全禁用媒体通道；`--dry-run-controls` 仅用于测试：媒体动作不注入任何键，进程结束走 helper 的 `-DryRun`（校验但不终止进程），网络探测返回固定合成结果、不触网。
- `kill-process` 只有同时满足以下条件才生效：启动参数含 `--allow-process-control` 且配置了非空 `--token`；客户端已用匹配 token 认证；当前连接的浏览器来源为允许的本地来源（`null`/`file://` 通常为 `null`、回环开发地址）或无 Origin 的本机客户端；`pid` 是 4–2147483647 的整数、`name` 非空且 ≤80 字符、`requestId` 合法。接受后由 `process-control.ps1` 再核对实时进程名、自身 PID 与保护名单，最后强制结束单个进程并返回 `control-result`。系统关键进程（System、Idle、Registry、Memory Compression、Secure System、smss、csrss、wininit、winlogon、services、lsass、lsaiso、lsm、MsMpEng、fontdrvhost）与伴侣自身永远拒绝。没有 token 时即使带 `--allow-process-control` 也不会通告或启用该能力。
- 沙盒 iframe 也可能发送 `Origin: null`，所以不要仅依赖 Origin；进程控制必须启用共享 token。客户端应只向用户确认过的目标发送结束请求，并处理 `control-result` 的成功/失败。请求队列最多 8 项，处理中再次请求会返回 `busy`。其他消息会被忽略。
- `net-probe` 只有同时满足以下条件才生效：配置了非空 `--token`、存在 `net-probe.ps1`、客户端来源被允许、`requestId` 合法，且 `probe` 是 `ping-gateway`、`ping-public`、`dns`、`tcp`、`http` 之一。目标由服务端根据当前网关或启动参数 `--probe-host`/`--probe-dns`/`--probe-url` 决定；客户端不能传地址。一次只运行一个探测，再次请求返回 `busy`；超时和失败原因有限，不返回底层异常文本；`http` 使用系统 `curl.exe`，正文丢弃到 `NUL`，不跟随重定向。
- 其他消息会被忽略。所有消息都由服务端做长度上限和 `try/catch` 防御。
- `--notifications-test` 仅供自动化测试；在此模式下，带有效 token 的客户端可发送 `test-notification` 消息以生成合成通知事件，普通运行不启用。

## 3. 连接与心跳

- 使用标准 WebSocket；服务端每 30 秒发送一次 WebSocket ping，不回应 pong 的连接会被断开。
- 服务端只绑定 `127.0.0.1`；启动时若端口被占用会报错并退出。
- 只有 `--token` 非空时才要求 token；token 通过 URL 查询参数传入，不写入日志。
- 启用进程控制时 token 是强制要求：没有非空 token 就不会通告 `process-controls`；启用后所有客户端都必须携带匹配 token，否则以 1008 关闭。
- 网络探测同样以 token 为强制前提：没有非空 token 就不会通告 `net-probes`；启用后所有客户端都必须携带匹配 token，否则以 1008 关闭。
- 客户端断开/重连不会影响采样器；重连后会立即收到 `hello` 和最新 `snapshot`。
- token 同样保护 `control` 指令：启用 token 后，没有正确 token 的客户端无法读取数据，也不能触发媒体/音量控制。
