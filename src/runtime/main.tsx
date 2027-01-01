import { render } from 'preact';
import '../styles/fonts.css';
import '../styles/runtime.css';
import '../styles/shipboard.css';
import { host } from '../platform/weHost';
import { HudEngine } from './HudEngine';
import { App } from './App';

/*
 * CRITICAL WE ORDERING:
 * 1. Importing `weHost` already registered window.wallpaperPropertyListener,
 *    the audio listener and all media listeners synchronously at module top level.
 * 2. The engine is created before Preact mounts, so no first property event is missed.
 * 3. The first paint uses defaults identical to project.json; the first
 *    applyUserProperties call simply replaces the resolved config.
 */
const engine = new HudEngine(host);
const root = document.getElementById('app');
if (root) render(<App engine={engine} />, root);

/* Local fonts finish loading after the first frame on some machines; rebuild the
   offscreen caches once so degree markings and labels use the final glyph metrics. */
if (document.fonts && document.fonts.ready) {
  void document.fonts.ready.then(() => {
    engine.refreshFonts();
  });
}

if (!host.native) {
  // Browser preview / Playwright only. Inside Wallpaper Engine these globals do not exist.
  (window as unknown as { __CLT_HUD__?: HudEngine }).__CLT_HUD__ = engine;
  if (window.parent !== window) {
    try {
      window.parent.postMessage({ type: 'clt:runtime-ready' }, '*');
    } catch {
      /* cross-origin parent: ignore */
    }
  }
}

window.addEventListener('beforeunload', () => engine.dispose());
