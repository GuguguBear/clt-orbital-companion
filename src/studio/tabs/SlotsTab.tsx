import { useMemo, useState } from 'preact/hooks';
import type { DragEvent } from 'preact/compat';
import { telemetrySlots, type SlotPresetId } from '../../shared/defaults';
import { slotSourceIdentity, uniqueSlotSourceCount } from '../../shared/liveSources';
import { BUCKET_BY_KEY, BUCKET_DEFS, METRIC_BY_KEY, METRIC_DEFS } from '../../shared/metrics';
import type { BucketKey, HudConfig, MetricKey, SlotBinding, SlotSourceType } from '../../shared/types';
import { Icon } from '../../ui/Icon';
import { ActionButton, ChipInput, Section, SelectField, SliderField, TextField, ToggleField } from '../controls';
import { applySlotPack } from '../presets';

interface DragSourceDef {
  id: string;
  label: string;
  short: string;
  group: string;
  sourceType: SlotSourceType;
  metric?: MetricKey;
  bucket?: BucketKey;
  keywords?: string[];
  processName?: string;
  coreIndex?: number;
  processRank?: number;
  meta: string;
  category: 'metric' | 'bucket' | 'app' | 'process' | 'core' | 'rank';
}

const SLOT_GROUP_BY_METRIC: Record<string, string> = {
  compute: 'compute', memory: 'memory', io: 'storage', network: 'network', system: 'system',
};

const APP_SOURCES: DragSourceDef[] = [
  { id: 'app:wechat', label: '微信', short: 'WX', group: 'signal', sourceType: 'bucket', bucket: 'im', keywords: ['微信', 'WeChat'], meta: 'IM · 微信 / WeChat', category: 'app' },
  { id: 'app:feishu', label: '飞书', short: 'FS', group: 'signal', sourceType: 'bucket', bucket: 'im', keywords: ['飞书', 'Feishu'], meta: 'IM · 飞书', category: 'app' },
  { id: 'app:slack', label: 'Slack', short: 'SLK', group: 'signal', sourceType: 'bucket', bucket: 'im', keywords: ['Slack'], meta: 'IM · Slack', category: 'app' },
  { id: 'app:outlook', label: 'Outlook', short: 'OUT', group: 'signal', sourceType: 'bucket', bucket: 'mail', keywords: ['Outlook', '邮件', 'Mail'], meta: 'MAIL · Outlook', category: 'app' },
  { id: 'app:ci', label: 'CI Pipeline', short: 'CI', group: 'work', sourceType: 'bucket', bucket: 'build', keywords: ['CI Pipeline'], meta: 'BUILD · CI Pipeline', category: 'app' },
  { id: 'app:calendar', label: '日历', short: 'CAL', group: 'signal', sourceType: 'bucket', bucket: 'calendar', keywords: ['日历', 'Calendar'], meta: 'CAL · 日历', category: 'app' },
  { id: 'app:security', label: '安全告警', short: 'SEC', group: 'signal', sourceType: 'bucket', bucket: 'security', keywords: ['安全', '端点防护', 'Security'], meta: 'SEC · 安全中心', category: 'app' },
];

const PROCESS_SOURCES: DragSourceDef[] = [
  'Wallpaper Engine', 'msedge.exe', 'chrome.exe', 'Code.exe', 'Spotify.exe', 'WeChat.exe', 'explorer.exe', 'dwm.exe',
].map((name, i) => ({
  id: `proc:${name}`,
  label: name.replace(/\.exe$/i, ''),
  short: `P${i + 1}`,
  group: 'system',
  sourceType: 'process' as const,
  processName: name,
  meta: `PROCESS · ${name}`,
  category: 'process' as const,
}));

const METRIC_SOURCES: DragSourceDef[] = METRIC_DEFS.map((d) => ({
  id: `metric:${d.key}`,
  label: d.label.zh,
  short: d.short,
  group: SLOT_GROUP_BY_METRIC[d.group] ?? 'compute',
  sourceType: 'metric' as const,
  metric: d.key,
  meta: `${d.short} · ${d.unit}`,
  category: 'metric' as const,
}));

const BUCKET_SOURCES: DragSourceDef[] = BUCKET_DEFS.filter((b) => b.key !== 'reserve').map((b) => ({
  id: `bucket:${b.key}`,
  label: b.label.zh,
  short: b.code,
  group: b.group,
  sourceType: 'bucket' as const,
  bucket: b.key,
  meta: `${b.code} · 事件桶`,
  category: 'bucket' as const,
}));

const CORE_SOURCES: DragSourceDef[] = Array.from({ length: 64 }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');
  return {
    id: `core:${i + 1}`,
    label: `CORE ${n}`,
    short: `C${n}`,
    group: 'compute',
    sourceType: 'core' as const,
    coreIndex: i + 1,
    meta: `LOGICAL CPU #${n} · 实测负载`,
    category: 'core' as const,
  };
});

const RANK_SOURCES: DragSourceDef[] = Array.from({ length: 40 }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');
  return {
    id: `rank:${i + 1}`,
    label: `RANK ${n}`,
    short: `P${n}`,
    group: 'system',
    sourceType: 'cpuRank' as const,
    processRank: i + 1,
    meta: `CPU TOP #${n} · 实时进程排名`,
    category: 'rank' as const,
  };
});

const ALL_SOURCES = [
  ...METRIC_SOURCES,
  ...BUCKET_SOURCES,
  ...APP_SOURCES,
  ...PROCESS_SOURCES,
  ...CORE_SOURCES,
  ...RANK_SOURCES,
];

function encodeSource(source: DragSourceDef): string {
  return 'clt-source:' + JSON.stringify(source);
}

function applySource(slot: SlotBinding, source: DragSourceDef): void {
  slot.label = source.label;
  slot.short = source.short;
  slot.group = source.group;
  slot.sourceType = source.sourceType;
  delete slot.metric;
  delete slot.bucket;
  delete slot.processName;
  delete slot.coreIndex;
  delete slot.processRank;
  if (source.sourceType === 'metric') slot.metric = source.metric;
  else if (source.sourceType === 'bucket') {
    slot.bucket = source.bucket;
    slot.keywords = source.keywords ? source.keywords.slice() : [];
    slot.regex = '';
  } else if (source.sourceType === 'process') {
    slot.processName = source.processName;
    slot.keywords = [];
    slot.regex = '';
  } else if (source.sourceType === 'core') {
    slot.coreIndex = source.coreIndex;
    slot.keywords = [];
    slot.regex = '';
  } else {
    slot.processRank = source.processRank;
    slot.keywords = [];
    slot.regex = '';
  }
  if (slot.flowTarget === slot.id) slot.flowTarget = 'core';
}

function applyDefaultSourceForType(slot: SlotBinding, type: SlotSourceType): void {
  const src = type === 'metric'
    ? METRIC_SOURCES[0]
    : type === 'bucket'
      ? BUCKET_SOURCES[0]
      : type === 'process'
        ? PROCESS_SOURCES[0]
        : type === 'core'
          ? CORE_SOURCES[0]
          : RANK_SOURCES[0];
  applySource(slot, src);
}

function sourceSummary(slot: SlotBinding): string {
  if (slot.sourceType === 'metric' && slot.metric) {
    const d = METRIC_BY_KEY[slot.metric];
    return `${d.short} · ${d.label.zh}`;
  }
  if (slot.sourceType === 'bucket' && slot.bucket) {
    const d = BUCKET_BY_KEY[slot.bucket];
    const filter = slot.keywords.length ? ` · ${slot.keywords.join(' / ')}` : '';
    const rx = slot.regex ? ` · /${slot.regex}/` : '';
    return `${d.code} · ${d.label.zh}${filter}${rx}`;
  }
  if (slot.sourceType === 'core') return `CORE ${String(slot.coreIndex ?? 0).padStart(2, '0')} · 逻辑核心负载`;
  if (slot.sourceType === 'cpuRank') return `#${String(slot.processRank ?? 0).padStart(2, '0')} · CPU 排名`;
  return `PROC · ${slot.processName || '—'}`;
}

function readDrop(e: DragEvent<Element>): { kind: 'source'; source: DragSourceDef } | { kind: 'slot'; id: string } | null {
  const dt = e.dataTransfer;
  if (!dt) return null;
  const text = dt.getData('text/plain') || dt.getData('application/x-clt-drag');
  if (!text) return null;
  if (text.startsWith('clt-source:')) {
    try {
      const parsed = JSON.parse(text.slice('clt-source:'.length)) as DragSourceDef;
      // Prefer the canonical definition when the id is known.
      return { kind: 'source', source: ALL_SOURCES.find((s) => s.id === parsed.id) ?? parsed };
    } catch {
      return null;
    }
  }
  if (text.startsWith('clt-slot:')) return { kind: 'slot', id: text.slice('clt-slot:'.length) };
  return null;
}

function polar(cx: number, cy: number, r: number, a: number): [number, number] {
  return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
}

function wedge(cx: number, cy: number, rIn: number, rOut: number, a0: number, a1: number): string {
  const [x0, y0] = polar(cx, cy, rOut, a0);
  const [x1, y1] = polar(cx, cy, rOut, a1);
  const [x2, y2] = polar(cx, cy, rIn, a1);
  const [x3, y3] = polar(cx, cy, rIn, a0);
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${rOut} ${rOut} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} L${x2.toFixed(2)} ${y2.toFixed(2)} A${rIn} ${rIn} 0 ${large} 0 ${x3.toFixed(2)} ${y3.toFixed(2)} Z`;
}

export function SlotsTab({ config, update }: { config: HudConfig; update: (fn: (draft: HudConfig) => void) => void }) {
  const count = config.appearance.ring.slotCount;
  const visible = config.slots.slice(0, count);
  const hiddenCount = Math.max(0, config.slots.length - count);
  const [selectedId, setSelectedId] = useState<string>(visible[0]?.id ?? '');
  const selected = visible.find((s) => s.id === selectedId) ?? visible[0];
  const selectedIndex = selected ? visible.findIndex((s) => s.id === selected.id) : -1;
  const [query, setQuery] = useState('');
  const [dropHover, setDropHover] = useState<string | null>(null);
  const [dragOverMap, setDragOverMap] = useState<number | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return ALL_SOURCES;
    return ALL_SOURCES.filter((s) => `${s.label} ${s.meta} ${s.short} ${s.group}`.toLowerCase().includes(q));
  }, [query]);

  const groups: Array<{ id: DragSourceDef['category']; title: string; code: string }> = [
    { id: 'metric', title: '遥测指标', code: 'MT' },
    { id: 'bucket', title: '事件桶', code: 'BK' },
    { id: 'app', title: '应用 / 通知源', code: 'AP' },
    { id: 'process', title: '进程桶', code: 'PR' },
    { id: 'core', title: '逻辑核心（逐核）', code: 'CP' },
    { id: 'rank', title: 'CPU 排名进程', code: 'RK' },
  ];

  const dragSourceStart = (e: DragEvent<Element>, src: DragSourceDef) => {
    e.dataTransfer?.setData('text/plain', encodeSource(src));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
    setDropHover(src.id);
  };
  const dragSlotStart = (e: DragEvent<Element>, id: string) => {
    e.dataTransfer?.setData('text/plain', `clt-slot:${id}`);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    setDropHover(id);
  };
  const endDrag = () => {
    setDropHover(null);
    setDragOverMap(null);
  };

  const bindSourceAt = (index: number, src: DragSourceDef) => {
    const id = visible[index]?.id;
    if (!id) return;
    update((d) => {
      const slot = d.slots[index];
      if (slot) applySource(slot, src);
    });
    setSelectedId(id);
  };

  const moveSlot = (targetIndex: number, draggedId: string) => {
    if (visible[targetIndex]?.id === draggedId) return;
    update((d) => {
      const from = d.slots.findIndex((s) => s.id === draggedId);
      const to = targetIndex;
      if (from < 0 || to < 0 || from === to) return;
      const [moved] = d.slots.splice(from, 1);
      d.slots.splice(to, 0, moved);
    });
  };

  const handleDropAt = (e: DragEvent<Element>, index: number) => {
    e.preventDefault();
    const payload = readDrop(e);
    endDrag();
    if (!payload) return;
    if (payload.kind === 'source') bindSourceAt(index, payload.source);
    else moveSlot(index, payload.id);
  };

  const updateSelected = (fn: (slot: SlotBinding) => void) => {
    if (!selected) return;
    update((d) => {
      const slot = d.slots.find((s) => s.id === selected.id);
      if (slot) fn(slot);
    });
  };

  const applyPack = (pack: SlotPresetId) => {
    update((d) => {
      const next = applySlotPack(d, pack);
      d.slots = next.slots;
      d.appearance.ring.slotCount = next.appearance.ring.slotCount;
      d.companion.fallbackSimulation = next.companion.fallbackSimulation;
    });
    setSelectedId(visible[0]?.id ?? '');
  };

  const resetSelected = () => {
    if (!selected) return;
    const base = telemetrySlots().find((s) => s.id === selected.id);
    if (!base) return;
    updateSelected((slot) => {
      const id = slot.id;
      Object.assign(slot, JSON.parse(JSON.stringify(base)) as SlotBinding, { id });
      if (slot.flowTarget === id) slot.flowTarget = 'core';
    });
  };

  const defaultResetAvailable = selected ? telemetrySlots().some((s) => s.id === selected.id) : false;
  const regexError = (() => {
    if (!selected || !selected.regex) return '';
    try {
      new RegExp(selected.regex);
      return '';
    } catch (err) {
      return `正则无效：${(err as Error).message}`;
    }
  })();
  const groupOptions = Array.from(new Set(['compute', 'memory', 'storage', 'network', 'signal', 'work', 'ambient', 'system', selected?.group ?? 'signal']));
  const flowOptions = [
    { value: 'core', label: '核心汇聚 CORE' },
    ...visible.filter((s) => s.id !== selected?.id).map((s) => ({ value: s.id, label: `${String(visible.findIndex((x) => x.id === s.id) + 1).padStart(2, '0')} · ${s.label}` })),
  ];
  const cx = 140;
  const cy = 140;
  const step = visible.length ? (Math.PI * 2) / visible.length : Math.PI * 2;
  const labelEvery = visible.length > 36 ? 3 : visible.length > 24 ? 2 : 1;
  const uniqueSources = uniqueSlotSourceCount(visible);
  const duplicateCount = visible.length - uniqueSources;
  const selectedIdentity = selected ? slotSourceIdentity(selected) : '';
  const selectedSourceRepeats = selected
    ? visible.filter((s) => slotSourceIdentity(s) === selectedIdentity).length
    : 0;

  return (
    <div class="tab-stack slots-tab">
      <Section
        title="槽位绑定与分组"
        kicker="DRAG & DROP · SECTORS / SOURCES"
        right={
          <div class="pack-row">
            <span class="sec-note">载入槽位包</span>
            <button type="button" class="mini-btn" onClick={() => applyPack('telemetry')}>遥测优先</button>
            <button type="button" class="mini-btn" onClick={() => applyPack('signal')}>信号优先</button>
            <button type="button" class="mini-btn" onClick={() => applyPack('minimal')}>极简 12</button>
            <button type="button" class="mini-btn" onClick={() => applyPack('realtime64')}>全实时 64</button>
          </div>
        }
      >
        <div class="slots-layout">
          <aside class="source-lib">
            <div class="lib-head">
              <span class="lib-title"><i />信号源库</span>
              <span class="lib-count">{filtered.length}</span>
            </div>
            <div class="lib-search">
              <Icon name="target" size={13} />
              <input
                type="search"
                value={query}
                placeholder="搜索指标 / 应用 / 进程…"
                spellcheck={false}
                onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
              />
              {query ? <button type="button" aria-label="清除搜索" onClick={() => setQuery('')}><Icon name="x" size={12} /></button> : null}
            </div>
            <div class="lib-scroll">
              {groups.map((g) => {
                const items = filtered.filter((s) => s.category === g.id);
                if (!items.length) return null;
                return (
                  <div class="lib-group" key={g.id}>
                    <div class="lib-group-head"><span>{g.title}</span><em>{g.code} · {items.length}</em></div>
                    {items.map((src) => (
                      <div
                        key={src.id}
                        class={`src-card ${dropHover === src.id ? 'is-dragging' : ''}`}
                        draggable
                        onDragStart={(e) => dragSourceStart(e, src)}
                        onDragEnd={endDrag}
                        title={`拖拽到扇区或槽位卡片：${src.label}（${src.meta}）`}
                      >
                        <span class="src-grip"><Icon name="grip" size={12} /></span>
                        <span class="src-main">
                          <b>{src.label}</b>
                          <em>{src.meta}</em>
                        </span>
                        <span class="src-short">{src.short}</span>
                      </div>
                    ))}
                  </div>
                );
              })}
              {!filtered.length ? <div class="lib-empty">没有匹配的信号源</div> : null}
            </div>
            <div class="lib-foot">拖拽卡片 → 松手绑定 / 排序</div>
          </aside>

          <div class="slot-workspace">
            <div class="slot-topline">
              <SliderField
                label="可见槽位数量"
                hint="12 – 64"
                value={count}
                min={12}
                max={64}
                step={1}
                unit="扇区"
                onChange={(v) => update((d) => { d.appearance.ring.slotCount = Math.round(v); })}
              />
              <div class="slot-topnote">
                <span>已定义 <b>{config.slots.length}</b> 个槽位</span>
                <span class={duplicateCount > 0 ? 'is-hidden-note' : ''}>唯一信号源 <b>{uniqueSources}</b> / {visible.length}{duplicateCount > 0 ? ` · ${duplicateCount} 个重复` : ''}</span>
                {hiddenCount > 0 ? <span class="is-hidden-note">另有 {hiddenCount} 个隐藏槽位保留（提高数量可恢复）</span> : <span>增加数量会自动追加预留通道</span>}
              </div>
            </div>

            <div class="map-card">
              <div class="sector-map-wrap">
                <svg class="sector-map" viewBox="0 0 280 280" role="img" aria-label="扇区绑定图">
                  <circle cx={cx} cy={cy} r={120} class="map-ring-outer" />
                  <circle cx={cx} cy={cy} r={62} class="map-ring-inner" />
                  {visible.map((slot, i) => {
                    const a0 = -Math.PI / 2 + i * step + Math.min(step * 0.13, 0.055);
                    const a1 = -Math.PI / 2 + (i + 1) * step - Math.min(step * 0.13, 0.055);
                    const isSel = slot.id === selected?.id;
                    const isOver = dragOverMap === i;
                    const showLabel = i % labelEvery === 0 || isSel || isOver;
                    const [lx, ly] = polar(cx, cy, 128, -Math.PI / 2 + (i + 0.5) * step);
                    return (
                      <g key={slot.id}>
                        <path
                          d={wedge(cx, cy, 68, 112, a0, a1)}
                          class={`sector-path g-${slot.group} ${isSel ? 'is-selected' : ''} ${isOver ? 'is-drop' : ''} ${!slot.enabled ? 'is-off' : ''}`}
                          data-sector={i}
                          onDragOver={(e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = e.dataTransfer.effectAllowed === 'copy' ? 'copy' : 'move'; if (dragOverMap !== i) setDragOverMap(i); }}
                          onDragLeave={() => { if (dragOverMap === i) setDragOverMap(null); }}
                          onDrop={(e) => handleDropAt(e, i)}
                          onClick={() => setSelectedId(slot.id)}
                        >
                          <title>{`${String(i + 1).padStart(2, '0')} · ${slot.label} · ${sourceSummary(slot)}`}</title>
                        </path>
                        {showLabel ? (
                          <text
                            x={lx}
                            y={ly}
                            class={`sector-label ${isSel ? 'is-selected' : ''}`}
                            text-anchor={Math.cos(-Math.PI / 2 + (i + 0.5) * step) > 0.25 ? 'start' : Math.cos(-Math.PI / 2 + (i + 0.5) * step) < -0.25 ? 'end' : 'middle'}
                          >
                            {String(i + 1).padStart(2, '0')}
                          </text>
                        ) : null}
                      </g>
                    );
                  })}
                  <text x={cx} y={cy - 14} class="map-center-top" text-anchor="middle">SECTORS</text>
                  <text x={cx} y={cy + 17} class="map-center-num" text-anchor="middle">{String(visible.length).padStart(2, '0')}</text>
                  <text x={cx} y={cy + 37} class="map-center-sub" text-anchor="middle">DROP</text>
                </svg>
              </div>
              <div class="map-info">
                <div class="map-info-title"><span>环形扇区</span><em>SECTOR MAP</em></div>
                <p>从左侧信号源库拖拽一张卡片，落到任意扇区或右侧槽位卡片上，即可完成绑定；拖拽槽位卡片可交换顺序。</p>
                <div class="map-legend">
                  <span><i class="lg is-sel" />当前选中</span>
                  <span><i class="lg is-on" />已绑定</span>
                  <span><i class="lg is-off" />停用</span>
                </div>
                {selected ? (
                  <div class="map-selected">
                    <span class="ms-code">SECTOR {String(selectedIndex + 1).padStart(2, '0')}</span>
                    <b>{selected.label}</b>
                    <em>{sourceSummary(selected)}</em>
                  </div>
                ) : null}
              </div>
            </div>

            <div class="slot-grid" aria-label="槽位序列">
              {visible.map((slot, i) => {
                const isSel = slot.id === selected?.id;
                const flowSlot = visible.find((s) => s.id === slot.flowTarget);
                return (
                  <div
                    key={slot.id}
                    class={`slot-card ${isSel ? 'is-selected' : ''} ${!slot.enabled ? 'is-off' : ''} ${dropHover === slot.id ? 'is-dragging' : ''} ${dragOverMap === i ? 'is-drop' : ''}`}
                    draggable
                    data-slot-id={slot.id}
                    data-slot-index={i}
                    onDragStart={(e) => dragSlotStart(e, slot.id)}
                    onDragEnd={endDrag}
                    onDragOver={(e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = e.dataTransfer.effectAllowed === 'copy' ? 'copy' : 'move'; if (dragOverMap !== i) setDragOverMap(i); }}
                    onDragLeave={() => { if (dragOverMap === i) setDragOverMap(null); }}
                    onDrop={(e) => handleDropAt(e, i)}
                    onClick={() => setSelectedId(slot.id)}
                    title="点击编辑 · 拖拽交换顺序 · 可投放信号源"
                  >
                    <span class="slot-grip"><Icon name="grip" size={13} /></span>
                    <span class="slot-code">{String(i + 1).padStart(2, '0')}</span>
                    <span class="slot-card-main">
                      <b>{slot.label}{!slot.enabled ? <i>OFF</i> : null}</b>
                      <em>{sourceSummary(slot)}</em>
                    </span>
                    <span class="slot-flow" title="光丝流向">→ {flowSlot ? flowSlot.label : 'CORE'}</span>
                  </div>
                );
              })}
            </div>

            {selected ? (
              <div class="slot-inspector">
                <div class="insp-head">
                  <div class="insp-title">
                    <span class="insp-code">SECTOR {String(selectedIndex + 1).padStart(2, '0')}</span>
                    <h4>槽位检查器 <em>SLOT INSPECTOR</em></h4>
                  </div>
                  <ActionButton tone="ghost" icon="reset" onClick={resetSelected} disabled={!defaultResetAvailable}>恢复此槽位默认</ActionButton>
                </div>
                <div class="form-grid cols-3">
                  <TextField label="标签" hint="LABEL" value={selected.label} maxLength={24} onChange={(v) => updateSelected((s) => { s.label = v; })} />
                  <TextField label="短标签" hint="SHORT ≤ 8" value={selected.short} maxLength={8} mono onChange={(v) => updateSelected((s) => { s.short = v; })} />
                  <ToggleField label="启用扇区" hint="ENABLED" checked={selected.enabled} onChange={(v) => updateSelected((s) => { s.enabled = v; })} />
                </div>
                <div class="form-grid cols-3 top-gap">
                  <div class="ctl ctl-segmented">
                    <span class="ctl-label">信号源类型<em>SOURCE TYPE</em></span>
                    <div class="seg">
                      {[['metric', '遥测'], ['bucket', '事件桶'], ['process', '进程'], ['core', '核心'], ['cpuRank', 'CPU 排名']].map(([v, l]) => (
                        <button
                          key={v}
                          type="button"
                          class={selected.sourceType === v ? 'is-active' : ''}
                          onClick={() => { if (selected.sourceType !== v) updateSelected((s) => applyDefaultSourceForType(s, v as SlotBinding['sourceType'])); }}
                        >{l}</button>
                      ))}
                    </div>
                  </div>
                  {selected.sourceType === 'metric' ? (
                    <SelectField
                      label="绑定指标"
                      hint="METRIC"
                      value={selected.metric ?? 'cpu.load'}
                      options={METRIC_DEFS.map((d) => ({ value: d.key, label: `${d.short} · ${d.label.zh}` }))}
                      onChange={(v) => updateSelected((s) => { applySource(s, METRIC_SOURCES.find((x) => x.metric === v) ?? METRIC_SOURCES[0]); })}
                    />
                  ) : selected.sourceType === 'bucket' ? (
                    <SelectField
                      label="绑定事件桶"
                      hint="BUCKET"
                      value={selected.bucket ?? 'notification'}
                      options={BUCKET_DEFS.filter((b) => b.key !== 'reserve').map((b) => ({ value: b.key, label: `${b.code} · ${b.label.zh}` }))}
                      onChange={(v) => updateSelected((s) => {
                        const src = BUCKET_SOURCES.find((x) => x.bucket === v);
                        if (src) {
                          const kw = s.keywords;
                          applySource(s, src);
                          s.keywords = kw;
                        }
                      })}
                    />
                  ) : selected.sourceType === 'process' ? (
                    <TextField
                      label="进程名"
                      hint="PROCESS NAME"
                      mono
                      value={selected.processName ?? ''}
                      placeholder="例如 Code.exe"
                      onChange={(v) => updateSelected((s) => {
                        const prev = s.processName ?? '';
                        s.processName = v;
                        if (!s.label || s.label === prev || s.label === prev.replace(/\.exe$/i, '')) s.label = v.replace(/\.exe$/i, '') || 'PROC';
                      })}
                    />
                  ) : selected.sourceType === 'core' ? (
                    <SelectField
                      label="逻辑核心"
                      hint="LOGICAL CPU · 1–64"
                      value={String(selected.coreIndex ?? 1)}
                      options={CORE_SOURCES.map((c) => ({ value: String(c.coreIndex), label: c.label }))}
                      onChange={(v) => {
                        const src = CORE_SOURCES.find((x) => x.coreIndex === Number(v));
                        if (src) updateSelected((s) => applySource(s, src));
                      }}
                    />
                  ) : (
                    <SelectField
                      label="CPU 排名"
                      hint="TOP PROCESS · 1–40"
                      value={String(selected.processRank ?? 1)}
                      options={RANK_SOURCES.map((r) => ({ value: String(r.processRank), label: r.label }))}
                      onChange={(v) => {
                        const src = RANK_SOURCES.find((x) => x.processRank === Number(v));
                        if (src) updateSelected((s) => applySource(s, src));
                      }}
                    />
                  )}
                  <SelectField
                    label="分组"
                    hint="GROUP"
                    value={selected.group}
                    options={groupOptions.map((g) => ({ value: g, label: g.toUpperCase() }))}
                    onChange={(v) => updateSelected((s) => { s.group = v; })}
                  />
                </div>
                {selectedSourceRepeats > 1 ? (
                  <div class="slot-topnote">
                    <span class="is-hidden-note">此槽位读取的信号源与另外 {selectedSourceRepeats - 1} 个槽位相同；建议改用其它核心或进程排名以保证 64 路互不重复。</span>
                  </div>
                ) : null}
                {selected.sourceType === 'bucket' ? (
                  <div class="form-grid cols-2 top-gap">
                    <ChipInput
                      label="归类关键词 / 应用名"
                      hint="ANY-OF MATCH · 留空匹配整个桶"
                      values={selected.keywords}
                      onChange={(vals) => updateSelected((s) => { s.keywords = vals.slice(0, 24); })}
                      placeholder="输入应用名或关键词后回车…"
                    />
                    <TextField
                      label="归类正则"
                      hint="REGEX · 与关键词同时生效"
                      mono
                      value={selected.regex}
                      placeholder="例如 ^(微信|WeChat) · .*?"
                      maxLength={256}
                      onChange={(v) => updateSelected((s) => { s.regex = v; })}
                    />
                    {regexError ? <div class="inline-error">{regexError}</div> : null}
                  </div>
                ) : null}
                <div class="form-grid cols-3 top-gap">
                  <SelectField
                    label="光丝流向"
                    hint="FILAMENT ROUTE"
                    value={selected.flowTarget}
                    options={flowOptions}
                    onChange={(v) => updateSelected((s) => { s.flowTarget = v; })}
                  />
                  <SelectField
                    label="颜色角色"
                    hint="COLOR OVERRIDE"
                    value={selected.colorOverride}
                    options={[
                      { value: 'auto', label: '自动 · 银白 / 高负载转为强调色' },
                      { value: 'primary', label: '主色 · 银白' },
                      { value: 'accent', label: '强调色 · 辉光' },
                      { value: 'alert', label: '告警色 · 余烬红橙' },
                    ]}
                    onChange={(v) => updateSelected((s) => { s.colorOverride = v as SlotBinding['colorOverride']; })}
                  />
                  <div class="insp-note">
                    <span>保存方式</span>
                    <p>更改会立即同步到右侧预览。导出为 JSON 后，把 <code>slots</code> 数组粘贴到 WE 侧栏的 <b>自定义槽位 JSON</b> 属性即可生效。</p>
                  </div>
                </div>
              </div>
            ) : (
              <div class="empty-note">暂无可编辑槽位</div>
            )}
          </div>
        </div>
      </Section>
    </div>
  );
}

export { Section };
