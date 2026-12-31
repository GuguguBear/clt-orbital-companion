/**
 * Local, account-free event generation from real companion telemetry.
 *
 * These alerts are real observations (not simulated template events). They use
 * the existing `security` event bucket so no new Wallpaper Engine property or
 * event bucket type is required. HUD privacy masking still applies to titles
 * and bodies after they are delivered.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** @typedef {'warning' | 'critical'} LocalEventSeverity */
/** @typedef {{ id: string, ts: number, bucket: 'security', app: string, title: string, body: string, severity: LocalEventSeverity }} LocalEvent */

const RULES = [
  {
    key: 'cpu-load',
    metric: 'cpuLoad',
    threshold: 90,
    release: 75,
    samples: 3,
    cooldownMs: 10 * MINUTE,
    severity: 'warning',
    title: (value, lang) => (lang === 'zh' ? `CPU 持续高负载 · ${value}%` : `Sustained CPU load · ${value}%`),
    body: (_value, sampleCount, lang) => (lang === 'zh'
      ? `连续 ${sampleCount} 个采样高于 90% 阈值。`
      : `${sampleCount} consecutive samples above the 90% threshold.`),
  },
  {
    key: 'cpu-temp',
    metric: 'cpuTemp',
    threshold: 88,
    release: 80,
    samples: 2,
    cooldownMs: 15 * MINUTE,
    severity: 'warning',
    title: (value, lang) => (lang === 'zh' ? `CPU 温度偏高 · ${value}°C` : `High CPU temperature · ${value}°C`),
    body: (_value, sampleCount, lang) => (lang === 'zh'
      ? `连续 ${sampleCount} 个采样达到 88°C 阈值。`
      : `${sampleCount} consecutive samples at or above 88°C.`),
  },
  {
    key: 'memory',
    metric: 'memUsedPct',
    threshold: 92,
    release: 85,
    samples: 3,
    cooldownMs: 10 * MINUTE,
    severity: 'warning',
    title: (value, lang) => (lang === 'zh' ? `内存占用过高 · ${value}%` : `High memory usage · ${value}%`),
    body: (_value, sampleCount, lang) => (lang === 'zh'
      ? `连续 ${sampleCount} 个采样高于 92% 阈值。`
      : `${sampleCount} consecutive samples above the 92% threshold.`),
  },
  {
    key: 'disk',
    metric: 'diskUsedPct',
    threshold: 95,
    release: 92,
    samples: 2,
    cooldownMs: 6 * HOUR,
    severity: 'critical',
    title: (value, lang) => (lang === 'zh' ? `磁盘剩余空间不足 · 已用 ${value}%` : `Low disk space · ${value}% used`),
    body: (_value, sampleCount, lang) => (lang === 'zh'
      ? `连续 ${sampleCount} 个采样达到 95% 已用阈值。`
      : `${sampleCount} consecutive samples at or above 95% used.`),
  },
];

function finiteMetric(snapshot, metric) {
  const value = snapshot?.metrics?.[metric];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export class HealthEventMonitor {
  constructor(options = {}) {
    this.language = options.language === 'zh' ? 'zh' : 'en';
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    this.gapResetMs = Number.isFinite(options.gapResetMs) ? Math.max(0, options.gapResetMs) : 60 * 1000;
    this.lastSnapshotAt = 0;
    this.sequence = 0;
    /** @type {Map<string, { count: number, latched: boolean, lastEventAt: number }>} */
    this.state = new Map(RULES.map((rule) => [rule.key, { count: 0, latched: false, lastEventAt: -Infinity }]));
  }

  reset() {
    for (const item of this.state.values()) {
      item.count = 0;
      item.latched = false;
    }
    this.lastSnapshotAt = 0;
  }

  /**
   * @param {{ source?: string, metrics?: Record<string, unknown> }} snapshot
   * @param {number} [now]
   * @returns {LocalEvent[]}
   */
  ingest(snapshot, now = this.now()) {
    if (!snapshot || snapshot.source !== 'live' || !Number.isFinite(now)) return [];
    if (this.lastSnapshotAt && now - this.lastSnapshotAt > this.gapResetMs) {
      for (const item of this.state.values()) {
        item.count = 0;
        item.latched = false;
      }
    }
    this.lastSnapshotAt = now;
    const events = [];
    for (const rule of RULES) {
      const item = this.state.get(rule.key);
      const value = finiteMetric(snapshot, rule.metric);
      if (value === null) {
        item.count = 0;
        item.latched = false;
        continue;
      }
      if (value < rule.release) {
        item.count = 0;
        item.latched = false;
        continue;
      }
      if (value < rule.threshold) {
        if (!item.latched) item.count = 0;
        continue;
      }
      if (item.latched) continue;
      item.count += 1;
      if (item.count < rule.samples) continue;
      if (now - item.lastEventAt < rule.cooldownMs) continue;
      item.latched = true;
      item.lastEventAt = now;
      const shown = Math.round(value * 10) / 10;
      this.sequence += 1;
      events.push({
        id: `local-health-${rule.key}-${now.toString(36)}-${this.sequence.toString(36)}`,
        ts: now,
        bucket: 'security',
        app: 'CLT Monitor',
        title: rule.title(shown, this.language).slice(0, 240),
        body: rule.body(shown, rule.samples, this.language).slice(0, 600),
        severity: rule.severity,
      });
    }
    return events;
  }
}

export const LOCAL_HEALTH_RULE_KEYS = Object.freeze(RULES.map((rule) => rule.key));
