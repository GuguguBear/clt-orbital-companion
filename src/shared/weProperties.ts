/**
 * Single source of truth for Wallpaper Engine user properties.
 * `scripts/generate-project.ts` turns these specs into `project.json`
 * (general.properties + general.localization), and unit tests verify the
 * generated file against this list.
 */
import { ARCHITECTURES } from './architecture';
import { SUPPORT_LINKS } from './support';
import { WE_LOCALE_VARIANTS, getTranslatedPack } from './locales';
import { SHIPBOARD_THEMES, SHIP_THEME_IDS } from './shipboard';

const SUPPORT_LINK_LINE = SUPPORT_LINKS.map((link) => `[${link.label}](${link.url})`).join(' · ');

export interface BiText {
  en: string;
  zh: string;
}

export interface WeOptionSpec {
  value: string;
  label: BiText;
}

export type WePropertyType =
  | 'bool'
  | 'color'
  | 'slider'
  | 'combo'
  | 'textinput'
  | 'group'
  | 'groupend'
  | 'text';

export interface WePropertySpec {
  key: string;
  type: WePropertyType;
  label?: BiText;
  value?: string | number | boolean;
  min?: number;
  max?: number;
  fraction?: boolean;
  precision?: number;
  step?: number;
  options?: WeOptionSpec[];
  condition?: string;
  alerttype?: 'none' | 'success' | 'info' | 'warning' | 'danger';
}

export const WE_PROPERTY_SPECS: WePropertySpec[] = [
  /* ---------------- optional author support (WE renders Markdown links) -- */
  {
    key: 'support_note', type: 'text', alerttype: 'info', value: '',
    label: {
      en: [
        '**Support CLT // ORBITAL** — completely optional, never required. If this wallpaper earns a place on your desk, you can support future updates through either link below. Wallpaper Engine asks for confirmation before opening a link in your browser.',
        SUPPORT_LINK_LINE,
      ].join('\n\n'),
      zh: [
        '**支持 CLT // ORBITAL** — 完全自愿，绝非必需。如果这个壁纸让您的桌面更合心意，可以通过以下任一链接支持后续更新。Wallpaper Engine 会在浏览器打开链接前先请求确认。',
        SUPPORT_LINK_LINE,
      ].join('\n\n'),
    },
  },
  /* ---------------- quick access (outside groups) ---------------- */
  {
    key: 'theme', type: 'combo', value: 'silver', label: { en: 'Colour theme', zh: '配色主题' },
    options: [
      { value: 'silver', label: { en: 'Silver · default', zh: '银白 · 默认' } },
      { value: 'frost', label: { en: 'Frost blue', zh: '霜蓝' } },
      { value: 'gold', label: { en: 'Solar gold', zh: '曜金' } },
      { value: 'ember', label: { en: 'Ember', zh: '余烬' } },
      { value: 'violet', label: { en: 'Stellar violet', zh: '星紫' } },
      ...SHIP_THEME_IDS.map((id) => {
        const spec = SHIPBOARD_THEMES[id];
        return { value: id, label: { en: `${spec.code} · ${spec.en}`, zh: `${spec.code} · ${spec.zh}` } };
      }),
      { value: 'custom', label: { en: 'Custom colours…', zh: '自定义配色…' } },
    ],
  },
  {
    key: 'skin', type: 'combo', value: 'orbital', label: { en: 'Interface skin', zh: '界面皮肤' },
    options: [
      { value: 'orbital', label: { en: 'ORBITAL · classic silver', zh: 'ORBITAL · 经典银白' } },
      { value: 'shipboard', label: { en: 'SHIPBOARD · operator terminal', zh: 'SHIPBOARD · 舰载终端' } },
    ],
  },
  {
    key: 'layout_theme', type: 'combo', value: 'orbital', label: { en: 'Layout architecture', zh: '界面架构主题' },
    options: ARCHITECTURES.map((a) => ({
      value: a.id,
      label: { en: `${a.code} · ${a.en}`, zh: `${a.code} · ${a.zh}` },
    })),
  },
  { key: 'slot_count', type: 'slider', value: 24, min: 12, max: 64, fraction: false, label: { en: 'Ring slots', zh: '槽位数量' } },
  { key: 'rotation_speed', type: 'slider', value: 0.35, min: 0, max: 2.5, fraction: true, precision: 3, step: 0.01, label: { en: 'Rotation speed', zh: '旋转速度' } },
  { key: 'filament_density', type: 'slider', value: 1, min: 0.25, max: 2, fraction: true, precision: 3, step: 0.01, label: { en: 'Filament density', zh: '光丝密度' } },
  {
    key: 'motion_level', type: 'combo', value: 'full', label: { en: 'Motion level', zh: '动态强度' },
    options: [
      { value: 'full', label: { en: 'Full ambient motion', zh: '全动态' } },
      { value: 'calm', label: { en: 'Calm', zh: '克制' } },
      { value: 'static', label: { en: 'Static (lowest power)', zh: '静态省电' } },
    ],
  },

  /* ---------------- appearance ---------------- */
  { key: 'appearance_group', type: 'group', label: { en: 'Appearance & materials', zh: '外观与材质' } },
  { key: 'primary_color', type: 'color', value: '0.929 0.945 0.961', condition: 'theme.value == "custom"', label: { en: 'Primary silver', zh: '主色 · 银白' } },
  { key: 'accent_color', type: 'color', value: '0.608 0.812 0.922', condition: 'theme.value == "custom"', label: { en: 'Accent glow', zh: '强调色 · 辉光' } },
  { key: 'alert_color', type: 'color', value: '1 0.42 0.341', condition: 'theme.value == "custom"', label: { en: 'Alert colour', zh: '告警色' } },
  {
    key: 'font_display', type: 'combo', value: 'Rajdhani', label: { en: 'Display font (Latin)', zh: '标题字体（拉丁）' },
    options: [
      { value: 'Rajdhani', label: { en: 'Rajdhani · condensed tech', zh: 'Rajdhani · 窄体机甲' } },
      { value: 'Orbitron', label: { en: 'Orbitron · geometric wide', zh: 'Orbitron · 几何宽体' } },
    ],
  },
  {
    key: 'font_mono', type: 'combo', value: 'JetBrains Mono', label: { en: 'Mono font (Latin)', zh: '等宽字体（拉丁）' },
    options: [
      { value: 'JetBrains Mono', label: { en: 'JetBrains Mono', zh: 'JetBrains Mono' } },
      { value: 'Share Tech Mono', label: { en: 'Share Tech Mono', zh: 'Share Tech Mono' } },
    ],
  },
  { key: 'font_scale', type: 'slider', value: 1, min: 0.8, max: 1.25, fraction: true, precision: 3, step: 0.01, label: { en: 'Interface scale', zh: '字体 / 界面缩放' } },
  { key: 'ring_scale', type: 'slider', value: 1, min: 0.75, max: 1.08, fraction: true, precision: 3, step: 0.01, label: { en: 'Ring scale', zh: '圆环直径' } },
  { key: 'ring_offset_x', type: 'slider', value: 0, min: -0.12, max: 0.12, fraction: true, precision: 3, step: 0.01, label: { en: 'Ring offset X', zh: '圆环水平偏移' } },
  { key: 'ring_offset_y', type: 'slider', value: 0, min: -0.12, max: 0.12, fraction: true, precision: 3, step: 0.01, label: { en: 'Ring offset Y', zh: '圆环垂直偏移' } },
  {
    key: 'rotation_direction', type: 'combo', value: 'ccw', label: { en: 'Rotation direction', zh: '旋转方向' },
    options: [
      { value: 'ccw', label: { en: 'Counter-clockwise', zh: '逆时针' } },
      { value: 'cw', label: { en: 'Clockwise', zh: '顺时针' } },
    ],
  },
  { key: 'matrix_density', type: 'slider', value: 1, min: 0.6, max: 2.2, fraction: true, precision: 2, step: 0.1, label: { en: 'Barcode matrix density', zh: '条形码矩阵密度' } },
  { key: 'show_slot_labels', type: 'bool', value: true, label: { en: 'Show slot labels', zh: '显示槽位标签' } },
  { key: 'material_scanlines', type: 'slider', value: 0.16, min: 0, max: 1, fraction: true, precision: 3, step: 0.01, label: { en: 'Scanlines', zh: '扫描线强度' } },
  { key: 'material_grain', type: 'slider', value: 0.06, min: 0, max: 1, fraction: true, precision: 3, step: 0.01, label: { en: 'Grain', zh: '颗粒质感' } },
  { key: 'material_vignette', type: 'slider', value: 0.65, min: 0, max: 1, fraction: true, precision: 3, step: 0.01, label: { en: 'Vignette', zh: '暗角强度' } },
  { key: 'material_frost', type: 'slider', value: 0.55, min: 0, max: 1, fraction: true, precision: 3, step: 0.01, label: { en: 'Panel frost (translucency)', zh: '面板磨砂（半透明）' } },
  { key: 'appearance_group_end', type: 'groupend' },

  /* ---------------- modules ---------------- */
  { key: 'modules_group', type: 'group', label: { en: 'Visible modules', zh: '显示模块开关' } },
  { key: 'show_left_rail', type: 'bool', value: true, label: { en: 'Left rail · telemetry, processes, host', zh: '左栏 · 核心遥测 / 热进程 / 宿主' } },
  { key: 'show_processes', type: 'bool', value: true, condition: 'show_left_rail.value == true', label: { en: 'Top processes', zh: '热进程排行' } },
  { key: 'show_right_rail', type: 'bool', value: true, label: { en: 'Right rail · network, signals, media', zh: '右栏 · 网络 / 信号 / 媒体' } },
  { key: 'show_network', type: 'bool', value: true, condition: 'show_right_rail.value == true', label: { en: 'Network flow', zh: '网络流量与连接' } },
  { key: 'show_events', type: 'bool', value: true, condition: 'show_right_rail.value == true', label: { en: 'Signal feed', zh: '信号流 / 通知' } },
  { key: 'show_media', type: 'bool', value: true, condition: 'show_right_rail.value == true', label: { en: 'Media link', zh: '媒体播放信息' } },
  { key: 'show_clock', type: 'bool', value: true, label: { en: 'Core clock', zh: '核心时钟' } },
  { key: 'show_footer', type: 'bool', value: true, label: { en: 'Footer status strip', zh: '底部状态条' } },
  { key: 'modules_group_end', type: 'groupend' },

  /* ---------------- slots ---------------- */
  { key: 'slots_group', type: 'group', label: { en: 'Slot mapping', zh: '槽位映射' } },
  {
    key: 'slot_preset', type: 'combo', value: 'telemetry', label: { en: 'Slot pack', zh: '槽位预设' },
    options: [
      { value: 'telemetry', label: { en: 'Telemetry first · 24+', zh: '遥测优先 · 24+' } },
      { value: 'signal', label: { en: 'Signal first · 24+', zh: '信号优先 · 24+' } },
      { value: 'minimal', label: { en: 'Minimal · 12', zh: '极简 · 12' } },
      { value: 'realtime64', label: { en: 'Realtime 64 · no simulation', zh: '全实时 64 路 · 无模拟' } },
    ],
  },
  {
    key: 'slot_preset_note', type: 'text', alerttype: 'info', value: '',
    label: {
      en: 'The Realtime 64 pack always shows 64 distinct live channels (14 system metrics + 16 per-core loads + 34 CPU-ranked processes) and disables simulated fallback; offline slots show --. Minimal shows at most 12; other packs append reserve channels. Custom slots JSON still overrides the bindings.',
      zh: '全实时 64 路预设固定显示 64 个互不重复的实机通道（14 系统指标 + 16 逐核负载 + 34 CPU 排名进程），强制关闭模拟兜底，离线时显示 --。极简最多 12 个；其它预设按数量追加预留通道。自定义槽位 JSON 仍可覆盖绑定内容。',
    },
  },
  { key: 'slots_json', type: 'textinput', value: '', label: { en: 'Custom slots JSON (empty = slot pack)', zh: '自定义槽位 JSON（留空 = 使用槽位预设）' } },
  { key: 'slots_group_end', type: 'groupend' },

  /* ---------------- motion & performance ---------------- */
  { key: 'motion_group', type: 'group', label: { en: 'Motion & performance', zh: '性能与动效' } },
  {
    key: 'performance_tier', type: 'combo', value: 'balanced', label: { en: 'Performance tier', zh: '性能档位' },
    options: [
      { value: 'quality', label: { en: 'Quality · follow WE FPS, full detail', zh: '画质 · 跟随 WE 帧率，完整细节' } },
      { value: 'balanced', label: { en: 'Balanced · up to 60 FPS', zh: '均衡 · 最高 60 FPS' } },
      { value: 'eco', label: { en: 'Eco · up to 30 FPS, fewer filaments', zh: '节能 · 最高 30 FPS，精简光丝' } },
    ],
  },
  { key: 'audio_reactivity', type: 'slider', value: 1, min: 0, max: 2, fraction: true, precision: 3, step: 0.01, label: { en: 'Audio reactivity', zh: '音频律动强度' } },
  { key: 'event_window', type: 'slider', value: 5, min: 2, max: 30, fraction: false, label: { en: 'Event sliding window (s)', zh: '事件滑动窗口（秒）' } },
  { key: 'ui_throttle_ms', type: 'slider', value: 250, min: 100, max: 1000, fraction: false, label: { en: 'UI refresh throttle (ms)', zh: '界面刷新节流（毫秒）' } },
  { key: 'ring_buffer_size', type: 'slider', value: 96, min: 16, max: 256, fraction: false, label: { en: 'Ring buffer per slot (events)', zh: '每槽位环形缓冲（条）' } },
  {
    key: 'motion_note', type: 'text', alerttype: 'info', value: '',
    label: {
      en: 'The wallpaper always obeys Wallpaper Engine\'s **FPS limit**, and stops its animation loop, timers and WebSocket while paused. Audio levels are auto-gained and smoothed.',
      zh: '壁纸始终遵守 Wallpaper Engine 的 **FPS 上限**；暂停时动画循环、定时逻辑与 WebSocket 会全部停止。音频电平会自动增益与平滑。',
    },
  },
  { key: 'motion_group_end', type: 'groupend' },

  /* ---------------- privacy ---------------- */
  { key: 'privacy_group', type: 'group', label: { en: 'Privacy & masking', zh: '隐私与脱敏' } },
  {
    key: 'mask_notifications', type: 'combo', value: 'partial', label: { en: 'Notification masking', zh: '通知脱敏级别' },
    options: [
      { value: 'full', label: { en: 'Full content', zh: '完整内容' } },
      { value: 'partial', label: { en: 'Smart mask · patterns + length', zh: '智能脱敏 · 模式 + 截断' } },
      { value: 'masked', label: { en: 'Fully hidden', zh: '完全隐藏' } },
    ],
  },
  { key: 'mask_clipboard', type: 'bool', value: true, label: { en: 'Mask clipboard summary', zh: '剪贴板摘要脱敏' } },
  { key: 'mask_account', type: 'bool', value: true, label: { en: 'Mask hostname, account & IP', zh: '隐藏主机名、账号与 IP' } },
  { key: 'blur_sensitive', type: 'bool', value: true, label: { en: 'Blur sensitive rows', zh: '敏感条目模糊显示' } },
  { key: 'blacklist_apps', type: 'textinput', value: '1Password, KeePassXC, Bitwarden', label: { en: 'Blocked apps (comma separated)', zh: '应用黑名单（逗号分隔）' } },
  { key: 'redact_keywords', type: 'textinput', value: '', label: { en: 'Always redact keywords', zh: '始终打码的关键词' } },
  {
    key: 'privacy_note', type: 'text', alerttype: 'info', value: '',
    label: {
      en: 'Everything stays on this computer. Blocked apps are dropped before the ring buffer. Copy, read and mute states never leave localStorage. Click the core or the STEALTH pill to hide message content instantly.',
      zh: '全部数据只在本机处理。黑名单应用会在进入环形缓冲区前被丢弃；已读、静音与静默模式只保存在 localStorage。点击核心或顶栏 STEALTH 可立刻隐藏消息内容。',
    },
  },
  { key: 'privacy_group_end', type: 'groupend' },

  /* ---------------- rules ---------------- */
  { key: 'rules_group', type: 'group', label: { en: 'Triggers & quiet hours', zh: '触发器与免打扰' } },
  { key: 'rule_cpu_enabled', type: 'bool', value: true, label: { en: 'CPU overload trigger', zh: 'CPU 负载越限触发器' } },
  { key: 'rule_cpu_threshold', type: 'slider', value: 85, min: 50, max: 99, fraction: false, condition: 'rule_cpu_enabled.value == true', label: { en: 'CPU threshold (%) · sustained 1.2 s', zh: 'CPU 阈值（%）· 持续 1.2 秒' } },
  { key: 'rule_gpu_enabled', type: 'bool', value: true, label: { en: 'GPU overload trigger', zh: 'GPU 负载越限触发器' } },
  { key: 'rule_gpu_threshold', type: 'slider', value: 90, min: 50, max: 99, fraction: false, condition: 'rule_gpu_enabled.value == true', label: { en: 'GPU threshold (%) · sustained 1.5 s', zh: 'GPU 阈值（%）· 持续 1.5 秒' } },
  { key: 'rule_latency_enabled', type: 'bool', value: true, label: { en: 'Latency spike trigger', zh: '网络延迟尖峰触发器' } },
  { key: 'rule_latency_threshold', type: 'slider', value: 150, min: 40, max: 500, fraction: false, condition: 'rule_latency_enabled.value == true', label: { en: 'Latency threshold (ms) · sustained 2 s', zh: '延迟阈值（ms）· 持续 2 秒' } },
  { key: 'rule_keywords', type: 'textinput', value: '宕机, 紧急, 失败, Critical, Outage', label: { en: 'Critical keywords (comma separated)', zh: '关键告警关键词（逗号分隔）' } },
  { key: 'rules_json', type: 'textinput', value: '', label: { en: 'Custom triggers JSON (empty = built-in triggers)', zh: '自定义触发器 JSON（留空 = 使用内置触发器）' } },
  { key: 'quiet_hours_enabled', type: 'bool', value: false, label: { en: 'Quiet hours schedule', zh: '免打扰时段' } },
  { key: 'quiet_hours_start', type: 'textinput', value: '23:00', condition: 'quiet_hours_enabled.value == true', label: { en: 'Quiet hours start (HH:MM)', zh: '免打扰开始（HH:MM）' } },
  { key: 'quiet_hours_end', type: 'textinput', value: '07:00', condition: 'quiet_hours_enabled.value == true', label: { en: 'Quiet hours end (HH:MM)', zh: '免打扰结束（HH:MM）' } },
  {
    key: 'rules_note', type: 'text', alerttype: 'info', value: '',
    label: {
      en: 'Triggers can pulse, elevate and pin the affected slot or event. Quiet hours and the DND pill silence non-critical pulses; **critical keyword alerts always break through**.',
      zh: '触发器可对相关槽位或事件执行脉冲、加权与置顶。免打扰时段与顶栏 DND 会压制非关键脉冲；**关键告警始终保底显示**。',
    },
  },
  { key: 'rules_group_end', type: 'groupend' },

  /* ---------------- companion / data ---------------- */
  { key: 'data_group', type: 'group', label: { en: 'Local companion (optional)', zh: '本地伴侣程序（可选）' } },
  { key: 'companion_enabled', type: 'bool', value: false, label: { en: 'Connect to local companion', zh: '连接本地伴侣采集器' } },
  { key: 'companion_port', type: 'textinput', value: '17890', condition: 'companion_enabled.value == true', label: { en: 'Companion port on 127.0.0.1 (1024–65535)', zh: '伴侣端口 127.0.0.1（1024–65535）' } },
  { key: 'companion_token', type: 'textinput', value: '', condition: 'companion_enabled.value == true', label: { en: 'Optional shared token', zh: '可选共享令牌' } },
  { key: 'simulation_fallback', type: 'bool', value: true, label: { en: 'Simulated fallback when companion is offline', zh: '伴侣离线时降级为模拟系统流' } },
  {
    key: 'companion_note', type: 'text', alerttype: 'info', value: '',
    label: {
      en: 'No executable ships inside the wallpaper. Without a companion it shows **audio spectrum + media + clearly labelled simulation**. Turn on the local companion to stream real CPU/GPU/memory/network/process data over ws://127.0.0.1 only.',
      zh: '壁纸内不包含任何可执行文件。未连接伴侣时显示 **音频频谱 + 媒体信息 + 明确标注的模拟系统流**；开启本地伴侣后，仅通过 ws://127.0.0.1 推送真实 CPU/GPU/内存/网络/进程遥测。',
    },
  },
  { key: 'data_group_end', type: 'groupend' },
];

/* ------------------------------------------------------------------ */
/* Localization + project.json generation helpers                      */
/* ------------------------------------------------------------------ */

export function propertyToken(key: string): string {
  return `user_${key}`;
}

export function optionToken(key: string, index: number): string {
  return `user_${key}_opt_${index}`;
}

export function buildLocalization(): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const { code, lang } of WE_LOCALE_VARIANTS) {
    const block: Record<string, string> = {};
    const pack = getTranslatedPack(lang);
    const pick = (token: string, source: BiText): string => {
      if (lang === 'en') return source.en;
      if (lang === 'zh') return source.zh;
      return pack?.we[token] ?? source.en;
    };
    for (const spec of WE_PROPERTY_SPECS) {
      if (spec.label) {
        const token = propertyToken(spec.key);
        block[token] = pick(token, spec.label);
      }
      spec.options?.forEach((opt, i) => {
        const token = optionToken(spec.key, i);
        block[token] = pick(token, opt.label);
      });
    }
    out[code] = block;
  }
  return out;
}

export function buildGeneralProperties(): Record<string, Record<string, unknown>> {
  const props: Record<string, Record<string, unknown>> = {};
  WE_PROPERTY_SPECS.forEach((spec, index) => {
    const order = 100 + index;
    if (spec.type === 'groupend') {
      props[spec.key] = { order, type: 'groupend' };
      return;
    }
    const base: Record<string, unknown> = {
      order,
      type: spec.type,
      value: spec.value ?? '',
    };
    if (spec.type === 'group' || spec.type === 'text') {
      base.text = propertyToken(spec.key);
      if (spec.type === 'text') base.alerttype = spec.alerttype ?? 'none';
    } else {
      base.text = propertyToken(spec.key);
    }
    if (spec.min !== undefined) base.min = spec.min;
    if (spec.max !== undefined) base.max = spec.max;
    if (spec.type === 'slider') {
      base.fraction = spec.fraction === true;
      if (spec.fraction) {
        base.precision = spec.precision ?? 2;
        base.step = spec.step ?? 0.1;
      }
    }
    if (spec.options) {
      base.options = spec.options.map((opt, i) => ({ label: optionToken(spec.key, i), value: opt.value }));
    }
    if (spec.condition) base.condition = spec.condition;
    props[spec.key] = base;
  });
  return props;
}

/** Derived map of defaults for runtime input properties (layout elements excluded). */
export function getPropertyDefaults(): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const spec of WE_PROPERTY_SPECS) {
    if (['group', 'groupend', 'text'].includes(spec.type)) continue;
    out[spec.key] = spec.value as string | number | boolean;
  }
  return out;
}

export const PROJECT_TITLE = 'CLT // ORBITAL — Live HUD';
export const PROJECT_DESCRIPTION = [
  'A silver-on-black sci-fi FUI desktop ring HUD: barcode-matrix slots, inner light filaments, audio-reactive halo and a local-first live system telemetry panel.',
  '银白科幻圆环 · 条形码矩阵槽位 · 内环光丝流转。默认纯前端离线运行：音频频谱 + 媒体信息 + 模拟系统流；可选本地伴侣程序通过 ws://127.0.0.1 推送真实 CPU/GPU/内存/网络/进程遥测。',
  'Optional support, never required: Buy Me a Coffee — https://buymeacoffee.com/gugugubear · Ko-fi — https://ko-fi.com/gugugubear',
  '可选支持作者（完全自愿）：Buy Me a Coffee — https://buymeacoffee.com/gugugubear · Ko-fi — https://ko-fi.com/gugugubear',
  'Two surface skins: ORBITAL (classic silver ring) and SHIPBOARD (original shipboard operator terminal) with three colour ship series — OXIDE, HARBOUR and DRIFT.',
  '两套界面皮肤：ORBITAL（经典银白圆环）与 SHIPBOARD（原创舰载操作终端），后者提供 OXIDE / HARBOUR / DRIFT 三套舰系配色。',
  'No executable is bundled. No data leaves your computer. Companion setup and preset authoring are documented separately and are not required for the wallpaper.',
].join('\n\n');

export function buildProjectJson(): Record<string, unknown> {
  return {
    title: PROJECT_TITLE,
    description: PROJECT_DESCRIPTION,
    type: 'web',
    file: 'index.html',
    tags: ['Sci-Fi'],
    contentrating: 'Everyone',
    ratingsex: 'none',
    ratingviolence: 'none',
    general: {
      supportsaudioprocessing: true,
      properties: buildGeneralProperties(),
      localization: buildLocalization(),
    },
  };
}
