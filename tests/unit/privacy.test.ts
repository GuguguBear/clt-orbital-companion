import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clipboardKind,
  isAppBlacklisted,
  maskAccountName,
  maskHostname,
  maskIp,
  maskPatterns,
  maskProcessPath,
  maskedCopyText,
  redactKeywords,
  resolveEventDisplay,
} from '../../src/shared/privacy';
import { createDefaultConfig } from '../../src/shared/defaults';
import type { HudEvent, PrivacyConfig } from '../../src/shared/types';

const privacy = (patch: Partial<PrivacyConfig> = {}): PrivacyConfig => ({ ...createDefaultConfig().privacy, ...patch });
const ev = (patch: Partial<HudEvent> = {}): HudEvent => ({
  id: 'e1', ts: Date.now(), bucket: 'mail', app: 'Outlook', title: '周报已送达', body: '本周预算执行表，联系 lin.yu@example.com 或 13800138000。', severity: 'info', origin: 'sim', ...patch,
});

test('blacklist supports case, .exe, separators and * prefix wildcards', () => {
  assert.equal(isAppBlacklisted('1Password', ['1password']), true);
  assert.equal(isAppBlacklisted('WeChat.exe', ['wechat']), true);
  assert.equal(isAppBlacklisted('WeChat Work', ['WeChat*']), true);
  assert.equal(isAppBlacklisted('WeChat Work', ['WeChat']), false);
  assert.equal(isAppBlacklisted('微信', ['微信']), true);
  assert.equal(isAppBlacklisted('Keepass', ['KeePassXC']), false);
  assert.equal(isAppBlacklisted('Outlook', []), false);
});

test('pattern masking hides e-mail/phone/card/secrets and keeps useful shape', () => {
  const masked = maskPatterns('联系 lin.yu@example.com，电话 13800138000，卡号 6222 0202 0000 1234 密码: hunter2');
  assert.ok(!masked.includes('lin.yu@example.com'));
  assert.match(masked, /l•••@•••\.com/);
  assert.ok(!masked.includes('13800138000'));
  assert.ok(masked.includes('138••••8000'));
  assert.ok(!masked.includes('6222 0202 0000 1234'));
  assert.ok(!masked.includes('hunter2'));
  assert.ok(masked.includes('密码: ••••••'));
  const secret = maskPatterns('token=sk_live_1234567890abcdefXYZ');
  assert.ok(!secret.includes('1234567890abcdefXYZ'));
});

test('clipboard masking keeps a short hinted summary', () => {
  const out = maskPatterns('[URL] https://example.com/secret/abc?token=sk_live_1234567890abcdef', true);
  assert.ok(out.length <= 22);
  assert.ok(out.includes('…'));
  assert.ok(!out.includes('sk_live_1234567890abcdef'));
  const email = maskPatterns('ops@example.com', true);
  assert.ok(!email.includes('ops@example.com'));
});

test('keyword redaction is case-insensitive and escapes regex characters', () => {
  assert.equal(redactKeywords('Project Aether is ready, aether confirmed', ['Aether']), 'Project ••• is ready, ••• confirmed');
  assert.equal(redactKeywords('cost [x] and (y)', ['[x]']), 'cost ••• and (y)');
  assert.equal(redactKeywords('abc', ['']), 'abc');
});

test('host, account and IP masking', () => {
  assert.equal(maskHostname('ADMIN-WORKSTATION'), 'AD••••••••');
  assert.equal(maskHostname('A'), '••');
  assert.equal(maskHostname(''), '--');
  assert.equal(maskAccountName('alice'), 'a•••');
  assert.equal(maskIp('192.168.1.42'), '192.168.•.•');
  assert.equal(maskIp('fe80::1'), 'fe80:••••');
  assert.equal(maskIp(''), '--');
});

test('process executable paths mask the Windows user-profile segment and redact keywords', () => {
  const raw = 'C:\\Users\\alice\\AppData\\Local\\Programs\\Example\\example.exe';
  const masked = maskProcessPath(raw, { maskAccount: true, redactKeywords: [] });
  assert.equal(masked.masked, true);
  assert.ok(!masked.text.includes('alice'));
  assert.match(masked.text, /Users[\\/]•••/);
  assert.ok(masked.text.endsWith('example.exe'));
  const unmasked = maskProcessPath(raw, { maskAccount: false, redactKeywords: [] });
  assert.equal(unmasked.masked, false);
  assert.equal(unmasked.text, raw);
  const keyword = maskProcessPath('C:\\Tools\\ProjectAether\\tool.exe', { maskAccount: true, redactKeywords: ['Aether'] });
  assert.equal(keyword.masked, true);
  assert.ok(!keyword.text.includes('Aether'));
  assert.equal(maskProcessPath('', { maskAccount: true, redactKeywords: [] }).text, '--');
});

test('notification modes: full, partial, masked and runtime stealth', () => {
  const raw = ev();
  const full = resolveEventDisplay(raw, privacy({ maskNotifications: 'full' }), { lang: 'zh' });
  assert.equal(full.title, raw.title);
  assert.equal(full.body, raw.body);
  assert.equal(full.masked, false);

  const partial = resolveEventDisplay(ev({ body: '这是一段很长的通知正文，包含邮箱 ops@example.com 以及更多更多更多的文字用于触发截断功能。' }), privacy({ maskNotifications: 'partial' }), { lang: 'zh' });
  assert.equal(partial.hidden, false);
  assert.equal(partial.masked, true);
  assert.ok(!partial.body.includes('ops@example.com'));

  const masked = resolveEventDisplay(raw, privacy({ maskNotifications: 'masked' }), { lang: 'zh' });
  assert.equal(masked.hidden, true);
  assert.ok(!masked.title.includes(raw.title));
  assert.ok(!masked.body.includes('lin.yu'));
  depsEqual(masked.title, '来自 Outlook 的新动态');

  const stealth = resolveEventDisplay(raw, privacy({ maskNotifications: 'full' }), { lang: 'zh', stealth: true });
  assert.equal(stealth.hidden, true);
  assert.ok(!stealth.body.includes('lin.yu'));

  const en = resolveEventDisplay(raw, privacy({ maskNotifications: 'masked' }), { lang: 'en' });
  assert.equal(en.title, 'New activity from Outlook');
  assert.equal(en.body, 'Content hidden by privacy policy');
});

function depsEqual(actual: string, expected: string): void {
  assert.equal(actual, expected);
}

test('clipboard events use type label and never expose raw clipboard in masked mode', () => {
  const clip = ev({ bucket: 'clipboard', app: '剪贴板', title: '已复制到剪贴板', body: '[CODE] const password = "hunter2"; token=abc123456789' });
  const noMask = resolveEventDisplay(clip, privacy({ maskClipboard: false, maskNotifications: 'full' }), { lang: 'zh' });
  assert.equal(noMask.masked, false);
  assert.ok(noMask.body.includes('hunter2'));
  const masked = resolveEventDisplay(clip, privacy({ maskClipboard: true }), { lang: 'zh' });
  assert.equal(masked.masked, true);
  assert.equal(masked.title, '剪贴板 · CODE');
  assert.ok(!masked.body.includes('hunter2'));
  const stealth = resolveEventDisplay(clip, privacy({ maskClipboard: false }), { lang: 'zh', stealth: true });
  assert.equal(stealth.hidden, true);
  assert.ok(!stealth.body.includes('hunter2'));
});

test('redact keywords apply after masking and system/media buckets stay unmasked unless stealth', () => {
  const p = privacy({ maskNotifications: 'partial', redactKeywords: ['预算'] });
  const mail = resolveEventDisplay(ev({ body: '预算执行表 · 42 万' }), p, { lang: 'zh' });
  assert.ok(!mail.body.includes('预算'));
  assert.ok(mail.keywordsApplied);
  const rule = resolveEventDisplay(ev({ bucket: 'system', app: '规则引擎', title: 'CPU 告警', body: '处理器负载 95%' }), privacy({ maskNotifications: 'masked' }), { lang: 'zh' });
  assert.equal(rule.hidden, false);
  assert.equal(rule.title, 'CPU 告警');
  const media = resolveEventDisplay(ev({ bucket: 'media', app: '媒体链路', title: '正在播放', body: 'Aurora Drift' }), privacy({ maskNotifications: 'masked' }), { lang: 'zh' });
  assert.equal(media.hidden, false);
  assert.equal(media.body, 'Aurora Drift');
});

test('maskedCopyText never returns raw values for messages, even in full mode when stealth or masked', () => {
  const raw = ev();
  const full = maskedCopyText(raw, privacy({ maskNotifications: 'full' }), false, 'zh');
  assert.ok(full.includes('lin.yu@example.com'));
  const masked = maskedCopyText(raw, privacy({ maskNotifications: 'masked' }), false, 'zh');
  assert.ok(!masked.includes('lin.yu@example.com'));
  assert.ok(!masked.includes('13800138000'));
  const stealth = maskedCopyText(raw, privacy({ maskNotifications: 'full' }), true, 'zh');
  assert.ok(!stealth.includes('lin.yu@example.com'));
});

test('clipboard kind detection', () => {
  assert.equal(clipboardKind('https://example.com/a'), 'URL');
  assert.equal(clipboardKind('ops@example.com'), 'EMAIL');
  assert.equal(clipboardKind('const x = 1;'), 'CODE');
  assert.equal(clipboardKind('12345.67'), 'NUMBER');
  assert.equal(clipboardKind('hello world'), 'TEXT');
});
