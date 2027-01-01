import { cloneConfig, createDefaultConfig, ensureSlotCapacity, PALETTES, SLOT_PRESETS, type SlotPresetId } from '../shared/defaults';
import type { HudConfig } from '../shared/types';

export interface FullPreset {
  id: string;
  name: string;
  en: string;
  desc: string;
  build: () => HudConfig;
}

export function applySlotPack(config: HudConfig, pack: SlotPresetId): HudConfig {
  const out = cloneConfig(config);
  const slots = SLOT_PRESETS[pack]();
  if (pack === 'realtime64') {
    // Dense live matrix: always 64 sectors, and its promise is real-or-absent data only.
    out.slots = slots;
    out.appearance.ring.slotCount = 64;
    out.companion.fallbackSimulation = false;
    return out;
  }
  out.slots = ensureSlotCapacity(slots, slots.length);
  out.appearance.ring.slotCount = pack === 'minimal' ? 12 : Math.max(out.appearance.ring.slotCount, slots.length);
  if (pack === 'minimal') out.appearance.ring.slotCount = 12;
  out.slots = ensureSlotCapacity(out.slots, out.appearance.ring.slotCount);
  return out;
}

export const FULL_PRESETS: FullPreset[] = [
  {
    id: 'orbital-silver',
    name: '轨道银白',
    en: 'ORBITAL SILVER',
    desc: '默认 24 通道 · 遥测优先 · 完整左右仪表面板 · 均衡性能档',
    build: () => createDefaultConfig(),
  },
  {
    id: 'frost-signal',
    name: '霜蓝信号阵列',
    en: 'FROST SIGNAL',
    desc: '36 槽位 · 信号优先 · Orbitron 几何宽体 · 更高光丝与条形码密度',
    build: () => {
      const c = createDefaultConfig();
      c.meta.name = 'FROST SIGNAL // 霜蓝信号阵列';
      c.meta.description = '36 扇区信号优先布局，冰蓝强调色与 Orbitron 宽体标题，适合高吞吐消息桌面。';
      c.appearance.theme = 'frost';
      c.appearance.colors = { ...PALETTES.frost };
      c.appearance.fonts = { display: 'Orbitron', mono: 'Share Tech Mono', scale: 0.98 };
      c.appearance.ring.slotCount = 36;
      c.appearance.ring.rotationSpeed = 0.55;
      c.appearance.ring.filamentDensity = 1.25;
      c.appearance.ring.matrixDensity = 1.15;
      c.appearance.material = { scanlines: 0.1, grain: 0.04, vignette: 0.7, frost: 0.6 };
      c.appearance.motion.audioReactivity = 1.15;
      c.slots = ensureSlotCapacity(SLOT_PRESETS.signal(), 36);
      c.privacy.maskNotifications = 'partial';
      return c;
    },
  },
  {
    id: 'solar-minimal',
    name: '曜金极简',
    en: 'SOLAR MINIMAL',
    desc: '12 槽位 · 仅保留核心遥测与网络/信号面板 · 低转速 · 静奢曜金',
    build: () => {
      const c = createDefaultConfig();
      c.meta.name = 'SOLAR MINIMAL // 曜金极简';
      c.meta.description = '十二扇区极简环形界面，曜金强调色与低动态，适合专注与低功耗场景。';
      c.appearance.theme = 'gold';
      c.appearance.colors = { ...PALETTES.gold };
      c.appearance.fonts.scale = 1.04;
      c.appearance.ring.slotCount = 12;
      c.appearance.ring.rotationSpeed = 0.2;
      c.appearance.ring.filamentDensity = 0.8;
      c.appearance.ring.matrixDensity = 0.9;
      c.appearance.material = { scanlines: 0.08, grain: 0.04, vignette: 0.78, frost: 0.68 };
      c.appearance.motion = { level: 'calm', performanceTier: 'eco', audioReactivity: 0.8 };
      c.appearance.modules = {
        leftRail: true, rightRail: true, processes: false, network: true, events: true, media: false, clock: true, footer: true,
      };
      c.slots = SLOT_PRESETS.minimal().slice(0, 12);
      return c;
    },
  },
  {
    id: 'ember-watch',
    name: '余烬警戒',
    en: 'EMBER WATCH',
    desc: '32 槽位 · 画质档 · 高密矩阵与扫描线 · 强光丝 · 暖橙告警色',
    build: () => {
      const c = createDefaultConfig();
      c.meta.name = 'EMBER WATCH // 余烬警戒';
      c.meta.description = '针对性能压测与高频信号场景的 32 槽位警戒模式，高密条形码矩阵与暖橙配色。';
      c.appearance.theme = 'ember';
      c.appearance.colors = { ...PALETTES.ember };
      c.appearance.ring.slotCount = 32;
      c.appearance.ring.rotationSpeed = 0.45;
      c.appearance.ring.filamentDensity = 1.4;
      c.appearance.ring.matrixDensity = 1.3;
      c.appearance.material = { scanlines: 0.24, grain: 0.1, vignette: 0.7, frost: 0.42 };
      c.appearance.motion = { level: 'full', performanceTier: 'quality', audioReactivity: 1.2 };
      c.slots = ensureSlotCapacity(SLOT_PRESETS.signal(), 32);
      return c;
    },
  },
  {
    id: 'realtime-matrix-64',
    name: '64 路全实时矩阵',
    en: 'REALTIME MATRIX 64',
    desc: '64 个互不重复的实机信号源 · 14 系统指标 + 16 逐核负载 + 34 CPU 实时进程排名 · 严格无模拟，离线显示 --',
    build: () => {
      const c = createDefaultConfig();
      c.meta.name = 'REALTIME MATRIX 64 // 64 路全实时矩阵';
      c.meta.description = '64 个互不重复的实机信号源，需要本地伴侣实时遥测；不生成任何模拟数据，离线时所有通道显示 --。';
      c.appearance.theme = 'frost';
      c.appearance.colors = { ...PALETTES.frost };
      c.appearance.architecture = 'orbital';
      c.appearance.fonts = { display: 'Rajdhani', mono: 'Share Tech Mono', scale: 1 };
      c.appearance.ring.slotCount = 64;
      c.appearance.ring.rotationSpeed = 0.22;
      c.appearance.ring.matrixDensity = 1.35;
      c.appearance.ring.filamentDensity = 0.75;
      c.appearance.material = { scanlines: 0.18, grain: 0.05, vignette: 0.72, frost: 0.6 };
      c.appearance.motion = { level: 'full', performanceTier: 'balanced', audioReactivity: 0.8 };
      c.appearance.modules = {
        leftRail: true, rightRail: true, processes: false, network: false, events: false, media: false, clock: true, footer: true,
      };
      c.slots = SLOT_PRESETS.realtime64();
      c.companion.fallbackSimulation = false;
      return c;
    },
  },
  {
    id: 'shipboard-oxide',
    name: '舰载终端 · OXIDE',
    en: 'SHIPBOARD OXIDE',
    desc: '原创舰载操作终端 · 绛红舰系 · 深蓝黑 MFD 面板 · 青色仪表 · 实心面板低磨砂 · 24 路遥测',
    build: () => {
      const c = createDefaultConfig();
      c.meta.name = 'SHIPBOARD OXIDE // 舰载终端';
      c.meta.description = '原创舰载终端皮肤：绛红舰系、指挥舱标题带、青色仪表与真实状态灯；深色实心 MFD 面板，24 路遥测优先。';
      c.appearance.skin = 'shipboard';
      c.appearance.theme = 'oxide';
      c.appearance.colors = { ...PALETTES.oxide };
      c.appearance.fonts = { display: 'Rajdhani', mono: 'JetBrains Mono', scale: 1 };
      c.appearance.ring.rotationSpeed = 0.22;
      c.appearance.ring.matrixDensity = 1.15;
      c.appearance.material = { scanlines: 0.1, grain: 0.035, vignette: 0.7, frost: 0.38 };
      return c;
    },
  },
  {
    id: 'shipboard-harbour',
    name: '舰载终端 · HARBOUR',
    en: 'SHIPBOARD HARBOUR',
    desc: '原创舰载操作终端 · 冷蓝旗舰 · 蓝色识别带 · 琥珀警示 · 略大读数 · 24 路遥测',
    build: () => {
      const c = createDefaultConfig();
      c.meta.name = 'SHIPBOARD HARBOUR // 舰载终端';
      c.meta.description = '原创舰载终端皮肤：冷蓝旗舰舰系、蓝色识别带、琥珀警示与略大读数；强调可读性的 24 路遥测布局。';
      c.appearance.skin = 'shipboard';
      c.appearance.theme = 'harbour';
      c.appearance.colors = { ...PALETTES.harbour };
      c.appearance.fonts = { display: 'Rajdhani', mono: 'JetBrains Mono', scale: 1.03 };
      c.appearance.ring.rotationSpeed = 0.18;
      c.appearance.ring.matrixDensity = 1.05;
      c.appearance.ring.filamentDensity = 0.9;
      c.appearance.material = { scanlines: 0.08, grain: 0.03, vignette: 0.68, frost: 0.42 };
      return c;
    },
  },
  {
    id: 'shipboard-drift',
    name: '舰载终端 · DRIFT',
    en: 'SHIPBOARD DRIFT',
    desc: '原创舰载操作终端 · 橙棕货船 · 煤黑底 · Atari 橙识别 · CRT 绿状态 · 更明显的旧设备质感',
    build: () => {
      const c = createDefaultConfig();
      c.meta.name = 'SHIPBOARD DRIFT // 舰载终端';
      c.meta.description = '原创舰载终端皮肤：橙棕货船舰系、煤黑底与 Atari 橙识别、CRT 绿状态、Share Tech Mono 等宽字与更明显的旧设备质感。';
      c.appearance.skin = 'shipboard';
      c.appearance.theme = 'drift';
      c.appearance.colors = { ...PALETTES.drift };
      c.appearance.fonts = { display: 'Rajdhani', mono: 'Share Tech Mono', scale: 0.98 };
      c.appearance.ring.rotationSpeed = 0.28;
      c.appearance.ring.matrixDensity = 1.28;
      c.appearance.ring.filamentDensity = 0.85;
      c.appearance.material = { scanlines: 0.18, grain: 0.085, vignette: 0.74, frost: 0.3 };
      c.appearance.motion = { level: 'calm', performanceTier: 'balanced', audioReactivity: 0.9 };
      return c;
    },
  },
];

export function findPresetByTheme(theme: string): FullPreset {
  return FULL_PRESETS.find((p) => p.id === theme) ?? FULL_PRESETS[0];
}
