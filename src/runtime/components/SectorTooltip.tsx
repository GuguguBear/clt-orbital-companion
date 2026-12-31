import type { TFunc } from '../../shared/i18n';
import type { HudEngine } from '../HudEngine';
import { useSmoothText } from '../liveBindings';
import type { UiState } from '../uiState';
import { Icon } from '../../ui/Icon';

/** Cursor-following tooltip positioned purely via CSS variables (no render per mouse move). */
export function SectorTooltip({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const hover = ui.hover;
  if (!hover) return null;
  if (hover.kind === 'core') {
    return (
      <div class="sector-tip is-core" role="tooltip">
        <div class="tip-top">
          <span class="tip-code">CORE // 00</span>
          <span class="tip-state">{t('core_local_time')}</span>
        </div>
        <div class="tip-title">CLT // ORBITAL</div>
        <div class="tip-meta">{t('core_hint')}</div>
        <div class="tip-hint"><span>{t('stealth')} // {ui.stealth ? 'SHOW' : 'HIDE'}</span><Icon name="eyeOff" size={12} /></div>
      </div>
    );
  }
  const slot = ui.slots.find((s) => s.id === hover.slotId);
  if (!slot) return null;
  const status = slot.muted
    ? t('drawer_muted_note')
    : slot.alert
      ? t('severity_critical')
      : slot.activity > 0.56
        ? t('severity_warning')
        : t('core_nominal');
  return (
    <div class={`sector-tip ${slot.alert ? 'is-alert' : ''} ${slot.muted ? 'is-muted' : ''}`} role="tooltip">
      <div class="tip-top">
        <span class="tip-code">{t('sector')} {slot.code}</span>
        <span class="tip-state"><i />{status}</span>
      </div>
      <div class="tip-title">{slot.label}</div>
      <div class="tip-reading">
        <LiveReading engine={engine} slotId={slot.id} initial={slot.value} />
        <span>{slot.sourceLabel}</span>
      </div>
      <div class="tip-grid">
        <span>{t('drawer_group')}</span><b>{slot.group.toUpperCase()}</b>
        <span>{t('drawer_flow')}</span><b>→ {slot.flowLabel}</b>
        <span>{t('event_unread')}</span><b>{String(slot.unread).padStart(2, '0')}</b>
      </div>
      <div class="tip-hint">
        <span>{t('click_inspect')}</span>
        <Icon name="arrowRight" size={12} />
      </div>
    </div>
  );
}

function LiveReading({ engine, slotId, initial }: { engine: HudEngine; slotId: string; initial: string }) {
  const ref = useSmoothText<HTMLElement>(engine, () => engine.getLiveSlotValue(slotId));
  return <b ref={ref}>{initial}</b>;
}
