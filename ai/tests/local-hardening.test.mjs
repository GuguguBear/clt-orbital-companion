import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DesktopVoice,
  assistantTempRecordingPath,
  cleanupStaleAssistantTempArtifacts,
  isAssistantTempRecordingPath,
} from '../assistantVoice.mjs';
import { checkRuntimeDependencies } from '../../scripts/check-deps.mjs';

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2), 'utf8');
}

test('runtime dependency check detects missing and stale packages, including file-linked vendors', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'clt-deps-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'package.json'), {
    dependencies: { alpha: '^1.0.0', linked: 'file:vendor/linked' },
  });
  await writeJson(join(root, 'package-lock.json'), {
    lockfileVersion: 3,
    packages: {
      '': {},
      'node_modules/alpha': { version: '1.0.0' },
      'node_modules/linked': { resolved: 'vendor/linked', link: true },
      'vendor/linked': { version: '2.1.1' },
    },
  });
  await writeJson(join(root, 'node_modules', 'alpha', 'package.json'), { name: 'alpha', version: '1.0.0' });
  await writeJson(join(root, 'node_modules', 'linked', 'package.json'), { name: 'linked', version: '2.1.1' });
  assert.deepEqual(checkRuntimeDependencies(root), { ok: true, missing: [], mismatched: [] });

  await writeJson(join(root, 'node_modules', 'alpha', 'package.json'), { name: 'alpha', version: '0.9.0' });
  let result = checkRuntimeDependencies(root);
  assert.equal(result.ok, false);
  assert.deepEqual(result.mismatched, [{ name: 'alpha', installed: '0.9.0', expected: '1.0.0' }]);

  await rm(join(root, 'node_modules', 'linked'), { recursive: true, force: true });
  result = checkRuntimeDependencies(root);
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ['linked']);
});

test('assistant temp path validation and stale cleanup stay inside the program naming', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'clt-voice-temp-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const generated = assistantTempRecordingPath();
  assert.equal(isAssistantTempRecordingPath(generated), true);
  assert.equal(isAssistantTempRecordingPath(join(tmpdir(), 'clt-assistant-not-a-uuid.wav')), false);
  assert.equal(isAssistantTempRecordingPath(join(tmpdir(), '..', `clt-assistant-${randomUUID()}.wav`)), false);
  assert.equal(isAssistantTempRecordingPath('C:\\Windows\\win.ini'), false);

  const oldDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  const oldRecording = join(root, `clt-assistant-${randomUUID()}.wav`);
  const newRecording = join(root, `clt-assistant-${randomUUID()}.wav`);
  const oldTts = join(root, 'clt-tts-old');
  const newTts = join(root, 'clt-tts-new');
  const unrelated = join(root, 'keep-me.txt');
  await mkdir(oldTts, { recursive: true });
  await mkdir(newTts, { recursive: true });
  await writeFile(oldRecording, 'old');
  await writeFile(newRecording, 'new');
  await writeFile(unrelated, 'keep');
  await utimes(oldRecording, oldDate, oldDate);
  await utimes(oldTts, oldDate, oldDate);
  await utimes(unrelated, oldDate, oldDate);

  const result = await cleanupStaleAssistantTempArtifacts({
    directory: root,
    maxAgeMs: 24 * 60 * 60 * 1000,
    now: Date.now,
  });
  assert.deepEqual(result, { removed: 2 });
  assert.equal(existsSync(oldRecording), false);
  assert.equal(existsSync(oldTts), false);
  assert.equal(existsSync(newRecording), true);
  assert.equal(existsSync(newTts), true);
  assert.equal(existsSync(unrelated), true, 'unrelated files are never cleaned');
});

test('neural failure cooldown falls back immediately and retries after expiry or explicit audition', () => {
  let now = 1_000_000;
  const voice = new DesktopVoice({
    now: () => now,
    neuralCooldownMs: 60_000,
    script: join(tmpdir(), 'clt-no-such-voice-helper.ps1'),
    log() {},
    warn() {},
  });
  const calls = [];
  const events = [];
  voice.on('speak-start', (info) => events.push({ type: 'start', ...info }));
  voice.on('speak-end', (info) => events.push({ type: 'end', ...info }));
  voice._speakLocal = function speakLocalStub(value, generation, meta = {}) {
    const info = {
      voice: meta.requestedVoice || 'windows',
      engine: 'windows',
      fallback: meta.fallback === true,
      fallbackReason: meta.fallbackReason || '',
    };
    calls.push({ kind: 'local', info });
    this.emit('speak-start', info);
    this.emit('speak-end', { ok: true, ...info });
    return true;
  };
  voice._runNeuralSpeech = async function runNeuralStub(value, voiceName) {
    calls.push({ kind: 'neural', voiceName });
    return true;
  };

  voice._noteNeuralFailure();
  assert.equal(voice.speak('第一句', { voice: 'edge:zh-CN-XiaoxiaoNeural' }), true);
  assert.deepEqual(calls.at(-1).info, {
    voice: 'edge:zh-CN-XiaoxiaoNeural',
    engine: 'windows',
    fallback: true,
    fallbackReason: 'cooldown',
  });
  assert.equal(events[0].type, 'start');
  assert.equal(events[0].fallbackReason, 'cooldown');

  voice.speak('立即试听', { voice: 'edge:zh-CN-XiaoxiaoNeural', bypassCooldown: true });
  assert.equal(calls.at(-1).kind, 'neural', 'explicit audition bypasses the cooldown');
  assert.equal(calls.at(-1).voiceName, 'zh-CN-XiaoxiaoNeural');

  now += 60_001;
  voice.speak('冷却结束', { voice: 'edge:zh-CN-XiaoxiaoNeural' });
  assert.equal(calls.at(-1).kind, 'neural', 'automatic turns retry neural synthesis after cooldown');

  voice.speak('本机音色', { voice: 'windows' });
  assert.equal(calls.at(-1).kind, 'local');
  assert.equal(calls.at(-1).info.fallback, false);
  assert.equal(events.at(-1).fallback, false);
  voice.dispose();
});
