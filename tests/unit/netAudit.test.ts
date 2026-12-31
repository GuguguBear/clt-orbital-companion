import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveNetAuditSignals,
  netToolErrorKey,
  sanitizeNetAuditResult,
  sanitizeNetQualityResult,
  sanitizeNextTraceResult,
  sanitizeNextTraceStatus,
  strongSignalCount,
} from '../../src/runtime/netAudit';
import type { NetAuditResult } from '../../src/shared/types';

function baseAudit(): NetAuditResult {
  return {
    generatedAt: 1000,
    dryRun: false,
    providers: [
      { id: 'ipwho', provider: 'ipwho.is', ok: true, ip: '198.51.100.10', family: 'IPv4', countryCode: 'HK', asn: 'AS13335', connectionType: 'isp', org: 'Example ISP' },
      { id: 'ipsb', provider: 'ip.sb', ok: true, ip: '198.51.100.10', family: 'IPv4', asn: 'AS13335', org: 'Example ISP' },
    ],
    local: {
      iface: 'Ethernet', adapter: 'Realtek', alias: 'Ethernet', ipv4: '10.0.0.2', gateway: '10.0.0.1',
      dns: ['192.168.1.1'], mode: 'direct', linkStatus: 'Up', linkSpeedMbps: 1000,
      routeSourceIpv4: '10.0.0.2', routeSourceIpv6: null, adapters: [],
    },
    proxy: {
      env: { http: null, https: null, all: null, noProxy: null },
      wininetEnabled: false, wininetServer: '', autoConfigUrl: '',
    },
    dns: [],
  };
}

test('net audit sanitizer bounds arrays and strips unknown fields', () => {
  assert.equal(sanitizeNetAuditResult(null), null);
  assert.equal(sanitizeNetAuditResult('not an object'), null);
  const raw = {
    generatedAt: 1234,
    dryRun: false,
    providers: Array.from({ length: 20 }, (_, index) => ({
      id: `p${index}`, provider: `p${index}`, ok: true, ip: `198.51.100.${index}`, injected: 'ignored',
    })),
    local: {
      iface: 'x'.repeat(500), ipv4: '10.0.0.2', gateway: '10.0.0.1', dns: Array.from({ length: 20 }, (_, i) => `10.0.0.${i}`),
      adapters: Array.from({ length: 20 }, (_, i) => ({ name: `a${i}`, description: `d${i}`, ipv4: ['10.0.0.1'], tunnel: i === 0 })),
      linkSpeedMbps: 999999999999,
    },
    proxy: { env: { http: 'http://user:pass@proxy:8080' }, wininetEnabled: true, wininetServer: 'proxy:8080', autoConfigUrl: 'http://pac' },
    dns: Array.from({ length: 20 }, (_, i) => ({ server: `10.0.0.${i}`, ok: true, resolverIp: '198.51.100.54' })),
  };
  const result = sanitizeNetAuditResult(raw);
  assert.ok(result);
  assert.equal(result.providers.length, 8);
  assert.equal(result.local.dns.length, 6);
  assert.equal(result.local.adapters.length, 10);
  assert.equal(result.local.iface.length, 200);
  assert.equal(result.local.linkSpeedMbps, 1_000_000);
  assert.equal(result.dns.length, 8);
  assert.equal(result.proxy.wininetEnabled, true);
  assert.equal('injected' in result.providers[0], false);
  // Sanitizers do not execute or rewrite strings; proxy display redaction is done in Rust.
  assert.equal(result.proxy.env.http, 'http://user:pass@proxy:8080');
});

test('net audit signals distinguish evidence, match, and no-signal states', () => {
  const clean = deriveNetAuditSignals(baseAudit());
  assert.equal(strongSignalCount(clean), 0);
  assert.ok(clean.some((signal) => signal.key === 'net_signal_none'));
  assert.ok(clean.some((signal) => signal.key === 'net_signal_dns_local'));

  const proxied = baseAudit();
  proxied.proxy.env.http = 'http://proxy:8080';
  proxied.proxy.env.https = 'http://proxy:8080';
  proxied.proxy.wininetEnabled = true;
  proxied.proxy.autoConfigUrl = 'http://pac';
  proxied.local.adapters.push({ name: 'CloudflareWARP', description: 'Cloudflare WARP Interface Tunnel', ipv4: ['172.16.0.2'], ipv6: [], gateway: '', tunnel: true });
  proxied.local.routeSourceIpv4 = '172.16.0.2';
  proxied.providers[0].connectionType = 'hosting';
  proxied.providers.push({ id: 'ipip', provider: 'ipip.net', ok: true, ip: '104.28.247.69', family: 'IPv4' });
  const signals = deriveNetAuditSignals(proxied);
  const keys = signals.map((signal) => signal.key);
  for (const key of [
    'net_signal_proxy_env', 'net_signal_wininet', 'net_signal_pac', 'net_signal_tunnel_adapter',
    'net_signal_exit_inconsistent', 'net_signal_exit_hosting', 'net_signal_route_mismatch',
  ]) {
    assert.ok(keys.includes(key), `${key} should be present`);
  }
  assert.ok(strongSignalCount(signals) >= 5);
  assert.equal(signals.some((signal) => signal.key === 'net_signal_none'), false);
});

test('DNS egress match/mismatch is compared by ASN', () => {
  const match = baseAudit();
  match.dns = [{ server: '127.0.2.2', ok: true, resolverIp: '162.158.176.148', lookup: { ok: true, asn: 'AS13335', org: 'Cloudflare' } }];
  const matchSignals = deriveNetAuditSignals(match);
  assert.ok(matchSignals.some((signal) => signal.key === 'net_signal_dns_match'));
  assert.equal(matchSignals.some((signal) => signal.key === 'net_signal_dns_egress'), false);

  const mismatch = baseAudit();
  mismatch.dns = [{ server: '192.168.1.1', ok: true, resolverIp: '203.0.113.53', lookup: { ok: true, asn: 'AS4134', org: 'Example Telecom' } }];
  const badSignals = deriveNetAuditSignals(mismatch);
  assert.ok(badSignals.some((signal) => signal.key === 'net_signal_dns_egress' && signal.tone === 'warning'));
  assert.equal(badSignals.some((signal) => signal.key === 'net_signal_dns_match'), false);
});

test('nexttrace and quality sanitizers clamp and retain only contract fields', () => {
  const trace = sanitizeNextTraceResult({
    generatedAt: 10,
    dryRun: true,
    target: '1.1.1.1',
    geo: false,
    stopReason: 'destination_reached',
    hops: Array.from({ length: 90 }, (_, i) => ({
      ttl: i + 1, sent: 2, received: 2, lossPct: 0, avgMs: 1.23456, ip: `198.51.100.${i % 255}`,
      hidden: 'x', countryEn: 'TEST', asn: 'AS64500',
    })),
    TraceMapUrl: 'must not leak into the contract',
  });
  assert.ok(trace);
  assert.equal(trace.hops.length, 64);
  assert.equal(trace.hops[0].avgMs, 1.23456);
  assert.equal('hidden' in trace.hops[0], false);
  assert.equal('TraceMapUrl' in trace, false);

  const quality = sanitizeNetQualityResult({
    generatedAt: 5,
    dryRun: false,
    samples: array(9).map((_, i) => ({
      id: 'public', target: '223.5.5.5', ok: true, sent: 10, received: 10, lossPct: -2, avgMs: 3.25, sourceIp: '172.16.0.2',
    })),
  });
  assert.ok(quality);
  assert.equal(quality.samples.length, 8);
  assert.equal(quality.samples[0].lossPct, 0);
  assert.equal(quality.samples[0].avgMs, 3.25);
  assert.equal(sanitizeNextTraceStatus({ available: true, version: 'NextTrace v1', dryRun: false })?.available, true);
  assert.equal(sanitizeNextTraceStatus({ available: false })?.available, false);
});

function array<T = number>(length: number): T[] {
  return Array.from({ length }) as T[];
}

test('tool error codes map to existing localized keys', () => {
  assert.equal(netToolErrorKey('bad-target'), 'net_route_bad_target');
  assert.equal(netToolErrorKey('not-installed'), 'net_route_missing');
  assert.equal(netToolErrorKey('busy'), 'net_probe_busy');
  assert.equal(netToolErrorKey('forbidden-origin'), 'proc_err_origin');
  assert.equal(netToolErrorKey('something-else'), 'net_probe_failed');
});
