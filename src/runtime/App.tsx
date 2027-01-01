import { useEffect, useMemo, useState } from 'preact/hooks';
import { createT } from '../shared/i18n';
import { hexToRgb } from '../shared/color';
import { hudDisplayFontStack, hudMonoFontStack } from '../shared/fonts';
import { languageToBcp47 } from '../shared/locales';
import { shipboardCssVars } from '../shared/shipboard';
import type { HudEngine } from './HudEngine';
import type { UiState } from './uiState';
import { TopBar } from './components/TopBar';
import { HudStage } from './components/HudStage';
import { LeftRail } from './components/LeftRail';
import { RightRail } from './components/RightRail';
import { Footer } from './components/Footer';
import { SectorDrawer } from './components/SectorDrawer';
import { ProcessInspector } from './components/ProcessInspector';
import { NetworkInspector } from './components/NetworkInspector';
import { SectorTooltip } from './components/SectorTooltip';
import { Toast } from './components/Toast';

function rgbVar(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  return `${r},${g},${b}`;
}

function useUi(engine: HudEngine): UiState {
  const [ui, setUi] = useState<UiState>(() => engine.getUi());
  useEffect(() => engine.subscribe(setUi), [engine]);
  return ui;
}

export function App({ engine }: { engine: HudEngine }) {
  const ui = useUi(engine);
  const t = useMemo(() => createT(ui.lang), [ui.lang]);
  const ap = ui.config.appearance;
  const m = ap.modules;

  /* Wallpaper-sized rem base: keeps typography proportional to viewport height,
     then applies the user's font/interface scale on top. */
  useEffect(() => {
    const apply = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const compact = vw < 1120 || vw / Math.max(1, vh) < 1.25;
      const natural = compact
        ? Math.min(19, vw / 70, vh / 120)
        : Math.min(19, vw / 138, vh / 76);
      const base = Math.max(10.5, natural) * ap.fonts.scale;
      document.documentElement.style.fontSize = `${base.toFixed(2)}px`;
    };
    apply();
    window.addEventListener('resize', apply);
    return () => window.removeEventListener('resize', apply);
  }, [ap.fonts.scale]);

  const leftShown = m.leftRail;
  const rightShown = m.rightRail && (m.network || m.events || m.media);
  const rails = leftShown && rightShown ? 'both' : leftShown ? 'left' : rightShown ? 'right' : 'none';
  /* Larger interface scales need fewer secondary panels to keep every label
     visible inside the fixed wallpaper viewport (no scroll wheel in WE). */
  const fontTier = ap.fonts.scale >= 1.19 ? 'xl' : ap.fonts.scale > 1.0 ? 'raised' : 'standard';

  const paletteVars: Record<string, string> = ap.skin === 'shipboard'
    ? shipboardCssVars(ap.theme, ap.colors)
    : {
        '--clt-primary': ap.colors.primary,
        '--clt-primary-rgb': rgbVar(ap.colors.primary),
        '--clt-accent': ap.colors.accent,
        '--clt-accent-rgb': rgbVar(ap.colors.accent),
        '--clt-alert': ap.colors.alert,
        '--clt-alert-rgb': rgbVar(ap.colors.alert),
      };
  const rootStyle = {
    ...paletteVars,
    '--clt-font-display': hudDisplayFontStack(ui.lang, ap.fonts.display),
    '--clt-font-mono': hudMonoFontStack(ui.lang, ap.fonts.mono),
    '--clt-scanlines': String(ap.material.scanlines),
    '--clt-grain': String(ap.material.grain),
    '--clt-vignette': String(ap.material.vignette),
    '--clt-frost': String(ap.material.frost),
    '--clt-panel-a': (0.44 + ap.material.frost * 0.42).toFixed(3),
    '--clt-panel-a2': (0.3 + ap.material.frost * 0.4).toFixed(3),
  } as Record<string, string>;

  return (
    <div
      class={`clt-root ${ui.dndActive ? 'is-dnd' : ''} ${ui.stealth ? 'is-stealth' : ''} ${ui.badge === 'offline' ? 'is-offline' : ''}`}
      style={rootStyle}
      data-badge={ui.badge}
      data-lang={ui.lang}
      lang={languageToBcp47(ui.lang)}
      data-font-tier={fontTier}
      data-arch={ap.architecture}
      data-skin={ap.skin}
      data-variant={ap.theme}
    >
      <div class="clt-bg" aria-hidden="true">
        <div class="clt-bg-glow" />
        <div class="clt-bg-grid" />
        <div class="clt-bg-horizon" />
      </div>
      <div class="clt-vignette" aria-hidden="true" />

      <div class="clt-frame" aria-hidden="true">
        <span class="frm-corner frm-tl" />
        <span class="frm-corner frm-tr" />
        <span class="frm-corner frm-bl" />
        <span class="frm-corner frm-br" />
        <span class="frm-ruler frm-ruler-left" />
        <span class="frm-ruler frm-ruler-right" />
        <span class="frm-note frm-note-left">CLT-SYS // ORBITAL LIVE HUD</span>
        <span class="frm-note frm-note-right">LOCAL ONLY // ZERO UPLOAD</span>
      </div>

      <div class="clt-shell">
        <TopBar ui={ui} t={t} engine={engine} />
        <main class="clt-main" data-rails={rails}>
          {leftShown ? <LeftRail ui={ui} t={t} engine={engine} /> : null}
          <HudStage ui={ui} t={t} engine={engine} />
          {rightShown ? <RightRail ui={ui} t={t} engine={engine} /> : null}
        </main>
        {m.footer ? <Footer ui={ui} t={t} /> : null}
      </div>

      <div class="clt-scanlines" aria-hidden="true" />
      <div class="clt-grain" aria-hidden="true" />

      <SectorDrawer ui={ui} t={t} engine={engine} />
      <ProcessInspector ui={ui} t={t} engine={engine} />
      <NetworkInspector ui={ui} t={t} engine={engine} />
      <SectorTooltip ui={ui} t={t} engine={engine} />
      <Toast ui={ui} />
    </div>
  );
}
