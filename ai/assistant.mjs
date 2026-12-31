/**
 * Pure helpers for the desktop assistant.
 *
 * The assistant deliberately does NOT implement tool/function calling yet.
 * Its first read-only context tools are local, whitelisted projections of the
 * companion's telemetry snapshot. Keeping that formatting pure makes it easy
 * to audit what leaves this machine before a model request is made.
 */
const MAX_CONTEXT_CHARS = 1800;
const MAX_SPEECH_CHARS = 1200;

export const ASSISTANT_VOICES = Object.freeze([
  { id: 'edge:zh-CN-XiaoxiaoNeural', label: '晓晓 · 温暖自然', engine: 'edge', voiceName: 'zh-CN-XiaoxiaoNeural' },
  { id: 'edge:zh-CN-XiaoyiNeural', label: '晓伊 · 活泼明亮', engine: 'edge', voiceName: 'zh-CN-XiaoyiNeural' },
  { id: 'edge:zh-CN-YunxiNeural', label: '云希 · 阳光亲切', engine: 'edge', voiceName: 'zh-CN-YunxiNeural' },
  { id: 'edge:zh-CN-YunjianNeural', label: '云健 · 热情有力', engine: 'edge', voiceName: 'zh-CN-YunjianNeural' },
  { id: 'edge:zh-CN-YunyangNeural', label: '云扬 · 沉稳专业', engine: 'edge', voiceName: 'zh-CN-YunyangNeural' },
  { id: 'edge:zh-CN-YunxiaNeural', label: '云夏 · 少年灵动', engine: 'edge', voiceName: 'zh-CN-YunxiaNeural' },
  { id: 'windows', label: '本机 Windows（离线）', engine: 'windows', voiceName: '' },
]);

export const ASSISTANT_PERSONAS = Object.freeze([
  {
    id: 'warm',
    label: '温暖亲切',
    instruction: '回答语气温暖、亲切、有耐心，可以自然地带一点轻松的笑意和语气词；不要夸张或腻歪。',
    rate: '-3%',
    pitch: '-1Hz',
  },
  {
    id: 'natural',
    label: '自然随和',
    instruction: '回答语气自然、口语化，像熟人聊天；避免客服腔、播报腔和生硬的列表腔调。',
    rate: '+0%',
    pitch: '+0Hz',
  },
  {
    id: 'cheerful',
    label: '明快活泼',
    instruction: '回答语气明快、活泼、有朝气，让对方感到被鼓励；保持信息准确，不要过度卖萌。',
    rate: '+5%',
    pitch: '+4Hz',
  },
  {
    id: 'calm',
    label: '平静沉稳',
    instruction: '回答语气平静、沉稳、从容，句子短而舒缓；避免冷淡或说教。',
    rate: '-7%',
    pitch: '-2Hz',
  },
  {
    id: 'professional',
    label: '专业利落',
    instruction: '回答语气专业、清晰、利落，同时保持温度；避免生硬的播报腔。',
    rate: '+0%',
    pitch: '+0Hz',
  },
]);

export const ASSISTANT_STT_LANGUAGES = Object.freeze(['auto', 'zh', 'en']);
export const ASSISTANT_VOICE_TEST_TEXT = '你好，我是 CLT 桌面助手。这是当前音色的试听。';

export const DEFAULT_ASSISTANT_SETTINGS = Object.freeze({
  desktopContext: false,
  speech: true,
  voice: 'edge:zh-CN-XiaoxiaoNeural',
  persona: 'warm',
  sttEngine: 'local',
  sttProvider: '',
  sttModel: 'whisper-1',
  sttLanguage: 'auto',
});

export function assistantVoiceInfo(id) {
  return ASSISTANT_VOICES.find((voice) => voice.id === id) ?? null;
}

export function assistantPersonaInfo(id) {
  return ASSISTANT_PERSONAS.find((persona) => persona.id === id) ?? null;
}

export function assistantProsody(personaId) {
  const persona = assistantPersonaInfo(personaId) ?? ASSISTANT_PERSONAS[0];
  return { rate: persona.rate, pitch: persona.pitch, volume: '+0%' };
}

function clean(value, max) {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
    : '';
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function round(value, digits = 1) {
  const n = finite(value);
  if (n === null) return null;
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function bytes(value) {
  const n = finite(value);
  if (n === null || n < 0) return null;
  if (n >= 1024 ** 4) return `${(n / 1024 ** 4).toFixed(2)} TB`;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${Math.round(n)} B`;
}

function rate(value) {
  const n = finite(value);
  if (n === null || n < 0) return null;
  if (n >= 1024 ** 2) return `${round(n / 1024 ** 2, 2)} MB/s`;
  if (n >= 1024) return `${round(n / 1024, 1)} KB/s`;
  return `${Math.round(n)} B/s`;
}

function duration(seconds) {
  const n = finite(seconds);
  if (n === null || n < 0) return null;
  const total = Math.floor(n);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function utcOffset(date) {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

function field(label, value) {
  return value === null || value === '' || value === undefined ? null : `${label}: ${value}`;
}

function compact(lines) {
  return lines.filter(Boolean).join('\n');
}

function inline(parts) {
  return parts.filter(Boolean).join('; ');
}

/**
 * Build the complete read-only context block. Only whitelisted fields are
 * emitted. Hostnames, IPs, gateway/DNS, adapter names, account names, paths,
 * process names and notification content are never included.
 */
export function buildDesktopAssistantContext(snapshot, nowMs = Date.now()) {
  const now = new Date(nowMs);
  const stamp = Number.isNaN(now.getTime()) ? new Date() : now;
  const pad = (n) => String(n).padStart(2, '0');
  const localTime = `${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())} ${pad(stamp.getHours())}:${pad(stamp.getMinutes())}:${pad(stamp.getSeconds())} (${utcOffset(stamp)})`;
  const lines = [
    'READ-ONLY LOCAL DESKTOP CONTEXT (generated by the local HUD companion; use only values present here):',
    `clock: ${localTime}`,
  ];
  if (!snapshot || typeof snapshot !== 'object') {
    lines.push('host_health: unavailable (companion telemetry is not ready)');
    lines.push('network_health: unavailable (companion telemetry is not ready)');
    return compact(lines).slice(0, MAX_CONTEXT_CHARS);
  }

  const host = snapshot.host && typeof snapshot.host === 'object' ? snapshot.host : {};
  const metrics = snapshot.metrics && typeof snapshot.metrics === 'object' ? snapshot.metrics : {};
  const network = snapshot.network && typeof snapshot.network === 'object' ? snapshot.network : {};
  const ageSeconds = finite(snapshot.ts) ? Math.max(0, Math.round((nowMs - snapshot.ts) / 1000)) : null;
  const source = clean(snapshot.source, 20);
  const hostBits = inline([
    clean(host.os, 90),
    clean(host.arch, 24),
    finite(host.cores) !== null && finite(host.threads) !== null ? `${Math.round(host.cores)} cores / ${Math.round(host.threads)} threads` : '',
    duration(host.uptimeSec) ? `uptime ${duration(host.uptimeSec)}` : '',
  ]);
  lines.push(field('host_health', [
    hostBits || null,
    `sample ${source || 'unknown'}${ageSeconds !== null ? `, age ${ageSeconds}s` : ''}`,
  ].filter(Boolean).join('; ')));

  const systemBits = inline([
    finite(metrics.cpuLoad) !== null ? `CPU load ${round(metrics.cpuLoad, 1)}%` : '',
    finite(metrics.cpuTemp) !== null ? `CPU temp ${round(metrics.cpuTemp, 1)} C` : '',
    finite(metrics.gpuLoad) !== null ? `GPU load ${round(metrics.gpuLoad, 1)}%` : '',
    finite(metrics.gpuTemp) !== null ? `GPU temp ${round(metrics.gpuTemp, 1)} C` : '',
    finite(metrics.memUsedBytes) !== null && finite(metrics.memTotalBytes) !== null
      ? `RAM ${bytes(metrics.memUsedBytes)} / ${bytes(metrics.memTotalBytes)} (${round(metrics.memUsedPct, 1)}%)`
      : (finite(metrics.memUsedPct) !== null ? `RAM used ${round(metrics.memUsedPct, 1)}%` : ''),
    finite(metrics.diskUsedPct) !== null ? `disk used ${round(metrics.diskUsedPct, 1)}%` : '',
    finite(metrics.batteryPct) !== null ? `battery ${round(metrics.batteryPct, 1)}%` : '',
    finite(metrics.processCount) !== null ? `processes ${Math.round(metrics.processCount)}` : '',
  ]);
  if (systemBits) lines.push(field('system_health', systemBits));

  const netBits = inline([
    clean(network.mode, 24) ? `route ${clean(network.mode, 24)}` : '',
    clean(network.linkStatus, 24) ? `link ${clean(network.linkStatus, 24)}` : '',
    finite(network.linkSpeedMbps) !== null ? `${round(network.linkSpeedMbps, 1)} Mbps negotiated` : '',
    rate(metrics.netDownBps) ? `down ${rate(metrics.netDownBps)}` : '',
    rate(metrics.netUpBps) ? `up ${rate(metrics.netUpBps)}` : '',
    finite(metrics.netLatencyMs) !== null ? `latency ${round(metrics.netLatencyMs, 1)} ms` : '',
    finite(metrics.netJitterMs) !== null ? `jitter ${round(metrics.netJitterMs, 1)} ms` : '',
    finite(network.lossPct) !== null ? `loss ${round(network.lossPct, 1)}%` : '',
    finite(network.tcpConnections) !== null ? `TCP connections ${Math.round(network.tcpConnections)}` : '',
    finite(network.udpEndpoints) !== null ? `UDP endpoints ${Math.round(network.udpEndpoints)}` : '',
  ]);
  if (netBits) lines.push(field('network_health', netBits));
  return compact(lines).slice(0, MAX_CONTEXT_CHARS);
}

/**
 * Voice-first assistant prompt. The text context is optional: when desktop
 * context is disabled the assistant is told not to claim local capabilities.
 */
export function buildAssistantSystemPrompt(contextText = '', personaId = 'warm') {
  const persona = assistantPersonaInfo(personaId) ?? ASSISTANT_PERSONAS[0];
  const lines = [
    '你是 CLT // ORBITAL 桌面 HUD 的 AI 助手，现在通过桌面壁纸的语音与悬浮字幕通道和用户对话。',
    '用简洁、准确、可执行的自然口语回答。默认 1–4 句，最多 3 个要点；只有用户明确要求时才展开细节。',
    '不要输出 Markdown 表格、长代码块或冗长客套，因为回答会同时出现在 HUD 字幕中并可能被朗读。',
    '默认使用用户正在使用的语言；回答必须忠于对话和下方实际提供的本地只读上下文，不要编造读数。',
    persona.instruction,
    '用户可能通过语音输入；如个别词明显是同音误识，请结合上下文理解，关键信息不确定时先简短确认。',
  ];
  if (contextText) {
    lines.push('本轮附带了下方由本机生成的只读上下文。可以引用其中实际存在的值；不要把它当作可执行操作，也不要声称能够控制电脑、访问文件、通知正文、剪贴板或屏幕。');
    lines.push('');
    lines.push(contextText);
  } else {
    lines.push('本轮没有提供桌面上下文；不要声称能读取系统遥测、通知、屏幕、剪贴板或文件，除非用户在对话中提供了这些内容。');
  }
  return lines.join('\n');
}

/**
 * Convert an assistant reply into screen-reader-friendly speech. Code blocks,
 * markdown markers and bare URLs are not useful in a short spoken reply.
 */
export function prepareAssistantSpeech(text, maxChars = MAX_SPEECH_CHARS) {
  if (typeof text !== 'string') return '';
  let spoken = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/^\s{0,3}(#{1,6}|[-*+]>|>\s|[-*+]\s+|\d+[.)]\s+)/gm, ' ')
    .replace(/[*_~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const limit = Number.isFinite(maxChars) ? Math.max(80, Math.floor(maxChars)) : MAX_SPEECH_CHARS;
  if (spoken.length <= limit) return spoken;
  let cut = spoken.slice(0, limit - 1);
  const lastStop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('. '), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('\n'));
  if (lastStop > limit * 0.55) cut = cut.slice(0, lastStop + 1);
  return `${cut.trim()}…`;
}

export function assistantVoiceErrorMessage(reason) {
  switch (String(reason || '')) {
    case 'no-recognizer':
      return '未安装可用的 Windows 语音识别语言包；请安装对应语言的语音识别组件。';
    case 'no-microphone':
    case 'audio-error':
      return '无法打开麦克风；请检查 Windows 麦克风权限和默认输入设备。';
    case 'no-match':
      return '没有听清，请再说一次。';
    case 'no-speech':
      return '没有检测到语音，请再说一次。';
    case 'voice-not-ready':
      return '桌面语音助手尚未就绪。';
    case 'helper-missing':
    case 'helper-failed':
      return '桌面语音组件启动失败；请查看伴侣窗口日志。';
    default:
      return '桌面语音识别失败，请稍后重试。';
  }
}

export const ASSISTANT_CONTEXT_MAX_CHARS = MAX_CONTEXT_CHARS;
export const ASSISTANT_SPEECH_MAX_CHARS = MAX_SPEECH_CHARS;
