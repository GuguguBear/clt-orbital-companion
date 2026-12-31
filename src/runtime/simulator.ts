import type {
  AlertSeverity,
  BucketKey,
  HudEvent,
  Language,
  ProcessInfo,
  SlotBinding,
  TelemetrySnapshot,
} from '../shared/types';
import { APP_VERSION } from '../shared/version';
import { createT } from '../shared/i18n';
import { getTranslatedPack } from '../shared/locales';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

const hash = (n: number): number => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const round = (v: number, d = 1) => +v.toFixed(d);

type Bi = { zh: string; en: string };

interface EventTemplate {
  app: Bi;
  title: Bi;
  body: Bi;
  severity?: AlertSeverity;
  dueInMs?: number;
  critical?: boolean;
}

function localizedTemplateText(
  lang: Language,
  templateKey: string,
  field: 0 | 1 | 2,
  base: Bi,
): string {
  if (lang === 'zh') return base.zh;
  if (lang === 'en') return base.en;
  return getTranslatedPack(lang)?.sim[templateKey]?.[field] ?? base.en;
}

export const EVENT_TEMPLATES: Record<Exclude<BucketKey, 'reserve' | 'system'>, EventTemplate[]> = {
  notification: [
    { app: { zh: '系统', en: 'System' }, title: { zh: '存储感知', en: 'Storage sense' }, body: { zh: '临时文件已清理，释放 4.2 GB 空间。', en: 'Temporary files cleaned, 4.2 GB reclaimed.' } },
    { app: { zh: '系统更新', en: 'Windows Update' }, title: { zh: '更新已就绪', en: 'Update ready' }, body: { zh: '安全情报更新 1.413.2 将在空闲时安装。', en: 'Security intelligence 1.413.2 installs when idle.' } },
    { app: { zh: '专注助手', en: 'Focus' }, title: { zh: '专注会话已结束', en: 'Focus session ended' }, body: { zh: '已完成 2 个番茄钟，继续保持节奏。', en: 'Two focus blocks completed. Keep the rhythm.' } },
  ],
  im: [
    { app: { zh: '微信', en: 'WeChat' }, title: { zh: '设计评审群 · 3 条新消息', en: 'Design review · 3 new messages' }, body: { zh: 'Mira：新版圆环稿已上传，看一下内环光丝的疏密。', en: 'Mira: the new ring pass is uploaded — check filament density.' } },
    { app: { zh: '飞书', en: 'Feishu' }, title: { zh: '陆航 提到了你', en: 'Lu Hang mentioned you' }, body: { zh: '今晚 20:00 前确认 v1.0 上架清单，重点看性能项。', en: 'Confirm the v1.0 release checklist before 20:00, focus on performance.' } },
    { app: { zh: 'Slack', en: 'Slack' }, title: { zh: '#orbital-hud · 2 条新消息', en: '#orbital-hud · 2 new messages' }, body: { zh: 'devon：companion 的 WebSocket 已经切到 127.0.0.1。', en: 'devon: companion WebSocket is now bound to 127.0.0.1.' } },
    { app: { zh: '微信', en: 'WeChat' }, title: { zh: '陈屿', en: 'Chen Yu' }, body: { zh: '明天上午的桌面 UI 走查改到 10:30，可以吗？', en: 'Can we move tomorrow’s desktop UI walkthrough to 10:30?' } },
  ],
  mail: [
    { app: { zh: 'Outlook', en: 'Outlook' }, title: { zh: '财务部 · 周度报表已送达', en: 'Finance · weekly report delivered' }, body: { zh: '请查收本周预算执行表，抄送 lin.yu@example.com。', en: 'Weekly budget report attached, cc lin.yu@example.com.' } },
    { app: { zh: 'Outlook', en: 'Outlook' }, title: { zh: 'Steamworks · 发行检查', en: 'Steamworks · release check' }, body: { zh: '请确认创意工坊页面的年龄分级与预览图。', en: 'Please confirm the age rating and preview image on the Workshop page.' } },
    { app: { zh: '邮件', en: 'Mail' }, title: { zh: '订阅摘要 · 5 封未读', en: 'Digest · 5 unread' }, body: { zh: '包含设计系统月报、硬件周报与两封订阅。', en: 'Includes design system monthly, hardware weekly and two subscriptions.' } },
  ],
  calendar: [
    { app: { zh: '日历', en: 'Calendar' }, title: { zh: '设计评审 · ORBIT-3', en: 'Design review · ORBIT-3' }, body: { zh: '圆环动效与状态色走查，时长 45 分钟。', en: 'Ring motion and semantic colours walkthrough, 45 min.' }, dueInMs: 21 * 60_000 },
    { app: { zh: '日历', en: 'Calendar' }, title: { zh: '版本冻结 · Live HUD 1.0', en: 'Code freeze · Live HUD 1.0' }, body: { zh: '确认构建产物与创意工坊素材。', en: 'Confirm build artifacts and Workshop assets.' }, dueInMs: 53 * 60_000 },
    { app: { zh: '日历', en: 'Calendar' }, title: { zh: '伴侣采集器联调', en: 'Companion integration' }, body: { zh: 'GPU 计数器与 WebSocket 重连测试。', en: 'GPU counters and WebSocket reconnect test.' }, dueInMs: 96 * 60_000 },
  ],
  clipboard: [
    { app: { zh: '剪贴板', en: 'Clipboard' }, title: { zh: '已复制到剪贴板', en: 'Copied to clipboard' }, body: { zh: '[URL] https://orbital.invalid/docs/preset-schema', en: '[URL] https://orbital.invalid/docs/preset-schema' } },
    { app: { zh: '剪贴板', en: 'Clipboard' }, title: { zh: '已复制到剪贴板', en: 'Copied to clipboard' }, body: { zh: '[CODE] const ring = ctx.arc(cx, cy, r, 0, Math.PI * 2);', en: '[CODE] const ring = ctx.arc(cx, cy, r, 0, Math.PI * 2);' } },
    { app: { zh: '剪贴板', en: 'Clipboard' }, title: { zh: '已复制到剪贴板', en: 'Copied to clipboard' }, body: { zh: '[TEXT] 联系邮箱 ops@orbital.example，电话 13800138000', en: '[TEXT] Contact ops@orbital.example or call 13800138000' } },
  ],
  task: [
    { app: { zh: '任务计划', en: 'Task Scheduler' }, title: { zh: '后台任务完成', en: 'Background task finished' }, body: { zh: '索引重建完成，共处理 12,480 项。', en: 'Index rebuild completed, 12,480 items processed.' } },
    { app: { zh: '构建助手', en: 'Build Helper' }, title: { zh: '夜间同步已排队', en: 'Nightly sync queued' }, body: { zh: '将在系统空闲 5 分钟后开始。', en: 'Starts after five minutes of system idle.' } },
  ],
  download: [
    { app: { zh: '下载器', en: 'Downloader' }, title: { zh: '下载完成', en: 'Download complete' }, body: { zh: 'orbital-assets-pack.zip · 248 MB · 12.4 MB/s', en: 'orbital-assets-pack.zip · 248 MB · 12.4 MB/s' } },
    { app: { zh: '下载器', en: 'Downloader' }, title: { zh: '下载校验完成', en: 'Download verified' }, body: { zh: 'SHA-256 匹配，资源包已可导入。', en: 'SHA-256 matched, the package is ready to import.' } },
  ],
  build: [
    { app: { zh: 'CI Pipeline', en: 'CI Pipeline' }, title: { zh: '构建完成 · orbital-hud', en: 'Build passed · orbital-hud' }, body: { zh: 'v{version} · 3 分 12 秒 · 0 错误 0 警告', en: 'v{version} · 3m 12s · 0 errors, 0 warnings' } },
    { app: { zh: 'CI Pipeline', en: 'CI Pipeline' }, title: { zh: '构建失败 · Critical', en: 'Build failed · Critical' }, body: { zh: '发布流水线失败：预设校验未通过，请紧急处理。', en: 'Release pipeline failed: preset validation failed, handle now.' }, severity: 'critical', critical: true },
  ],
  security: [
    { app: { zh: '安全中心', en: 'Security Center' }, title: { zh: '凭据库已锁定', en: 'Vault locked' }, body: { zh: '1Password 会话已超时并锁定。', en: '1Password session timed out and locked.' } },
    { app: { zh: '端点防护', en: 'Endpoint Guard' }, title: { zh: '高风险行为已阻断 · Critical', en: 'High-risk action blocked · Critical' }, body: { zh: '检测到未签名进程尝试写入启动项，已紧急隔离。', en: 'An unsigned process tried to write a startup entry and was isolated.' }, severity: 'critical', critical: true },
  ],
  media: [
    { app: { zh: '媒体链路', en: 'Media Link' }, title: { zh: '正在播放 · Aurora Drift', en: 'Now playing · Aurora Drift' }, body: { zh: 'CLT Sound Lab · ORBITAL SESSIONS // 01', en: 'CLT Sound Lab · ORBITAL SESSIONS // 01' } },
  ],
};

const TEMPLATE_ORDER: Exclude<BucketKey, 'reserve' | 'system'>[] = [
  'notification', 'im', 'mail', 'clipboard', 'task', 'download', 'build', 'calendar', 'security', 'notification', 'im', 'media',
];

export interface SimStep {
  snapshotDue: boolean;
  snapshot: TelemetrySnapshot;
  events: HudEvent[];
}

export class Simulator {
  private t = 0; // simulated seconds since activation
  private nextSnapshotAt = 0;
  private nextEventAt = 0;
  private eventCounter = 0;
  private templateIndex = 0;
  private nextCriticalAt = 11;
  private snapshot: TelemetrySnapshot;
  private hostBaseUptime: number;
  private idPrefix: string;

  constructor(private lang: Language) {
    this.hostBaseUptime = 4 * 3600 + 12 * 60;
    this.idPrefix = `sim-${Date.now().toString(36)}`;
    this.snapshot = this.buildSnapshot(Date.now(), 0);
  }

  setLanguage(lang: Language): void {
    this.lang = lang;
  }

  /** Called once when telemetry first falls back to simulation (or at boot). */
  start(nowMs: number, withBacklog = true): HudEvent[] {
    this.nextSnapshotAt = 0;
    this.nextEventAt = 1.2;
    this.eventCounter = 0;
    this.nextCriticalAt = 9.5;
    if (!withBacklog) return [];
    const backlog: HudEvent[] = [];
    const now = nowMs;
    const specs: Array<[Exclude<BucketKey, 'reserve' | 'system'>, number, number]> = [
      ['mail', 168_000, 0],
      ['download', 121_000, 0],
      ['im', 86_000, 0],
      ['build', 54_000, 0],
      ['calendar', 33_000, 0],
      ['notification', 17_000, 0],
    ];
    specs.forEach(([bucket, age, tplIndex], i) => {
      const tpl = EVENT_TEMPLATES[bucket][tplIndex % EVENT_TEMPLATES[bucket].length];
      backlog.push(this.makeEvent(bucket, tpl, now - age, `${this.idPrefix}-b${i}`));
    });
    return backlog;
  }

  private makeEvent(bucket: Exclude<BucketKey, 'reserve' | 'system'>, tpl: EventTemplate, ts: number, id: string): HudEvent {
    const templateKey = `${bucket}.${EVENT_TEMPLATES[bucket].indexOf(tpl)}`;
    const app = localizedTemplateText(this.lang, templateKey, 0, tpl.app);
    const title = localizedTemplateText(this.lang, templateKey, 1, tpl.title);
    const body = localizedTemplateText(this.lang, templateKey, 2, tpl.body).replaceAll('{version}', APP_VERSION);
    return {
      id,
      ts,
      bucket,
      app,
      title,
      body,
      severity: tpl.severity ?? (bucket === 'security' ? 'warning' : 'info'),
      origin: 'sim',
      ...(tpl.dueInMs ? { dueAt: ts + tpl.dueInMs } : {}),
    };
  }

  private spike(t: number, period: number, width: number): number {
    const x = ((t % period) + period) % period;
    if (x > width) return 0;
    return Math.sin((x / width) * Math.PI);
  }

  advance(nowMs: number, elapsed: number, lang: Language): SimStep {
    if (lang !== this.lang) this.lang = lang;
    this.t += elapsed;
    const events: HudEvent[] = [];
    let snapshotDue = false;

    if (this.t >= this.nextSnapshotAt) {
      this.nextSnapshotAt = this.t + 1;
      this.snapshot = this.buildSnapshot(nowMs, this.t);
      snapshotDue = true;
    }

    if (this.t >= this.nextEventAt) {
      this.emitNextEvent(nowMs, events);
      // deterministic but human-looking spacing, never faster than ~1.8s
      const spacing = 2.2 + hash(this.eventCounter * 3.13 + 0.7) * 2.3;
      this.nextEventAt = Math.max(this.nextEventAt + spacing, this.t + 0.7);
    }
    if (this.t >= this.nextCriticalAt) {
      this.nextCriticalAt = this.t + 42 + hash(this.t * 1.7) * 14;
      const bucket = hash(this.t * 5.3) > 0.45 ? 'security' : 'build';
      const tpl = EVENT_TEMPLATES[bucket].find((x) => x.critical) ?? EVENT_TEMPLATES[bucket][0];
      events.push(this.makeEvent(bucket, tpl, nowMs, `${this.idPrefix}-c${this.eventCounter++}`));
    }
    return { snapshotDue, snapshot: this.snapshot, events };
  }

  private emitNextEvent(nowMs: number, out: HudEvent[]): void {
    const bucket = TEMPLATE_ORDER[this.templateIndex % TEMPLATE_ORDER.length];
    const pool = EVENT_TEMPLATES[bucket];
    // Avoid showing the critical build template in the regular rotation.
    const normal = pool.filter((tpl) => !tpl.critical || bucket !== 'build');
    const usable = normal.length ? normal : pool;
    const tpl = usable[Math.floor(hash(this.eventCounter * 9.17 + this.templateIndex) * usable.length) % usable.length];
    this.templateIndex += 1;
    out.push(this.makeEvent(bucket, tpl, nowMs, `${this.idPrefix}-e${this.eventCounter++}`));
  }

  private buildSnapshot(nowMs: number, t: number): TelemetrySnapshot {
    const cpuSpike = this.spike(t, 57, 2.6) * 62;
    const gpuSpike = this.spike(t + 13, 71, 2.2) * 66;
    const cpuLoad = clamp(24 + 9 * Math.sin(t * 0.21) + 5 * Math.sin(t * 0.77 + 1.3) + 3 * Math.sin(t * 2.2) + cpuSpike, 3, 97);
    const gpuLoad = clamp(19 + 8 * Math.sin(t * 0.17 + 2) + 4 * Math.sin(t * 0.61 + 0.6) + gpuSpike, 2, 98);
    const memUsedPct = clamp(38.5 + 4.2 * Math.sin(t * 0.031) + 1.2 * Math.sin(t * 0.43 + 1), 20, 82);
    const totalMem = 48 * GIB;
    const memUsed = totalMem * (memUsedPct / 100);
    const diskTotal = 1024 * GIB;
    const diskUsedPct = 43.8;
    const diskRead = (18 + 14 * Math.abs(Math.sin(t * 0.41)) + 55 * Math.max(0, Math.sin(t * 0.23 + 2)) ** 3) * MIB;
    const diskWrite = (7 + 8 * Math.abs(Math.sin(t * 0.33 + 1)) + 28 * Math.max(0, Math.sin(t * 0.19 + 0.4)) ** 4) * MIB;
    const burst = Math.max(0, Math.sin(t * 0.11 + 0.6)) ** 6;
    const netDown = (0.8 + 2.6 * Math.abs(Math.sin(t * 0.37)) + 5.8 * burst + 0.8 * Math.abs(Math.sin(t * 1.9))) * MIB;
    const netUp = (0.25 + 0.9 * Math.abs(Math.sin(t * 0.29 + 1.4)) + 1.5 * burst + 0.3 * Math.abs(Math.sin(t * 2.3))) * MIB;
    const netLatency = clamp(15 + 4.5 * Math.sin(t * 0.23) + 1.6 * Math.sin(t * 1.1) + this.spike(t + 5, 64, 3) * 190, 6, 420);
    const netJitter = clamp(2.1 + 1.4 * Math.abs(Math.sin(t * 0.53)) + (netLatency > 80 ? 12 : 0), 0.4, 60);
    const netLoss = clamp((Math.sin(t * 0.07 + 1.2) - 0.84) * 16, 0, 8);
    const tcpEstablished = 24 + Math.round(3 * Math.abs(Math.sin(t * 0.17)));
    const tcpListen = 18;
    const tcpTimeWait = 4 + Math.round(2 * Math.abs(Math.sin(t * 0.31)));
    const tcpOther = 3;
    const tcpConnections = tcpEstablished + tcpListen + tcpTimeWait + tcpOther;
    const rxPps = Math.round(92 + 48 * Math.abs(Math.sin(t * 0.37)) + netDown / MIB * 160);
    const txPps = Math.round(54 + 36 * Math.abs(Math.sin(t * 0.29 + 1.4)) + netUp / MIB * 180);
    const rxBytes = Math.round(18 * GIB + t * 0.42 * MIB + Math.abs(Math.sin(t * 0.37)) * 48 * MIB);
    const txBytes = Math.round(4 * GIB + t * 0.11 * MIB + Math.abs(Math.sin(t * 0.29 + 1.4)) * 12 * MIB);
    const cpuTemp = clamp(46 + cpuLoad * 0.24 + 1.2 * Math.sin(t * 0.31), 35, 96);
    const gpuTemp = clamp(42 + gpuLoad * 0.27 + 1.1 * Math.sin(t * 0.27 + 1.7), 33, 96);
    const vram = clamp(28 + gpuLoad * 0.38 + 2 * Math.sin(t * 0.07), 8, 97);
    const processes = this.buildProcesses(t, cpuLoad, gpuLoad, driveBps(cpuLoad, gpuLoad));
    const ports = [
      { port: 443, proto: 'TCP', count: 7 + Math.round(2 * Math.abs(Math.sin(t * 0.21))) },
      { port: 5228, proto: 'TCP', count: 2 + Math.round(Math.abs(Math.sin(t * 0.37))) },
      { port: 5353, proto: 'UDP', count: 2 },
      { port: 17890, proto: 'TCP', count: 1 },
      { port: 3000, proto: 'TCP', count: Math.abs(Math.sin(t * 0.09)) > 0.35 ? 2 : 0 },
    ].filter((p) => p.count > 0);
    const portCount = 28 + Math.round(7 * Math.abs(Math.sin(t * 0.19))) + ports.reduce((a, p) => a + p.count, 0);
    const activeWindows = [
      { app: 'Wallpaper Engine', title: 'CLT // ORBITAL — Live Overview' },
      { app: 'Code.exe', title: 'clt-orbital-hud — Preset Studio' },
      { app: 'msedge.exe', title: 'Wallpaper Engine Designer Documentation' },
      { app: 'explorer.exe', title: 'Desktop' },
    ];
    const activeWindow = activeWindows[Math.floor(t / 14) % activeWindows.length];

    return {
      ts: nowMs,
      source: 'sim',
      host: {
        hostname: 'SIM-NODE-07',
        os: 'Windows 11 · Simulated Fallback',
        arch: 'x64',
        uptimeSec: this.hostBaseUptime + t,
        cpuModel: 'VIRTUAL OCTA-CORE · 16 THREADS',
        cores: 8,
        threads: 16,
        totalMemBytes: totalMem,
        gpuModel: 'SIM-GPU // 12 GB',
        gpuMemBytes: 12 * GIB,
        diskLabel: 'SIM C:',
        account: 'operator',
        ip: '192.168.1.42',
      },
      metrics: {
        cpuLoad: round(cpuLoad, 1),
        // Core-level values and ranked live process samples are intentionally
        // not synthesized; those live-only sources show "--" on simulated data.
        cpuCoreLoads: [],
        cpuTemp: round(cpuTemp, 1),
        cpuFreqGhz: round(4.15 + 0.35 * Math.sin(t * 0.45) + cpuLoad * 0.004, 2),
        gpuLoad: round(gpuLoad, 1),
        gpuTemp: round(gpuTemp, 1),
        gpuVramUsedPct: round(vram, 1),
        memUsedPct: round(memUsedPct, 1),
        memUsedBytes: memUsed,
        memTotalBytes: totalMem,
        diskUsedPct,
        diskUsedBytes: diskTotal * (diskUsedPct / 100),
        diskTotalBytes: diskTotal,
        diskReadBps: diskRead,
        diskWriteBps: diskWrite,
        netDownBps: netDown,
        netUpBps: netUp,
        netLatencyMs: round(netLatency, 1),
        netJitterMs: round(netJitter, 1),
        batteryPct: 84,
        processCount: 238 + Math.round(14 * Math.abs(Math.sin(t * 0.13))) + Math.round(6 * Math.sin(t * 0.41)),
        portCount,
      },
      processes,
      network: {
        iface: 'Ethernet · 2.5 GbE',
        mode: 'direct',
        detail: 'SIM-GATEWAY // 192.168.1.1',
        ports,
        adapter: 'Simulated 2.5GbE Adapter',
        ipv4: '192.168.1.42',
        prefixLength: 24,
        gateway: '192.168.1.1',
        dns: ['192.168.1.1', '1.1.1.1'],
        linkSpeedMbps: 2500,
        linkStatus: 'Up',
        rxBytes,
        txBytes,
        rxPackets: Math.round(rxBytes / 1180),
        txPackets: Math.round(txBytes / 940),
        rxPps,
        txPps,
        rxErrors: 0,
        txErrors: 0,
        rxDropped: Math.round(netLoss > 1 ? 2 : 0),
        txDropped: 0,
        utilPct: round(Math.max(netDown, netUp) / (2500 * 125_000) * 100, 3),
        lossPct: round(netLoss, 1),
        latencyMinMs: round(Math.max(0, netLatency - 1.2), 1),
        latencyAvgMs: round(netLatency + 0.4, 1),
        latencyMaxMs: round(netLatency + 2.8, 1),
        latencyTarget: '192.168.1.1',
        tcpConnections,
        tcpEstablished,
        tcpListen,
        tcpTimeWait,
        tcpOther,
        udpEndpoints: 9 + Math.round(2 * Math.abs(Math.sin(t * 0.21))),
      },
      activeWindow,
    };
  }

  private buildProcesses(t: number, cpuLoad: number, gpuLoad: number, ioBps: number): ProcessInfo[] {
    const rendererName = createT(this.lang)('sim_process_renderer');
    const items: Array<[string, number, number, number]> = [
      ['Wallpaper Engine', 2.8 + 1.7 * Math.abs(Math.sin(t * 0.29)), 1.8, 920],
      [rendererName, 1.4 + 0.8 * Math.abs(Math.sin(t * 0.43 + 1)), 0.9, 480],
      ['Code.exe', 4.6 + 2.3 * Math.abs(Math.sin(t * 0.37 + 0.4)) + (cpuLoad > 60 ? 5.5 : 0), 3.1, 1680],
      ['msedge.exe', 2.2 + 1.2 * Math.abs(Math.sin(t * 0.31 + 2)), 2.6, 1390],
      ['dwm.exe', 0.9 + 0.5 * Math.abs(Math.sin(t * 0.23)), 0.8, 420],
      ['explorer.exe', 0.4 + 0.3 * Math.abs(Math.sin(t * 0.19 + 1)), 0.6, 310],
      ['clt-companion', 0.3 + 0.4 * Math.abs(Math.sin(t * 0.7)), 0.2, 82],
      ['SearchIndexer.exe', 0.2 + ioBps / 90_000_000, 0.5, 260],
      ['Terminal.exe', 0.6 + 0.4 * Math.abs(Math.sin(t * 0.51 + 2)), 0.4, 190],
    ];
    return items
      .map(([name, cpu, memPct, memMb], i) => ({
        pid: 1200 + i * 337 + (i % 3) * 17,
        name,
        cpu: round(Math.max(0.1, cpu * (1 + (gpuLoad > 70 ? 0.1 : 0))), 1),
        memPct,
        memMb: Math.round(memMb + 12 * Math.sin(t * 0.3 + i)),
      }))
      .sort((a, b) => b.cpu - a.cpu)
      .slice(0, 7);
  }
}

function driveBps(cpuLoad: number, gpuLoad: number): number {
  return (cpuLoad + gpuLoad) * MIB * 0.42;
}

/** Process CPU in simulation (used when a slot is bound to a process name). */
export function simulatedProcessCpu(snapshot: TelemetrySnapshot, processName: string): number {
  const wanted = processName.toLowerCase().replace(/\.exe$/, '');
  const proc = snapshot.processes.find((p) => p.name.toLowerCase().replace(/\.exe$/, '') === wanted);
  return proc ? proc.cpu : 0;
}

export const SIMULATED_EVENT_BUCKETS: BucketKey[] = [
  'notification', 'im', 'mail', 'calendar', 'clipboard', 'task', 'download', 'build', 'security', 'media',
];

export type { SlotBinding };
