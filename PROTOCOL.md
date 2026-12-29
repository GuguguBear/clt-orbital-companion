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
    "capabilities": ["host", "metrics", "processes", "network", "ports", "activeWindow", "latency", "controls", "notifications"],
    "eventBuckets": ["notification"]
  }
}
```

`eventBuckets` 列出本进程当前实际提供的事件桶。默认（未使用 `--notifications`）为空；使用 `--notifications` 且 Windows 通知访问可用时为 `["notification"]`，IM/邮件/剪贴板始终不会出现。

`capabilities` 中的 `notifications` 表示通知桥已就绪。通知 helper 稍后就绪、失效或重启时，服务端会向已连接客户端**再次发送 `hello`**；客户端应以最新的 `eventBuckets` 为准，并在停止模拟某个已覆盖桶时清理该桶的旧模拟事件。`controls` 表示伴侣接受白名单媒体控制指令（见 §2）；`--no-controls` 时不出现。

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
      { "pid": 1234, "name": "example", "cpu": 2.5, "memPct": 1.2, "memMb": 384.5 }
    ],
    "network": {
      "iface": "Ethernet - Example Adapter",
      "mode": "direct",
      "detail": "192.0.2.1",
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

## 2. 客户端 → 服务端

只处理小型的 `ping` 和白名单 `control`：

```json
{ "protocol": "clt-hud", "v": 1, "type": "ping" }
{ "protocol": "clt-hud", "v": 1, "type": "control", "action": "next" }
```

- `control.action` 只能是 `prev`、`next`、`playpause`、`voldown`、`mute`、`volup`。服务端会丢弃未知动作。
- 控制指令没有 ack；动作是否生效取决于当前 Windows 媒体会话/系统音量设置。
- 每次最多排队 8 个动作并串行发送；通道可用性以 `hello.data.capabilities` 是否包含 `controls` 为准。
- `--no-controls` 完全禁用通道；`--dry-run-controls` 仅用于测试，不注入任何键。
- 其他消息会被忽略。所有消息都由服务端做长度上限和 `try/catch` 防御。
- `--notifications-test` 仅供自动化测试；在此模式下，带有效 token 的客户端可发送 `test-notification` 消息以生成合成通知事件，普通运行不启用。

## 3. 连接与心跳

- 使用标准 WebSocket；服务端每 30 秒发送一次 WebSocket ping，不回应 pong 的连接会被断开。
- 服务端只绑定 `127.0.0.1`；启动时若端口被占用会报错并退出。
- 只有 `--token` 非空时才要求 token；token 通过 URL 查询参数传入，不写入日志。
- 客户端断开/重连不会影响采样器；重连后会立即收到 `hello` 和最新 `snapshot`。
- token 同样保护 `control` 指令：启用 token 后，没有正确 token 的客户端无法读取数据，也不能触发媒体/音量控制。
