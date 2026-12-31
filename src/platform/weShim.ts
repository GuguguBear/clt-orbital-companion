/**
 * Browser-only preview shim (never active inside Wallpaper Engine).
 * It mirrors the exact payload shapes of the real listeners, generates a
 * lightweight demo audio spectrum + media track, and exposes window.__CLT_WE__
 * so automated tests can emulate property/pause/FPS events.
 */

import type { HudConfig, MediaState } from '../shared/types';
import { getPropertyDefaults } from '../shared/weProperties';
import { createT } from '../shared/i18n';
import type { RawWeProperties } from './mapProperties';
import type { WallpaperHost } from './weHost';

declare global {
  interface Window {
    __CLT_WE__?: {
      host: WallpaperHost;
      shim: boolean;
      setProps(values: RawWeProperties): void;
      applyUserProperties(properties: Record<string, { value: unknown }>): void;
      applyGeneralProperties(properties: { fps?: number; language?: string }): void;
      setPaused(paused: boolean): void;
      setPreviewConfig(config: HudConfig | null): void;
      media: MediaState;
      frames: { audio: number };
    };
  }
}

function makeCoverDataUrl(): string {
  try {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d');
    if (!ctx) return '';
    const g = ctx.createLinearGradient(0, 0, 128, 128);
    g.addColorStop(0, '#15212a');
    g.addColorStop(0.5, '#0a0d12');
    g.addColorStop(1, '#2a3138');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    ctx.strokeStyle = 'rgba(220,235,245,0.9)';
    ctx.lineWidth = 2;
    for (let r = 18; r <= 48; r += 10) {
      ctx.beginPath();
      ctx.arc(64, 64, r, 0.2, Math.PI * 1.55);
      ctx.stroke();
    }
    ctx.fillStyle = '#edf1f5';
    ctx.font = '600 13px monospace';
    ctx.fillText('ORBITAL', 36, 68);
    ctx.fillStyle = 'rgba(155,207,235,0.85)';
    ctx.fillRect(44, 82, 40, 2);
    return c.toDataURL('image/png');
  } catch {
    return '';
  }
}

export function installBrowserShim(host: WallpaperHost): { destroy(): void } {
  let raf = 0;
  let lastAudioAt = 0;
  const audio = new Float32Array(128);
  const demoStart = performance.now();
  let paused = false;
  let destroyed = false;

  function syntheticAudio(nowMs: number): void {
    const t = (nowMs - demoStart) / 1000;
    // A shifting, music-like spectrum: bass pulse + mid motion + quiet highs.
    const bassPulse = 0.42 + 0.34 * Math.sin(t * Math.PI * 0.9) * Math.sin(t * 0.37 + 0.8);
    const section = 0.72 + 0.28 * Math.sin(t * 0.16 + 0.4);
    for (let i = 0; i < 64; i++) {
      const f = i / 63;
      const low = Math.exp(-f * 6.2) * (0.55 + 0.45 * Math.sin(t * 2.1 + i * 0.17));
      const mids = Math.exp(-Math.pow((f - 0.28) * 4.7, 2)) * (0.38 + 0.28 * Math.sin(t * 1.27 + i * 0.31));
      const highs = Math.exp(-Math.pow((f - 0.72) * 5.2, 2)) * (0.10 + 0.07 * Math.sin(t * 3.4 + i * 0.62));
      const hash = Math.abs(Math.sin(i * 12.9898 + Math.floor(t * 7) * 78.233)) * 0.1;
      const v = Math.max(0, (low * bassPulse + mids * section + highs + hash * f * 0.35) * 0.72);
      audio[i] = v * (0.92 + 0.08 * Math.sin(t * 5.1 + i * 0.4));
      audio[i + 64] = v * (0.88 + 0.12 * Math.sin(t * 4.7 + i * 0.33 + 1.2));
    }
    host.pushShimAudio(audio, nowMs);
  }

  function loop(now: number): void {
    if (destroyed || paused) return;
    raf = requestAnimationFrame(loop);
    if (now - lastAudioAt >= 33) {
      lastAudioAt = now;
      syntheticAudio(now);
      if (window.__CLT_WE__) window.__CLT_WE__.frames.audio += 1;
    }
  }

  /* --- initial properties/general (async, mirroring WE's post-load delivery) --- */
  queueMicrotask(() => {
    if (destroyed) return;
    host.applyUserProperties({ ...getPropertyDefaults() });
    // Keep the language detected from navigator.language; WE itself supplies
    // the real user language through applyGeneralProperties.
    host.applyGeneral({ fps: 60 });
  });

  /* --- demo media track (shortly after load) --- */
  const mediaTimer = window.setTimeout(() => {
    if (destroyed) return;
    host.pushShimMedia({
      enabled: true,
      available: true,
      title: 'Aurora Drift',
      artist: createT(host.language)('media_demo_artist'),
      album: 'ORBITAL SESSIONS // 01',
      contentType: 'music',
      cover: makeCoverDataUrl(),
      primaryColor: '#233642',
      secondaryColor: '#0c1116',
      tertiaryColor: '#9bcfeb',
      state: 1,
      position: 54,
      duration: 196,
    });
  }, 450);

  raf = requestAnimationFrame(loop);

  const api = {
    host,
    shim: true,
    frames: { audio: 0 },
    get media() {
      return host.media;
    },
    setProps(values: RawWeProperties) {
      host.applyUserProperties(values);
    },
    applyUserProperties(properties: Record<string, { value: unknown }>) {
      const values: RawWeProperties = {};
      for (const [k, entry] of Object.entries(properties)) {
        if (entry && typeof entry === 'object' && 'value' in entry) values[k] = entry.value;
      }
      host.applyUserProperties(values);
    },
    applyGeneralProperties(properties: { fps?: number; language?: string }) {
      host.applyGeneral(properties);
    },
    setPaused(pausedNext: boolean) {
      host.setPausedFromShim(pausedNext);
    },
    setPreviewConfig(config: HudConfig | null) {
      host.setPreviewConfig(config);
    },
  };
  window.__CLT_WE__ = api;

  host.on('pause', (isPaused) => {
    paused = isPaused;
    if (paused) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else if (!destroyed) {
      lastAudioAt = 0;
      raf = requestAnimationFrame(loop);
    }
  });

  // Studio → wallpaper preview channel (browser only; never registered in WE).
  if (window.parent !== window) {
    window.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const data = event.data as { type?: string; config?: HudConfig } | null;
      if (data && data.type === 'clt:studio-config' && data.config) {
        host.setPreviewConfig(data.config);
      }
    });
  }

  return {
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(mediaTimer);
    },
  };
}
