import type { ComponentChildren } from 'preact';

export function Panel({
  code,
  title,
  badge,
  tone = 'neutral',
  class: cls,
  children,
}: {
  code: string;
  title: string;
  badge?: string;
  tone?: 'live' | 'sim' | 'mixed' | 'offline' | 'neutral' | 'alert' | 'accent';
  class?: string;
  children: ComponentChildren;
}) {
  return (
    <section class={`clt-panel ${cls ?? ''}`}>
      <span class="panel-corner pc-tl" aria-hidden="true" />
      <span class="panel-corner pc-br" aria-hidden="true" />
      <header class="panel-head">
        <div class="panel-head-left">
          <span class="panel-code">{code}</span>
          <span class="panel-slash">//</span>
          <h2 class="panel-title">{title}</h2>
        </div>
        {badge ? <span class={`panel-badge tone-${tone}`}><i />{badge}</span> : null}
      </header>
      <div class="panel-body">{children}</div>
    </section>
  );
}
