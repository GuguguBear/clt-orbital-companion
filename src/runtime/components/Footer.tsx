import type { TFunc } from '../../shared/i18n';
import type { UiState } from '../uiState';
import { countdownText, resolveEventView } from '../uiFormat';
import { APP_VERSION } from '../../shared/version';

export function Footer({ ui, t }: { ui: UiState; t: TFunc }) {
  const agenda = ui.nextAgenda;
  const view = agenda ? resolveEventView(ui, agenda) : null;
  return (
    <footer class="clt-footer">
      <div class="ft-left">
        <span class="ft-pip" />
        <span>{t('footer_local')}</span>
      </div>
      <div class="ft-center">
        <span class="ft-kicker">{t('footer_next')}</span>
        {agenda && view ? (
          <>
            <span class="ft-count">{countdownText(ui.now, agenda.dueAt ?? ui.now)}</span>
          <span class="ft-next-title">{view.hidden ? t('footer_hidden_by_privacy') : view.title}</span>
          </>
        ) : (
          <span class="ft-next-title is-dim">{t('footer_no_next')}</span>
        )}
      </div>
      <div class="ft-right">
        <span class={ui.audioActive ? 'ft-audio is-on' : 'ft-audio'}>{ui.audioActive ? t('footer_audio') : t('footer_audio_off')}</span>
        <i />
        <span>{t('fps_cap')} {String(ui.effectiveFps).padStart(2, '0')}</span>
        <i />
        <span class="ft-version">LOCAL // v{APP_VERSION}</span>
      </div>
    </footer>
  );
}
