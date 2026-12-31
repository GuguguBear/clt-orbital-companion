import type { TFunc } from '../../shared/i18n';
import type { LinkStatus } from '../../shared/types';
import type { HudEngine } from '../HudEngine';
import type { UiState } from '../uiState';
import { Icon, Logo } from '../../ui/Icon';
import { APP_VERSION } from '../../shared/version';

const LINK_KEYS: Record<LinkStatus, string> = {
  off: 'link_off',
  connecting: 'link_connecting',
  linked: 'link_linked',
  retrying: 'link_retrying',
};

const BADGE_KEYS: Record<UiState['badge'], string> = {
  live: 'badge_live',
  mixed: 'badge_mixed',
  sim: 'badge_sim',
  offline: 'badge_offline',
};

export function TopBar({ ui, t, engine }: { ui: UiState; t: TFunc; engine: HudEngine }) {
  const link = ui.linkStatus;
  const linkTitle = link === 'linked' ? t('link_detail_linked') : link === 'retrying' || link === 'connecting' ? t('link_detail_retrying') : t('link_detail_off');
  const linkExtra = link === 'linked'
    ? (ui.companionServer || 'LOOPBACK WS')
    : link === 'retrying' || link === 'connecting'
      ? `127.0.0.1:${ui.config.companion.port}`
      : ui.companionBuckets.length
        ? `${ui.companionBuckets.length} EVENT CH`
        : 'LOCAL WS';
  const dndTitle = ui.dndSchedule ? t('topbar_dnd_schedule_title') : t('topbar_dnd_toggle_title');
  const stealthTitle = t('topbar_stealth_title');
  const aiActive = ui.ai.connected && ui.ai.assistantActive;
  const aiBusyElsewhere = ui.ai.connected && !ui.ai.assistantActive
    && (ui.ai.phase === 'thinking' || ui.ai.phase === 'answering');
  return (
    <header class="clt-topbar">
      <div class="tb-left">
        <Logo size={30} class="tb-logo" />
        <div class="tb-brand">
          <div class="tb-brand-name">{t('brand')}</div>
          <div class="tb-brand-sub">
            <span>{t('brand_sub')}</span>
            <i />
            <span class="tb-version">v{APP_VERSION}</span>
          </div>
        </div>
      </div>

      <div class="tb-center" role="group" aria-label="HUD controls">
        <div class={`tb-link tb-link-${link}`} title={linkTitle}>
          <span class="tb-dot" />
          <span class="tb-link-label">{t(LINK_KEYS[link])}</span>
          <span class="tb-link-extra">{linkExtra}</span>
        </div>
        <button
          type="button"
          class={`tb-btn ${ui.dndActive ? 'is-on' : ''}`}
          aria-pressed={ui.dndActive}
          title={dndTitle}
          onClick={() => engine.toggleDnd()}
        >
          <Icon name={ui.dndActive ? 'bell' : 'bell'} size={13} />
          <span>{t('dnd')}</span>
          <b>{ui.dndActive ? 'ON' : 'OFF'}</b>
        </button>
        <button
          type="button"
          class={`tb-btn ${ui.stealth ? 'is-on is-alert' : ''}`}
          aria-pressed={ui.stealth}
          title={stealthTitle}
          onClick={() => engine.toggleStealth()}
        >
          <Icon name={ui.stealth ? 'eyeOff' : 'eye'} size={13} />
          <span>{t('stealth')}</span>
          <b>{ui.stealth ? 'ON' : 'OFF'}</b>
        </button>
        {ui.ai.connected && ui.ai.assistantAvailable ? (
          <button
            type="button"
            class={`tb-btn tb-ai-btn ${aiActive ? 'is-on' : ''}`}
            data-ai-assistant
            aria-pressed={aiActive}
            aria-label={t('ai_assistant')}
            title={`${t('ai_assistant')} // Ctrl+Alt+Space`}
            disabled={aiBusyElsewhere}
            onClick={() => engine.toggleAssistantVoice()}
          >
            <Icon name="antenna" size={13} />
            <span>AI</span>
            <b>{aiActive ? 'ON' : 'OFF'}</b>
          </button>
        ) : null}
      </div>

      <div class="tb-right">
        <div class={`tb-badge tb-badge-${ui.badge}`} title={linkTitle}>
          <span class="tb-badge-dot" />
          <span class="tb-badge-text">{t(BADGE_KEYS[ui.badge])}</span>
          <span class="tb-badge-arrow">//</span>
          <span class="tb-badge-fps">{String(ui.effectiveFps).padStart(2, '0')} FPS</span>
        </div>
      </div>
    </header>
  );
}
