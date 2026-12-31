/**
 * Desktop voice adapter for the local AI assistant.
 *
 * The hotkey/tray helper is a single hidden PowerShell process. Recognition is
 * one-shot: either the Windows System.Speech recognizer (local), or a short
 * WAV capture that Bridge can upload to an explicitly configured transcription
 * provider. Neural replies are synthesized by Microsoft Edge's online speech
 * service and played through the same PowerShell script; local SAPI remains
 * the offline fallback. No audio is stored after a turn, and the microphone is
 * never opened by the hotkey helper itself.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, rmSync } from 'node:fs';
import { lstat, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { assistantProsody } from './assistant.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_SCRIPT = join(__dirname, 'assistant-voice.ps1');
const NEURAL_COOLDOWN_MS = 2 * 60 * 1000;
const STALE_TEMP_AGE_MS = 24 * 60 * 60 * 1000;
const RECORDING_FILE_RE = /^clt-assistant-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.wav$/i;
const TTS_DIR_PREFIX = 'clt-tts-';
let edgeTtsModulePromise = null;

export function assistantTempRecordingPath() {
  return join(tmpdir(), `clt-assistant-${randomUUID()}.wav`);
}

export function isAssistantTempRecordingPath(file) {
  if (typeof file !== 'string' || !file) return false;
  try {
    const absolute = resolve(file);
    return dirname(absolute) === resolve(tmpdir()) && RECORDING_FILE_RE.test(basename(absolute));
  } catch {
    return false;
  }
}

/**
 * Remove only this program's own leftover recordings/TTS directories after a
 * hard process kill. Active turns live for seconds/minutes, so the 24-hour age
 * gate keeps a concurrently running Bridge/helper safe.
 */
export async function cleanupStaleAssistantTempArtifacts(options = {}) {
  const directory = resolve(options.directory ?? tmpdir());
  const maxAgeMs = Number.isFinite(options.maxAgeMs) ? Math.max(0, options.maxAgeMs) : STALE_TEMP_AGE_MS;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return { removed: 0 };
  }
  let removed = 0;
  for (const entry of entries) {
    const recording = RECORDING_FILE_RE.test(entry.name);
    const ttsDir = entry.name.startsWith(TTS_DIR_PREFIX);
    if (!recording && !ttsDir) continue;
    const full = join(directory, entry.name);
    let info;
    try { info = await lstat(full); } catch { continue; }
    if (info.isSymbolicLink()) continue;
    if (recording && !info.isFile()) continue;
    if (ttsDir && !info.isDirectory()) continue;
    if (now() - info.mtimeMs < maxAgeMs) continue;
    try {
      await rm(full, { recursive: info.isDirectory(), force: true, maxRetries: 2, retryDelay: 100 });
      removed += 1;
    } catch { /* a later startup or reboot removes an in-use temporary artifact */ }
  }
  return { removed };
}

function defaultPowerShell() {
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
  const full = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return existsSync(full) ? full : 'powershell.exe';
}

function parseLine(line) {
  if (typeof line !== 'string' || line.length > 16_384) return null;
  try {
    const value = JSON.parse(line);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function voiceErrorSource(mode) {
  if (mode === 'listen' || mode === 'record') return 'listen';
  if (mode === 'speak' || mode === 'playaudio') return 'speak';
  return mode;
}

function escapeXml(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function safeRm(path) {
  if (!path) return;
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  } catch { /* a later cleanup or reboot removes an in-use temporary file */ }
}

function safeRmSync(path) {
  if (!path) return;
  try {
    rmSync(path, { recursive: true, force: true });
  } catch { /* the child exit handler tries again after playback ends */ }
}

async function loadEdgeTts() {
  if (!edgeTtsModulePromise) {
    edgeTtsModulePromise = import('msedge-tts').catch((err) => {
      edgeTtsModulePromise = null;
      throw err;
    });
  }
  return edgeTtsModulePromise;
}

export async function probeNeuralTts() {
  try {
    await loadEdgeTts();
    return true;
  } catch {
    return false;
  }
}

export class DesktopVoice extends EventEmitter {
  constructor(options = {}) {
    super();
    this.verbose = options.verbose === true;
    this.log = options.log ?? ((...args) => console.log(...args));
    this.warn = options.warn ?? ((...args) => console.error(...args));
    this.script = options.script ? String(options.script) : DEFAULT_SCRIPT;
    this.psExe = options.psExe ? String(options.psExe) : defaultPowerShell();
    this.parentPid = Number.isFinite(options.parentPid) ? options.parentPid : process.pid;
    this.hotkeyChild = null;
    this.listenChild = null;
    this.listenState = null;
    this.speakChild = null;
    this.speakState = null;
    this.playChild = null;
    this.playState = null;
    this.ttsClient = null;
    this.ttsDir = null;
    this.speakGeneration = 0;
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    this.neuralCooldownMs = Number.isFinite(options.neuralCooldownMs) && options.neuralCooldownMs >= 0
      ? options.neuralCooldownMs
      : NEURAL_COOLDOWN_MS;
    this.neuralCooldownUntil = 0;
    this.closing = false;
    this.started = false;
  }

  args(mode, extra = []) {
    return [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', this.script,
      '-Mode', mode,
      '-ParentPid', String(this.parentPid),
      ...extra,
    ];
  }

  spawnMode(mode, stdin = 'ignore', extra = []) {
    if (!existsSync(this.script)) {
      this.emit('voice-error', { source: voiceErrorSource(mode), reason: 'helper-missing', detail: 'assistant-voice.ps1 is missing' });
      return null;
    }
    try {
      return spawn(this.psExe, this.args(mode, extra), {
        windowsHide: true,
        stdio: [stdin, 'pipe', 'pipe'],
      });
    } catch (err) {
      this.emit('voice-error', { source: voiceErrorSource(mode), reason: 'helper-failed', detail: err?.message ?? 'spawn failed' });
      return null;
    }
  }

  readJsonLines(child, onMessage) {
    if (!child.stdout) return null;
    const rl = createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const value = parseLine(line);
      if (value) onMessage(value);
    });
    child.stderr?.on('data', (chunk) => {
      if (this.verbose) {
        const text = String(chunk ?? '').trim();
        if (text) this.warn(`[ai-voice] ${text.slice(0, 600)}`);
      }
    });
    return rl;
  }

  start() {
    if (this.started || this.closing) return;
    this.started = true;
    const child = this.spawnMode('hotkey');
    if (!child) {
      this.started = false;
      return;
    }
    this.hotkeyChild = child;
    this.readJsonLines(child, (message) => {
      if (message.type === 'ready') {
        this.emit('ready', {
          hotkey: typeof message.hotkey === 'string' ? message.hotkey.slice(0, 80) : '',
          hotkeyRegistered: message.hotkeyRegistered === true,
          culture: typeof message.culture === 'string' ? message.culture.slice(0, 32) : '',
          recognizers: Number.isFinite(message.recognizers) ? message.recognizers : 0,
          voices: Number.isFinite(message.voices) ? message.voices : 0,
        });
      } else if (message.type === 'hotkey') {
        this.emit('hotkey', { source: message.source === 'tray' ? 'tray' : 'hotkey' });
      } else if (message.type === 'error') {
        this.emit('voice-error', { source: 'hotkey', reason: String(message.reason || 'helper-failed') });
      }
    });
    child.on('error', (err) => {
      if (this.hotkeyChild === child) this.hotkeyChild = null;
      if (!this.closing) this.emit('voice-error', { source: 'hotkey', reason: 'helper-failed', detail: err?.message ?? '' });
    });
    child.on('exit', (code) => {
      if (this.hotkeyChild !== child) return;
      this.hotkeyChild = null;
      if (!this.closing) {
        this.emit('voice-error', {
          source: 'hotkey',
          reason: code === 0 ? 'helper-exited' : 'helper-failed',
          detail: `hotkey helper exited (${code ?? 'signal'})`,
        });
      }
    });
  }

  startListening(options = {}) {
    if (this.closing) return false;
    if (this.listenChild || this.listenState) this.cancelListening();
    const engine = options.engine === 'cloud' ? 'cloud' : 'local';
    const wavPath = engine === 'cloud'
      ? (isAssistantTempRecordingPath(options.outputFile) ? resolve(options.outputFile) : assistantTempRecordingPath())
      : '';
    const extra = engine === 'cloud' ? ['-OutFile', wavPath] : [];
    const child = this.spawnMode(engine === 'cloud' ? 'record' : 'listen', 'ignore', extra);
    if (!child) return false;
    const state = { settled: false, canceled: false, engine, file: wavPath, handedOff: false };
    this.listenChild = child;
    this.listenState = state;
    this.readJsonLines(child, (message) => {
      if (message.type === 'ready') {
        this.emit('listen-ready', {
          culture: typeof message.culture === 'string' ? message.culture.slice(0, 32) : '',
          engine,
        });
      } else if (message.type === 'final') {
        if (state.settled || state.canceled) return;
        state.settled = true;
        if (engine === 'cloud') {
          state.handedOff = true;
          this.emit('recorded', {
            // Never forward the helper-reported path: Bridge owns this exact
            // random path and validates it before reading/uploading the WAV.
            path: state.file,
            durationMs: Number.isFinite(message.durationMs) ? message.durationMs : 0,
            rate: Number.isFinite(message.rate) ? message.rate : 0,
            bytes: Number.isFinite(message.bytes) ? message.bytes : 0,
          });
        } else {
          const text = typeof message.text === 'string' ? message.text.replace(/\s+/g, ' ').trim().slice(0, 4000) : '';
          if (text) this.emit('transcript', { text, confidence: Number.isFinite(message.confidence) ? message.confidence : null });
          else this.emit('voice-error', { source: 'listen', reason: 'no-match' });
        }
      } else if (message.type === 'error') {
        if (state.settled || state.canceled) return;
        state.settled = true;
        this.emit('voice-error', {
          source: 'listen',
          reason: String(message.reason || 'audio-error'),
          detail: typeof message.detail === 'string' ? message.detail.slice(0, 300) : '',
        });
      }
    });
    child.on('error', (err) => {
      if (state.settled || state.canceled) return;
      state.settled = true;
      this.emit('voice-error', { source: 'listen', reason: 'helper-failed', detail: err?.message ?? '' });
    });
    child.on('exit', (code) => {
      if (this.listenChild === child) this.listenChild = null;
      if (this.listenState === state) this.listenState = null;
      if (!state.handedOff && state.file) safeRmSync(state.file);
      if (state.canceled || state.settled || this.closing) return;
      state.settled = true;
      this.emit('voice-error', {
        source: 'listen',
        reason: code === 0 ? 'no-speech' : 'audio-error',
        detail: `listen helper exited (${code ?? 'signal'})`,
      });
    });
    return true;
  }

  cancelListening() {
    const child = this.listenChild;
    const state = this.listenState;
    if (state) state.canceled = true;
    this.listenChild = null;
    this.listenState = null;
    if (child && !child.killed) {
      try { child.kill(); } catch { /* ignore */ }
    }
    if (state && !state.handedOff && state.file) safeRmSync(state.file);
  }

  _isNeuralCoolingDown() {
    return this.neuralCooldownUntil > this.now();
  }

  _noteNeuralSuccess() {
    this.neuralCooldownUntil = 0;
  }

  _noteNeuralFailure() {
    this.neuralCooldownUntil = this.neuralCooldownMs > 0 ? this.now() + this.neuralCooldownMs : 0;
  }

  speak(text, options = {}) {
    if (this.closing) return false;
    const value = typeof text === 'string' ? text.trim() : '';
    if (!value) return false;
    this.stopSpeaking();
    const generation = this.speakGeneration;
    const voiceId = typeof options.voice === 'string' ? options.voice : 'windows';
    if (voiceId.startsWith('edge:')) {
      const voiceName = voiceId.slice(5);
      if (!/^[A-Za-z0-9-]{4,64}$/.test(voiceName)) {
        return this._speakLocal(value, generation, { requestedVoice: voiceId, fallback: true, fallbackReason: 'invalid-voice' });
      }
      if (!options.bypassCooldown && this._isNeuralCoolingDown()) {
        return this._speakLocal(value, generation, { requestedVoice: voiceId, fallback: true, fallbackReason: 'cooldown' });
      }
      void this._runNeuralSpeech(value, voiceName, options.persona, generation);
      return true;
    }
    return this._speakLocal(value, generation, { requestedVoice: voiceId, fallback: false, fallbackReason: '' });
  }

  _speakLocal(value, generation, meta = {}) {
    if (this.closing || generation !== this.speakGeneration) return false;
    const child = this.spawnMode('speak', 'pipe');
    if (!child) return false;
    const state = { canceled: false, settled: false };
    const info = {
      voice: typeof meta.requestedVoice === 'string' ? meta.requestedVoice : 'windows',
      engine: 'windows',
      fallback: meta.fallback === true,
      fallbackReason: typeof meta.fallbackReason === 'string' ? meta.fallbackReason : '',
    };
    this.speakChild = child;
    this.speakState = state;
    this.emit('speak-start', info);
    this.readJsonLines(child, (message) => {
      if (message.type === 'error' && !state.settled && !state.canceled) {
        state.settled = true;
        this.emit('speak-end', { ok: false, reason: String(message.reason || 'speech-failed'), ...info });
      } else if (message.type === 'speak-end' && !state.settled && !state.canceled) {
        state.settled = true;
        this.emit('speak-end', { ok: true, ...info });
      }
    });
    child.on('error', (err) => {
      if (state.canceled || state.settled) return;
      state.settled = true;
      if (this.verbose && err?.message) this.warn(`[ai-voice] speak helper failed: ${err.message}`);
      this.emit('speak-end', { ok: false, reason: 'speech-failed', ...info });
    });
    child.on('exit', (code) => {
      if (this.speakChild === child) this.speakChild = null;
      if (this.speakState === state) this.speakState = null;
      if (state.canceled || state.settled || this.closing) return;
      if (generation !== this.speakGeneration) return;
      state.settled = true;
      this.emit('speak-end', { ok: code === 0, reason: code === 0 ? '' : 'speech-failed', ...info });
    });
    try {
      child.stdin?.end(value, 'utf8');
    } catch {
      state.canceled = true;
      if (this.speakChild === child) { this.speakChild = null; this.speakState = null; }
      try { child.kill(); } catch { /* ignore */ }
      return false;
    }
    return true;
  }

  _closeTts(tts) {
    if (!tts) return;
    if (this.ttsClient === tts) this.ttsClient = null;
    try { tts.close(); } catch { /* ignore */ }
  }

  _dropPlay(child, state) {
    if (this.playChild === child) this.playChild = null;
    if (this.playState === state) this.playState = null;
  }

  async _runNeuralSpeech(text, voiceName, personaId, generation) {
    let dir = null;
    let tts = null;
    let synthesisOk = false;
    const info = { voice: `edge:${voiceName}`, engine: 'edge', fallback: false, fallbackReason: '' };
    try {
      const { MsEdgeTTS, OUTPUT_FORMAT } = await loadEdgeTts();
      dir = await mkdtemp(join(tmpdir(), 'clt-tts-'));
      if (this.closing || generation !== this.speakGeneration) {
        await safeRm(dir);
        return;
      }
      this.ttsDir = dir;
      tts = new MsEdgeTTS({ connectionTimeoutMs: 15000, synthesisTimeoutMs: 45000 });
      this.ttsClient = tts;
      await tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
      if (this.closing || generation !== this.speakGeneration) {
        this._closeTts(tts);
        if (this.ttsDir === dir) this.ttsDir = null;
        await safeRm(dir);
        return;
      }
      const { audioFilePath } = await tts.toFile(dir, escapeXml(text), assistantProsody(personaId));
      synthesisOk = true;
      this._noteNeuralSuccess();
      if (this.closing || generation !== this.speakGeneration) {
        this._closeTts(tts);
        if (this.ttsDir === dir) this.ttsDir = null;
        await safeRm(dir);
        return;
      }
      this._closeTts(tts);
      if (this.ttsDir === dir) this.ttsDir = null;
      const playChild = this.spawnMode('playaudio', 'ignore', ['-AudioPath', audioFilePath]);
      if (!playChild) throw new Error('audio playback helper did not start');
      const state = { canceled: false, settled: false, dir };
      this.playChild = playChild;
      this.playState = state;
      let playError = '';
      this.readJsonLines(playChild, (message) => {
        if (message.type === 'error' && !playError) playError = String(message.reason || 'speech-failed');
      });
      this.emit('speak-start', info);
      playChild.on('error', (err) => {
        if (state.canceled || state.settled) return;
        state.settled = true;
        this._dropPlay(playChild, state);
        void safeRm(dir);
        if (this.verbose && err?.message) this.warn(`[ai-voice] audio playback failed: ${err.message}`);
        this.emit('speak-end', { ok: false, reason: 'speech-failed', ...info });
      });
      playChild.on('exit', (code) => {
        this._dropPlay(playChild, state);
        void safeRm(dir);
        if (state.canceled || state.settled || this.closing) return;
        if (generation !== this.speakGeneration) return;
        state.settled = true;
        if (code === 0 && !playError) this.emit('speak-end', { ok: true, ...info });
        else this.emit('speak-end', { ok: false, reason: playError || 'speech-failed', ...info });
      });
    } catch (err) {
      this._closeTts(tts);
      if (this.ttsDir === dir) this.ttsDir = null;
      if (dir) await safeRm(dir);
      if (this.closing || generation !== this.speakGeneration) return;
      if (!synthesisOk) this._noteNeuralFailure();
      this.warn(`[ai-voice] neural TTS unavailable, falling back to the local voice (${err?.message ?? 'error'})`);
      const fallbackInfo = {
        ...info,
        engine: 'windows',
        fallback: true,
        fallbackReason: synthesisOk ? 'playback-failed' : 'synthesis-failed',
      };
      if (!this._speakLocal(text, generation, fallbackInfo)) {
        this.emit('speak-end', { ok: false, reason: 'speech-failed', ...fallbackInfo });
      }
    }
  }

  stopSpeaking() {
    this.speakGeneration += 1;
    const localState = this.speakState;
    if (localState) localState.canceled = true;
    const localChild = this.speakChild;
    this.speakChild = null;
    this.speakState = null;
    if (localChild && !localChild.killed) {
      try { localChild.kill(); } catch { /* ignore */ }
    }
    const playState = this.playState;
    if (playState) playState.canceled = true;
    const playChild = this.playChild;
    this.playChild = null;
    this.playState = null;
    if (playChild && !playChild.killed) {
      try { playChild.kill(); } catch { /* ignore */ }
    }
    const tts = this.ttsClient;
    this.ttsClient = null;
    if (tts) {
      try { tts.close(); } catch { /* ignore */ }
    }
    const dir = this.ttsDir;
    this.ttsDir = null;
    if (dir) safeRmSync(dir);
  }

  dispose() {
    if (this.closing) return;
    this.closing = true;
    this.cancelListening();
    this.stopSpeaking();
    const hotkey = this.hotkeyChild;
    this.hotkeyChild = null;
    if (hotkey && !hotkey.killed) {
      try { hotkey.kill(); } catch { /* ignore */ }
    }
  }
}
