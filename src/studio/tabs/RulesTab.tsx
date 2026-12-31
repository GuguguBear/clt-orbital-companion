import { useState } from 'preact/hooks';
import { validateTriggers } from '../../shared/config';
import { BUCKET_BY_KEY, METRIC_BY_KEY, METRIC_KEYS } from '../../shared/metrics';
import type { EventCondition, HudConfig, MetricCondition, MetricKey, Trigger } from '../../shared/types';
import { Icon } from '../../ui/Icon';
import { ActionButton, Section, Segmented, SelectField, SliderField, TextField, ToggleField } from '../controls';

const OP_SYMBOL: Record<string, string> = { gt: '>', gte: '≥', lt: '<', lte: '≤' };
const EVENT_FIELD_LABEL: Record<string, string> = { text: '全文', app: '应用', title: '标题', body: '正文', bucket: '事件桶' };
const EVENT_OP_LABEL: Record<string, string> = { contains: '包含任一关键词', equals: '等于', regex: '匹配正则' };

function newTrigger(): Trigger {
  return {
    id: `rule-${Date.now().toString(36)}-${Math.floor(Math.random() * 1296).toString(36)}`,
    name: '新规则',
    enabled: true,
    when: { type: 'event', field: 'text', op: 'contains', value: '成功, 完成' },
    target: 'auto',
    then: { pulse: 0.8, elevate: 0.5, holdMs: 5000, pinMs: 5000, alert: 'notice' },
    cooldownMs: 5000,
  };
}

function NumberField({ label, hint, value, min, max, step = 1, unit, onChange }: {
  label: string; hint?: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void;
}) {
  return (
    <label class="ctl ctl-text is-mono">
      <span class="ctl-label">{label}{hint ? <em>{hint}</em> : null}</span>
      <span class="num-wrap">
        <input
          type="number"
          value={value}
          min={min}
          max={max}
          step={step}
          onInput={(e) => {
            const n = Number((e.currentTarget as HTMLInputElement).value);
            if (Number.isFinite(n)) onChange(Math.max(min, Math.min(max, n)));
          }}
        />
        {unit ? <i>{unit}</i> : null}
      </span>
    </label>
  );
}

function describeWhen(when: Trigger['when']): string {
  if (when.type === 'metric') {
    const def = METRIC_BY_KEY[when.metric];
    return `${def?.label.zh ?? when.metric} ${OP_SYMBOL[when.op]} ${when.value}${def?.unit === '%' ? '%' : def?.unit === 'ms' ? ' ms' : ''}，持续 ${(when.forMs / 1000).toFixed(1)} 秒`;
  }
  const bucket = when.bucket ? ` · 仅 ${BUCKET_BY_KEY[when.bucket as keyof typeof BUCKET_BY_KEY]?.code ?? when.bucket}` : '';
  return `事件${EVENT_FIELD_LABEL[when.field]} ${EVENT_OP_LABEL[when.op]} “${when.value}”${bucket}`;
}

function describeThen(trigger: Trigger, config: HudConfig): string {
  const t = trigger.then;
  const parts: string[] = [];
  if (t.pulse > 0) parts.push(`脉冲 ${Math.round(t.pulse * 100)}%`);
  if (t.elevate > 0) parts.push(`加权 ${Math.round(t.elevate * 100)}%`);
  if (t.holdMs > 0) parts.push(`保持 ${(t.holdMs / 1000).toFixed(1)}s`);
  if (t.pinMs > 0) parts.push(`置顶 ${(t.pinMs / 1000).toFixed(1)}s`);
  if (t.alert !== 'none') parts.push(`告警 ${t.alert.toUpperCase()}`);
  const target = trigger.target === 'auto'
    ? '自动匹配槽位'
    : config.slots.find((s) => s.id === trigger.target)?.label ?? trigger.target;
  return `${parts.join(' · ') || '仅计数'} → ${target} · 冷却 ${(trigger.cooldownMs / 1000).toFixed(1)}s`;
}

export function RulesTab({ config, update }: { config: HudConfig; update: (fn: (draft: HudConfig) => void) => void }) {
  const [draft, setDraft] = useState<Trigger | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const patchDraft = (fn: (d: Trigger) => void) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const copy = JSON.parse(JSON.stringify(prev)) as Trigger;
      fn(copy);
      return copy;
    });
    setErrors([]);
  };

  const startEdit = (rule: Trigger) => {
    setDraft(JSON.parse(JSON.stringify(rule)) as Trigger);
    setIsNew(false);
    setErrors([]);
  };
  const startNew = () => {
    setDraft(newTrigger());
    setIsNew(true);
    setErrors([]);
  };

  const saveDraft = () => {
    if (!draft) return;
    if (!draft.name.trim()) {
      setErrors(['触发器名称不能为空']);
      return;
    }
    const next = isNew ? [...config.triggers, draft] : config.triggers.map((t) => (t.id === draft.id ? draft : t));
    const check = validateTriggers(next);
    if (!check.ok) {
      setErrors(check.errors);
      return;
    }
    update((d) => { d.triggers = check.value; });
    setDraft(null);
    setErrors([]);
  };

  const toggleRule = (id: string) => update((d) => {
    const rule = d.triggers.find((t) => t.id === id);
    if (rule) rule.enabled = !rule.enabled;
  });
  const deleteRule = (id: string) => {
    if (deletingId !== id) {
      setDeletingId(id);
      return;
    }
    update((d) => { d.triggers = d.triggers.filter((t) => t.id !== id); });
    setDeletingId(null);
    if (draft?.id === id) setDraft(null);
  };

  const slotOptions = [
    { value: 'auto', label: '自动 · 按条件匹配槽位 / 扇区' },
    ...config.slots.slice(0, config.appearance.ring.slotCount).map((s, i) => ({
      value: s.id,
      label: `${String(i + 1).padStart(2, '0')} · ${s.label}`,
    })),
  ];

  return (
    <div class="tab-stack">
      <Section
        title="触发器规则"
        kicker="TRIGGERS · PULSE / ELEVATE / PIN"
        right={<ActionButton tone="accent" icon="plus" onClick={startNew}>新增规则</ActionButton>}
      >
        <div class="rule-list">
          {config.triggers.map((rule) => (
            <article class={`rule-card ${rule.enabled ? '' : 'is-off'} ${draft?.id === rule.id ? 'is-editing' : ''}`} key={rule.id}>
              <div class="rule-head">
                <button
                  type="button"
                  role="switch"
                  aria-checked={rule.enabled}
                  class={`switch switch-sm ${rule.enabled ? 'is-on' : ''}`}
                  aria-label={`启用 ${rule.name}`}
                  onClick={() => toggleRule(rule.id)}
                >
                  <span class="switch-knob" />
                </button>
                <div class="rule-title-wrap">
                  <b>{rule.name}</b>
                  <em>{rule.id}</em>
                </div>
                <span class={`rule-alert sev-${rule.then.alert}`}>{rule.when.type === 'metric' ? 'METRIC' : 'EVENT'} · {rule.then.alert === 'none' ? 'COUNT' : rule.then.alert.toUpperCase()}</span>
              </div>
              <div class="rule-body">
                <p><span class="rule-k">WHEN</span>{describeWhen(rule.when)}</p>
                <p><span class="rule-k">THEN</span>{describeThen(rule, config)}</p>
              </div>
              <div class="rule-actions">
                <button type="button" class="mini-btn" onClick={() => startEdit(rule)}><Icon name="sliders" size={12} /> 编辑</button>
                <button type="button" class={`mini-btn ${deletingId === rule.id ? 'is-danger' : ''}`} onClick={() => deleteRule(rule.id)}>
                  <Icon name="trash" size={12} /> {deletingId === rule.id ? '再次点击确认删除' : '删除'}
                </button>
              </div>
            </article>
          ))}
          {!config.triggers.length ? <div class="empty-note">当前没有触发器，点击右上角“新增规则”创建第一条。</div> : null}
        </div>

        {draft ? (
          <div class="rule-builder">
            <div class="builder-head">
              <div>
                <span class="builder-kicker">{isNew ? 'NEW TRIGGER' : 'EDIT TRIGGER'} // 触发器构建器</span>
                <h4>{draft.name || '未命名规则'}</h4>
              </div>
              <div class="builder-head-actions">
                <ActionButton tone="ghost" onClick={() => { setDraft(null); setErrors([]); }}>取消</ActionButton>
                <ActionButton tone="accent" icon="save" onClick={saveDraft}>保存规则</ActionButton>
              </div>
            </div>
            {errors.length ? (
              <div class="inline-error"><b>无法保存：</b>{errors.join('；')}</div>
            ) : null}
            <div class="form-grid cols-2 top-gap">
              <TextField label="规则名称" hint="NAME" value={draft.name} maxLength={48} onChange={(v) => patchDraft((d) => { d.name = v; })} />
              <SelectField label="动作目标" hint="TARGET" value={draft.target} options={slotOptions} onChange={(v) => patchDraft((d) => { d.target = v; })} />
            </div>
            <div class="builder-block">
              <div class="builder-block-head"><span>WHEN // 条件</span>
                <Segmented
                  value={draft.when.type}
                  options={[{ value: 'metric', label: '指标阈值' }, { value: 'event', label: '事件条件' }]}
                  onChange={(v) => patchDraft((d) => {
                    d.when = v === 'metric'
                      ? { type: 'metric', metric: 'cpu.load', op: 'gt', value: 85, forMs: 1500 }
                      : { type: 'event', field: 'text', op: 'contains', value: '' };
                  })}
                />
              </div>
              {draft.when.type === 'metric' ? (
                <div class="form-grid cols-4 top-gap">
                  <SelectField
                    label="指标"
                    value={draft.when.metric}
                    options={METRIC_KEYS.map((k) => ({ value: k, label: `${METRIC_BY_KEY[k].short} · ${METRIC_BY_KEY[k].label.zh}` }))}
                    onChange={(v) => patchDraft((d) => { if (d.when.type === 'metric') d.when.metric = v as MetricKey; })}
                  />
                  <SelectField
                    label="比较"
                    value={draft.when.op}
                    options={[{ value: 'gt', label: '> 大于' }, { value: 'gte', label: '≥ 大于等于' }, { value: 'lt', label: '< 小于' }, { value: 'lte', label: '≤ 小于等于' }]}
                    onChange={(v) => patchDraft((d) => { if (d.when.type === 'metric') d.when.op = v as MetricCondition['op']; })}
                  />
                  <NumberField
                    label="阈值" hint="VALUE" value={draft.when.value} min={-1000} max={1000000} step={1}
                    onChange={(v) => patchDraft((d) => { if (d.when.type === 'metric') d.when.value = v; })}
                  />
                  <NumberField
                    label="持续时间" hint="FOR MS" value={draft.when.forMs} min={0} max={600000} step={100} unit="ms"
                    onChange={(v) => patchDraft((d) => { if (d.when.type === 'metric') d.when.forMs = Math.round(v); })}
                  />
                </div>
              ) : (
                <div class="form-grid cols-4 top-gap">
                  <SelectField
                    label="字段"
                    value={draft.when.field}
                    options={Object.entries(EVENT_FIELD_LABEL).map(([value, label]) => ({ value, label }))}
                    onChange={(v) => patchDraft((d) => { if (d.when.type === 'event') d.when.field = v as EventCondition['field']; })}
                  />
                  <SelectField
                    label="运算"
                    value={draft.when.op}
                    options={Object.entries(EVENT_OP_LABEL).map(([value, label]) => ({ value, label }))}
                    onChange={(v) => patchDraft((d) => { if (d.when.type === 'event') d.when.op = v as EventCondition['op']; })}
                  />
                  <div class="span-2">
                    <TextField
                      label="值（contains 模式用逗号分隔多个关键词，任一命中）"
                      hint="VALUE"
                      value={draft.when.value}
                      maxLength={500}
                      onChange={(v) => patchDraft((d) => { if (d.when.type === 'event') d.when.value = v; })}
                    />
                  </div>
                  <SelectField
                    label="事件桶过滤（可选）"
                    value={draft.when.bucket ?? ''}
                    options={[{ value: '', label: '任意事件桶' }, ...Object.values(BUCKET_BY_KEY).filter((b) => b.key !== 'reserve').map((b) => ({ value: b.key, label: `${b.code} · ${b.label.zh}` }))]}
                    onChange={(v) => patchDraft((d) => {
                      if (d.when.type !== 'event') return;
                      if (v) d.when.bucket = v as EventCondition['bucket'];
                      else delete d.when.bucket;
                    })}
                  />
                </div>
              )}
            </div>
            <div class="builder-block">
              <div class="builder-block-head"><span>THEN // 动作</span></div>
              <div class="form-grid cols-3 top-gap">
                <SliderField label="光丝 / 扇区脉冲" hint="PULSE" value={draft.then.pulse} min={0} max={1} step={0.05} unit="×" onChange={(v) => patchDraft((d) => { d.then.pulse = v; })} />
                <SliderField label="扇区加权" hint="ELEVATE" value={draft.then.elevate} min={0} max={1} step={0.05} unit="×" onChange={(v) => patchDraft((d) => { d.then.elevate = v; })} />
                <SelectField
                  label="告警级别"
                  hint="ALERT"
                  value={draft.then.alert}
                  options={[
                    { value: 'none', label: 'none · 仅视觉脉冲' },
                    { value: 'info', label: 'info · 信息' },
                    { value: 'notice', label: 'notice · 提示' },
                    { value: 'warning', label: 'warning · 警告' },
                    { value: 'critical', label: 'critical · 严重（穿透免打扰 / 静音）' },
                  ]}
                  onChange={(v) => patchDraft((d) => { d.then.alert = v as Trigger['then']['alert']; })}
                />
                <NumberField label="保持时长" hint="HOLD MS" value={draft.then.holdMs} min={0} max={600000} step={500} unit="ms" onChange={(v) => patchDraft((d) => { d.then.holdMs = Math.round(v); })} />
                <NumberField label="置顶时长" hint="PIN MS" value={draft.then.pinMs} min={0} max={600000} step={500} unit="ms" onChange={(v) => patchDraft((d) => { d.then.pinMs = Math.round(v); })} />
                <NumberField label="冷却时间" hint="COOLDOWN MS" value={draft.cooldownMs} min={0} max={3600000} step={500} unit="ms" onChange={(v) => patchDraft((d) => { d.cooldownMs = Math.round(v); })} />
              </div>
              <p class="sec-help">关键词 contains 匹配对应用名、标题与正文做不区分大小写的任一命中；critical 告警不会被免打扰或槽位静音压制。指标规则生成一条 <code>RULE</code> 系统事件并关联到目标槽位抽屉。</p>
            </div>
          </div>
        ) : null}
      </Section>

      <Section title="免打扰时段" kicker="QUIET HOURS / CRITICAL FLOOR">
        <div class="toggle-grid">
          <ToggleField label="启用免打扰时段" hint="SCHEDULE" checked={config.quietHours.enabled} onChange={(v) => update((d) => { d.quietHours.enabled = v; })} />
          <ToggleField label="关键告警保底（固定开启）" hint="CRITICAL FLOOR" checked disabled onChange={() => {}} />
        </div>
        <div class="form-grid cols-2 top-gap">
          <label class="ctl ctl-text">
            <span class="ctl-label">开始时间<em>START · HH:MM</em></span>
            <input type="time" value={config.quietHours.start} onInput={(e) => update((d) => { d.quietHours.start = (e.currentTarget as HTMLInputElement).value || '23:00'; })} />
          </label>
          <label class="ctl ctl-text">
            <span class="ctl-label">结束时间<em>END · HH:MM</em></span>
            <input type="time" value={config.quietHours.end} onInput={(e) => update((d) => { d.quietHours.end = (e.currentTarget as HTMLInputElement).value || '07:00'; })} />
          </label>
        </div>
        <p class="sec-help">支持跨午夜区间（如 23:00 → 07:00）。免打扰或手动 DND 期间，非关键事件的脉冲、置顶与指标规则告警被抑制；<b>critical 级别始终穿透</b>，遥测本身的阈值高亮也不受影响。顶栏 DND 用于临时切换，免打扰时段通过 WE 侧栏属性设置。</p>
      </Section>

      <Section title="滑动窗口与环形缓冲" kicker="AGGREGATION / ANTI-OVERLOAD">
        <div class="form-grid cols-3">
          <SliderField label="事件滑动窗口" hint="WINDOW" value={config.aggregator.windowSec} min={2} max={30} step={1} unit="秒" onChange={(v) => update((d) => { d.aggregator.windowSec = Math.round(v); })} />
          <SliderField label="界面刷新节流" hint="UI THROTTLE" value={config.aggregator.uiThrottleMs} min={100} max={1000} step={50} unit="ms" onChange={(v) => update((d) => { d.aggregator.uiThrottleMs = Math.round(v); })} />
          <SliderField label="每槽位环形缓冲" hint="RING BUFFER" value={config.aggregator.ringSizePerSlot} min={16} max={256} step={8} unit="条" onChange={(v) => update((d) => { d.aggregator.ringSizePerSlot = Math.round(v); })} />
        </div>
        <p class="sec-help">高频事件以扇形活动度与窗口事件率聚合进渲染层；结构/列表等 React UI 快照最多每 {config.aggregator.uiThrottleMs} ms 重绘一次。数值表盘、媒体进度与示波器曲线在同一 rAF 预算内逐帧平滑插值，不受该节流影响（静态动效档直接吸附）。环形缓冲溢出时丢弃最旧事件并计入统计。三个参数在 WE 侧栏中对应 <code>event_window</code>、<code>ui_throttle_ms</code> 与 <code>ring_buffer_size</code>。</p>
      </Section>
    </div>
  );
}
