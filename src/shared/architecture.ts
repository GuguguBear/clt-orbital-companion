import type { ArchitectureId } from './types';

export interface ArchitectureSpec {
  id: ArchitectureId;
  code: string;
  zh: string;
  en: string;
  descZh: string;
  descEn: string;
}

/**
 * Structural layout themes. Unlike `theme` (a colour palette), these change
 * where the HUD stage and the six instrument panels live and how they relate.
 * The runtime consumes the id via `data-arch`; Preset Studio renders the same
 * list as selectable architecture cards.
 */
export const ARCHITECTURES: readonly ArchitectureSpec[] = [
  {
    id: 'orbital',
    code: '01',
    zh: '轨道中枢',
    en: 'ORBITAL CORE',
    descZh: '经典均衡三栏，圆环居中，左右仪表面板环绕。',
    descEn: 'Balanced three-column orbital HUD with the ring at centre.',
  },
  {
    id: 'command',
    code: '02',
    zh: '舰桥指挥',
    en: 'COMMAND DECK',
    descZh: '左侧全高指挥席；主舞台居右上，网络/信号/媒体组成底部控制坞。',
    descEn: 'Full-height left console, stage at top-right and a bottom-right dock.',
  },
  {
    id: 'bento',
    code: '03',
    zh: '矩阵舱室',
    en: 'BENTO OPS',
    descZh: '主舞台占据左上 2×2 大格，遥测、流程、网络等面板拼成战情马赛克。',
    descEn: 'Stage owns the top-left 2×2 tile; instruments form an asymmetric mosaic.',
  },
  {
    id: 'sidecar',
    code: '04',
    zh: '侧舷仪阵',
    en: 'SIDECAR MATRIX',
    descZh: '主舞台独占左侧，六个面板在右侧排成 2×3 密集仪表阵。',
    descEn: 'Stage fills the left field; six instruments form a 2×3 right matrix.',
  },
  {
    id: 'cinema',
    code: '05',
    zh: '幕场影院',
    en: 'CINEMA STAGE',
    descZh: '宽幅主舞台占据整个上部，六个面板压缩为底部六联控制坞。',
    descEn: 'A wide upper stage with a six-card instrument dock along the bottom.',
  },
  {
    id: 'cockpit',
    code: '06',
    zh: '舱盖全息',
    en: 'COCKPIT VEIL',
    descZh: 'HUD 舞台铺满全幅，左右仪表面板以半透明悬浮控制席叠在两侧。',
    descEn: 'Full-bleed HUD with translucent side consoles floating over the veil.',
  },
  {
    id: 'zenith',
    code: '07',
    zh: '天穹天桥',
    en: 'ZENITH ARRAY',
    descZh: '顶部三联、中部横向主舞台、底部三联，形成广播级天桥布局。',
    descEn: 'Top three instruments, a panoramic centre stage and a bottom three-instrument row.',
  },
  {
    id: 'twinrack',
    code: '08',
    zh: '双列机架',
    en: 'TWIN RACKS',
    descZh: '中央竖向门户舞台，两侧各有一组上下错落的仪表面板机架。',
    descEn: 'A tall central portal stage flanked by two asymmetric instrument racks.',
  },
  {
    id: 'spine',
    code: '09',
    zh: '脊线终端',
    en: 'SPINE TERMINAL',
    descZh: '顶部栏变为左侧竖向指挥脊，品牌/状态/控制全部沿脊线排列。',
    descEn: 'The top bar becomes a vertical command spine down the left edge.',
  },
  {
    id: 'monolith',
    code: '10',
    zh: '黑碑终端',
    en: 'MONOLITH',
    descZh: '左侧 3×2 密集面板墙，右侧保留一块通高的黑碑式核心门户。',
    descEn: 'A dense 3×2 panel wall on the left and a full-height monolith portal on the right.',
  },
  {
    id: 'fiber',
    code: '11',
    zh: '纤维光场',
    en: 'FIBER FIELD',
    descZh: '收窄两侧玻璃仪舱、放大中央圆环舞台；专属纤维束、珠链轨道与径向事件脉冲，并附信号因果追踪。',
    descEn: 'Narrow glass side consoles frame a larger ring stage with fibre bundles, bead orbits, radial event bursts and a live signal trace.',
  },
];

export const ARCHITECTURE_IDS: ArchitectureId[] = ARCHITECTURES.map((a) => a.id);
export const DEFAULT_ARCHITECTURE: ArchitectureId = 'orbital';

export function isArchitectureId(value: unknown): value is ArchitectureId {
  return typeof value === 'string' && (ARCHITECTURE_IDS as string[]).includes(value);
}
