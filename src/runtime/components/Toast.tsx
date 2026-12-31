import type { UiState } from '../uiState';

export function Toast({ ui }: { ui: UiState }) {
  if (!ui.toast) return null;
  return (
    <div class="clt-toast" role="status" aria-live="polite" key={ui.toast.id}>
      <span class="toast-notch" aria-hidden="true" />
      <span class="toast-msg">{ui.toast.text}</span>
      <span class="toast-code" aria-hidden="true">ACK</span>
    </div>
  );
}
