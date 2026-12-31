import type {
  NetAuditAdapter,
  NetAuditDnsCheck,
  NetAuditDnsLookup,
  NetAuditProvider,
  NetAuditResult,
  NetQualityResult,
  NetQualitySample,
  NextTraceHop,
  NextTraceResult,
  NextTraceStatus,
} from '../shared/types';

type Rec = Record<string, unknown>;

const rec = (value: unknown): Rec | null => (
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Rec) : null
);

const str = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text ? text.slice(0, max) : undefined;
};

const strList = (value: unknown, maxItems: number, maxLength: number): string[] => (
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
        .map((item) => item.slice(0, maxLength))
        .filter(Boolean)
        .slice(0, maxItems)
    : []
);

const num = (value: unknown, min: number, max: number): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.max(min, Math.min(max, value));
};

const nullableNum = (value: unknown, min: number, max: number): number | null => {
  const n = num(value, min, max);
  return n === undefined ? null : n;
};

const stamp = (value: unknown): number => num(value, 0, 8_640_000_000_000_000) ?? Date.now();

function sanitizeProvider(raw: unknown): NetAuditProvider | null {
  const value = rec(raw);
  if (!value) return null;
  const id = str(value.id, 32) ?? 'provider';
  const provider = str(value.provider, 48) ?? id;
  return {
    id,
    provider,
    ok: value.ok === true,
    error: str(value.error, 48),
    ip: str(value.ip, 64),
    family: str(value.family, 16),
    countryCode: str(value.countryCode, 12),
    country: str(value.country, 80),
    region: str(value.region, 80),
    city: str(value.city, 80),
    isp: str(value.isp, 120),
    org: str(value.org, 120),
    asn: str(value.asn, 24),
    connectionType: str(value.connectionType, 32),
    domain: str(value.domain, 100),
    note: str(value.note, 200),
  };
}

function sanitizeAdapter(raw: unknown): NetAuditAdapter | null {
  const value = rec(raw);
  if (!value) return null;
  const name = str(value.name, 120) ?? '';
  const description = str(value.description, 160) ?? '';
  if (!name && !description) return null;
  return {
    name,
    description,
    ipv4: strList(value.ipv4, 4, 64),
    ipv6: strList(value.ipv6, 4, 64),
    gateway: str(value.gateway, 64) ?? '',
    tunnel: value.tunnel === true,
  };
}

function sanitizeDnsLookup(raw: unknown): NetAuditDnsLookup | undefined {
  const value = rec(raw);
  if (!value) return undefined;
  return {
    ok: value.ok === true,
    ip: str(value.ip, 64),
    countryCode: str(value.countryCode, 12),
    country: str(value.country, 80),
    asn: str(value.asn, 24),
    org: str(value.org, 120),
    connectionType: str(value.connectionType, 32),
  };
}

function sanitizeDnsCheck(raw: unknown): NetAuditDnsCheck | null {
  const value = rec(raw);
  if (!value) return null;
  const server = str(value.server, 64);
  if (!server) return null;
  return {
    server,
    ok: value.ok === true,
    resolverIp: str(value.resolverIp, 64),
    error: str(value.error, 48),
    lookup: sanitizeDnsLookup(value.lookup),
  };
}

export function sanitizeNetAuditResult(raw: unknown): NetAuditResult | null {
  const value = rec(raw);
  if (!value) return null;
  const localRaw = rec(value.local) ?? {};
  const proxyRaw = rec(value.proxy);
  const envRaw = rec(proxyRaw?.env) ?? {};
  const providers = Array.isArray(value.providers)
    ? value.providers.map(sanitizeProvider).filter((item): item is NetAuditProvider => Boolean(item)).slice(0, 8)
    : [];
  const adapters = Array.isArray(localRaw.adapters)
    ? localRaw.adapters.map(sanitizeAdapter).filter((item): item is NetAuditAdapter => Boolean(item)).slice(0, 10)
    : [];
  const dns = Array.isArray(value.dns)
    ? value.dns.map(sanitizeDnsCheck).filter((item): item is NetAuditDnsCheck => Boolean(item)).slice(0, 8)
    : [];
  const envText = (v: unknown): string | null => str(v, 200) ?? null;
  return {
    generatedAt: stamp(value.generatedAt),
    dryRun: value.dryRun === true,
    providers,
    local: {
      iface: str(localRaw.iface, 200) ?? '',
      adapter: str(localRaw.adapter, 200) ?? '',
      alias: str(localRaw.alias, 120) ?? '',
      ipv4: str(localRaw.ipv4, 64) ?? '',
      gateway: str(localRaw.gateway, 64) ?? '',
      dns: strList(localRaw.dns, 6, 64),
      mode: str(localRaw.mode, 24) ?? 'unknown',
      linkStatus: str(localRaw.linkStatus, 24) ?? '',
      linkSpeedMbps: nullableNum(localRaw.linkSpeedMbps, 0, 1_000_000),
      routeSourceIpv4: str(localRaw.routeSourceIpv4, 64) ?? null,
      routeSourceIpv6: str(localRaw.routeSourceIpv6, 64) ?? null,
      adapters,
    },
    proxy: {
      env: {
        http: envText(envRaw.http),
        https: envText(envRaw.https),
        all: envText(envRaw.all),
        noProxy: envText(envRaw.noProxy),
      },
      wininetEnabled: proxyRaw?.wininetEnabled === true,
      wininetServer: str(proxyRaw?.wininetServer, 200) ?? '',
      autoConfigUrl: str(proxyRaw?.autoConfigUrl, 200) ?? '',
    },
    dns,
  };
}

function sanitizeQualitySample(raw: unknown): NetQualitySample | null {
  const value = rec(raw);
  if (!value) return null;
  const target = str(value.target, 253);
  if (!target) return null;
  return {
    id: str(value.id, 24) ?? 'custom',
    target,
    ok: value.ok === true,
    reason: str(value.reason, 48),
    sent: num(value.sent, 0, 1000),
    received: num(value.received, 0, 1000),
    lossPct: nullableNum(value.lossPct, 0, 100),
    minMs: nullableNum(value.minMs, 0, 3_600_000),
    avgMs: nullableNum(value.avgMs, 0, 3_600_000),
    maxMs: nullableNum(value.maxMs, 0, 3_600_000),
    jitterMs: nullableNum(value.jitterMs, 0, 3_600_000),
    sourceIp: str(value.sourceIp, 64) ?? null,
  };
}

export function sanitizeNetQualityResult(raw: unknown): NetQualityResult | null {
  const value = rec(raw);
  if (!value) return null;
  const samples = Array.isArray(value.samples)
    ? value.samples.map(sanitizeQualitySample).filter((item): item is NetQualitySample => Boolean(item)).slice(0, 8)
    : [];
  return { generatedAt: stamp(value.generatedAt), dryRun: value.dryRun === true, samples };
}

function sanitizeHop(raw: unknown): NextTraceHop | null {
  const value = rec(raw);
  if (!value) return null;
  return {
    ttl: num(value.ttl, 0, 255) ?? 0,
    sent: num(value.sent, 0, 64) ?? 0,
    received: num(value.received, 0, 64) ?? 0,
    lossPct: num(value.lossPct, 0, 100) ?? 100,
    ip: str(value.ip, 64),
    hostname: str(value.hostname, 120),
    minMs: num(value.minMs, 0, 120_000),
    avgMs: num(value.avgMs, 0, 120_000),
    maxMs: num(value.maxMs, 0, 120_000),
    jitterMs: num(value.jitterMs, 0, 120_000),
    asn: str(value.asn, 24),
    country: str(value.country, 80),
    countryEn: str(value.countryEn, 80),
    prov: str(value.prov, 80),
    city: str(value.city, 80),
    isp: str(value.isp, 120),
    owner: str(value.owner, 120),
  };
}

export function sanitizeNextTraceResult(raw: unknown): NextTraceResult | null {
  const value = rec(raw);
  if (!value) return null;
  const target = str(value.target, 253) ?? '';
  const hops = Array.isArray(value.hops)
    ? value.hops.map(sanitizeHop).filter((item): item is NextTraceHop => Boolean(item)).slice(0, 64)
    : [];
  return {
    generatedAt: stamp(value.generatedAt),
    dryRun: value.dryRun === true,
    target,
    geo: value.geo === true,
    hops,
    stopReason: str(value.stopReason, 80),
    stopHop: num(value.stopHop, 0, 255) ?? null,
  };
}

export function sanitizeNextTraceStatus(raw: unknown): NextTraceStatus | null {
  const value = rec(raw);
  if (!value) return null;
  return {
    available: value.available === true,
    version: str(value.version, 100) ?? '',
    dryRun: value.dryRun === true,
    reason: str(value.reason, 48),
  };
}

export type NetAuditTone = 'info' | 'notice' | 'warning' | 'good';

export interface NetAuditSignal {
  key: string;
  tone: NetAuditTone;
  detail?: string;
}

const unique = (values: string[]): string[] => Array.from(new Set(values.filter(Boolean)));

const isPrivateAddress = (ip: string): boolean => {
  const value = ip.trim().toLowerCase();
  if (!value) return false;
  if (value === '::1' || value.startsWith('fc') || value.startsWith('fd') || value.startsWith('fe80')) return true;
  if (value.startsWith('127.') || value.startsWith('10.') || value.startsWith('169.254.') || value.startsWith('192.168.')) return true;
  const match = /^172\.(\d+)\./.exec(value);
  return Boolean(match && Number(match[1]) >= 16 && Number(match[1]) <= 31);
};

/**
 * These are evidence signals, not a VPN verdict. Different services maintain
 * different VPN/proxy lists and may weigh datacenter ownership differently.
 */
export function deriveNetAuditSignals(audit: NetAuditResult): NetAuditSignal[] {
  const signals: NetAuditSignal[] = [];
  const env = audit.proxy.env;
  if (env.http || env.https || env.all) signals.push({ key: 'net_signal_proxy_env', tone: 'warning' });
  if (audit.proxy.wininetEnabled) signals.push({ key: 'net_signal_wininet', tone: 'warning' });
  if (audit.proxy.autoConfigUrl) signals.push({ key: 'net_signal_pac', tone: 'notice' });
  const tunnels = audit.local.adapters.filter((adapter) => adapter.tunnel);
  if (tunnels.length) {
    signals.push({
      key: 'net_signal_tunnel_adapter',
      tone: 'notice',
      detail: tunnels.map((adapter) => adapter.name || adapter.description).join(' · '),
    });
  }
  const okProviders = audit.providers.filter((provider) => provider.ok && provider.ip);
  const exitIps = unique(okProviders.map((provider) => provider.ip ?? ''));
  if (exitIps.length > 1) {
    signals.push({ key: 'net_signal_exit_inconsistent', tone: 'notice', detail: exitIps.slice(0, 4).join(' · ') });
  }
  const hosting = okProviders.filter((provider) => provider.connectionType === 'hosting');
  if (hosting.length) {
    signals.push({
      key: 'net_signal_exit_hosting',
      tone: 'notice',
      detail: unique(hosting.map((provider) => `${provider.provider}${provider.org ? ` · ${provider.org}` : ''}`)).slice(0, 3).join(' · '),
    });
  }
  if (audit.local.ipv4 && exitIps.length && !exitIps.includes(audit.local.ipv4)) {
    signals.push({ key: 'net_signal_exit_private_mismatch', tone: 'info' });
  }
  if (audit.local.ipv4 && audit.local.routeSourceIpv4 && audit.local.routeSourceIpv4 !== audit.local.ipv4) {
    signals.push({ key: 'net_signal_route_mismatch', tone: 'notice' });
  }
  if (audit.local.dns.some(isPrivateAddress)) signals.push({ key: 'net_signal_dns_local', tone: 'info' });

  const exitAsns = new Set(okProviders.map((provider) => provider.asn).filter((asn): asn is string => Boolean(asn)));
  const dnsWithLookup = audit.dns.filter((check) => check.ok && check.lookup?.ok);
  if (dnsWithLookup.length) {
    const mismatch = dnsWithLookup.filter((check) => {
      const asn = check.lookup?.asn;
      return Boolean(asn && exitAsns.size && !exitAsns.has(asn));
    });
    if (mismatch.length) {
      signals.push({
        key: 'net_signal_dns_egress',
        tone: 'warning',
        detail: mismatch
          .slice(0, 3)
          .map((check) => `${check.server} → ${check.resolverIp ?? '--'}${check.lookup?.asn ? ` · ${check.lookup.asn}` : ''}`)
          .join(' · '),
      });
    } else if (exitAsns.size) {
      const same = dnsWithLookup.filter((check) => check.lookup?.asn && exitAsns.has(check.lookup.asn));
      if (same.length) {
        signals.push({
          key: 'net_signal_dns_match',
          tone: 'good',
          detail: unique(same.map((check) => `${check.resolverIp ?? '--'}${check.lookup?.asn ? ` · ${check.lookup.asn}` : ''}`)).slice(0, 3).join(' · '),
        });
      }
    }
  } else if (audit.dns.length) {
    signals.push({ key: 'net_signal_dns_unknown', tone: 'info' });
  }
  if (!signals.some((signal) => signal.tone === 'warning' || signal.tone === 'notice')) {
    signals.push({ key: 'net_signal_none', tone: 'good' });
  }
  return signals;
}

export function strongSignalCount(signals: NetAuditSignal[]): number {
  return signals.filter((signal) => signal.tone === 'warning' || signal.tone === 'notice').length;
}

/** Map a control-result reason code to an existing localized UI key. */
export function netToolErrorKey(reason: string): string {
  switch (reason) {
    case 'busy': return 'net_probe_busy';
    case 'interrupted': return 'net_probe_interrupted';
    case 'timeout': return 'net_probe_timeout';
    case 'forbidden-origin': return 'proc_err_origin';
    case 'bad-target': return 'net_route_bad_target';
    case 'not-installed': return 'net_route_missing';
    case 'disabled':
    case 'unavailable': return 'net_probe_need_token';
    default: return 'net_probe_failed';
  }
}
