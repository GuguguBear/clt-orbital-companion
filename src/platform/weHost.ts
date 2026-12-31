/**
 * Wallpaper Engine host bridge.
 *
 * IMPORTANT: this module registers window.wallpaperPropertyListener, the audio
 * listener and all media listeners synchronously at module top level, before
 * the Preact app mounts. In a normal browser a small development shim emulates
 * the same event contract so the runtime can be previewed and tested offline.
 */

import type { HudConfig, Language, MediaState } from '../shared/types';
import { languageFromWe } from '../shared/i18n';
import { weLocaleForLanguage } from '../shared/locales';
import { normalizeRawProperties, type RawWeProperties } from './mapProperties';
import { emptyRawProperties } from './mapProperties';
import { installBrowserShim } from './weShim';

export interface HostEvents {
  props: RawWeProperties;
  general: { fps: number; language: Language; languageCode: string };
  pause: boolean;
  media: MediaState;
  externalConfig: HudConfig;
  toast: string;
}

type Handler<T> = (value: T) => void;

export class WallpaperHost {
  readonly native: boolean;
  rawProps: RawWeProperties = emptyRawProperties();
  fps = 30;
  languageCode = 'zh-chs';
  language: Language = 'zh';
  paused = false;
  audio: Float32Array = new Float32Array(128);
  audioStamp = 0;
  audioSeq = 0;
  media: MediaState = {
    enabled: false,
    available: false,
    title: '',
    artist: '',
    album: '',
    contentType: '',
    cover: '',
    primaryColor: '#000000',
    secondaryColor: '#000000',
    tertiaryColor: '#000000',
    state: 0,
    position: 0,
    duration: 0,
    positionAt: 0,
  };
  externalConfig: HudConfig | null = null;
  private handlers = new Map<keyof HostEvents, Set<Handler<unknown>>>();
  private shim: { destroy(): void } | null = null;

  constructor() {
    const hasWeApi =
      typeof window.wallpaperPropertyListener !== 'undefined' ||
      typeof window.wallpaperRegisterAudioListener === 'function';
    this.native = hasWeApi;
    if (typeof navigator !== 'undefined' && navigator.language) {
      this.language = languageFromWe(navigator.language);
      this.languageCode = weLocaleForLanguage(this.language);
    }

    // Created once, at top level, while the page loads. Never replace this object later.
    window.wallpaperPropertyListener = {
      applyUserProperties: (properties) => this.handleUserProperties(properties),
      applyGeneralProperties: (properties) => this.handleGeneralProperties(properties),
      setPaused: (isPaused) => this.handleSetPaused(isPaused),
    };

    if (this.native) {
      window.wallpaperRegisterAudioListener!((audioArray) => this.handleAudio(audioArray));
      window.wallpaperRegisterMediaStatusListener!((event) => this.handleMediaStatus(event));
      window.wallpaperRegisterMediaPropertiesListener!((event) => this.handleMediaProperties(event as unknown as Record<string, string>));
      window.wallpaperRegisterMediaThumbnailListener!((event) => this.handleMediaThumbnail(event as unknown as Record<string, string>));
      window.wallpaperRegisterMediaPlaybackListener!((event) => this.handleMediaPlayback(event));
      window.wallpaperRegisterMediaTimelineListener!((event) => this.handleMediaTimeline(event));
    } else {
      this.shim = installBrowserShim(this);
    }
  }

  on<K extends keyof HostEvents>(event: K, handler: Handler<HostEvents[K]>): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(handler as Handler<unknown>);
    return () => set!.delete(handler as Handler<unknown>);
  }

  emit<K extends keyof HostEvents>(event: K, value: HostEvents[K]): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const handler of set) {
      try {
        (handler as Handler<HostEvents[K]>)(value);
      } catch (err) {
        console.error(`[CLT:HUD] host handler error (${event})`, err);
      }
    }
  }

  /** Real WE callback or shim entry point. */
  applyUserProperties(properties: RawWeProperties): void {
    this.rawProps = normalizeRawProperties(properties, this.rawProps);
    this.emit('props', this.rawProps);
  }

  applyGeneral(properties: { fps?: number; language?: string }): void {
    if (typeof properties.fps === 'number' && Number.isFinite(properties.fps) && properties.fps > 0) {
      // Wallpaper Engine FPS limits are whole numbers; clamp to a sane range.
      this.fps = Math.max(5, Math.min(240, Math.round(properties.fps)));
    }
    if (typeof properties.language === 'string' && properties.language) {
      this.languageCode = properties.language;
      this.language = languageFromWe(properties.language);
    }
    this.emit('general', { fps: this.fps, language: this.language, languageCode: this.languageCode });
  }

  setPausedFromShim(paused: boolean): void {
    this.handleSetPaused(paused);
  }

  setPreviewConfig(config: HudConfig | null): void {
    this.externalConfig = config;
    if (config) this.emit('externalConfig', config);
  }

  /** Preview shim only: inject a synthetic audio frame. */
  pushShimAudio(frame: Float32Array, nowMs: number): void {
    if (this.paused || this.native) return;
    this.audio.set(frame.subarray(0, 128));
    this.audioStamp = nowMs;
    this.audioSeq += 1;
  }

  /** Preview shim only: inject a synthetic media state as one merged event. */
  pushShimMedia(patch: Partial<MediaState>): void {
    if (this.native) return;
    this.media = { ...this.media, ...patch, positionAt: performance.now() };
    this.media.available = this.media.enabled && Boolean(this.media.title);
    if (!this.paused) this.emit('media', this.media);
  }

  notify(message: string): void {
    this.emit('toast', message);
  }

  /* ------------------------- WE callbacks ------------------------- */

  private handleUserProperties(properties: Record<string, { value?: unknown } | undefined>): void {
    const patch: RawWeProperties = {};
    for (const [key, entry] of Object.entries(properties ?? {})) {
      // Only properties declared in our project; WE-added keys (flip/color/etc.) are skipped.
      if (key === 'schemecolor' || key === 'audioprocessing') continue;
      if (entry && typeof entry === 'object' && 'value' in entry) patch[key] = entry.value;
    }
    this.rawProps = normalizeRawProperties(patch, this.rawProps);
    this.emit('props', this.rawProps);
  }

  private handleGeneralProperties(properties: { fps?: number; language?: string }): void {
    this.applyGeneral(properties ?? {});
  }

  private handleSetPaused(isPaused: boolean): void {
    const paused = isPaused === true;
    this.paused = paused;
    this.emit('pause', paused);
  }

  private handleAudio(audioArray: ArrayLike<number>): void {
    if (this.paused) return;
    const target = this.audio;
    for (let i = 0; i < 128; i++) {
      const v = Number(audioArray[i]);
      target[i] = Number.isFinite(v) && v > 0 ? v : 0;
    }
    this.audioStamp = performance.now();
    this.audioSeq += 1;
  }

  private mediaChanged(): void {
    this.media.positionAt = performance.now();
    if (!this.paused) this.emit('media', this.media);
  }

  private handleMediaStatus(event: { enabled?: boolean } | undefined): void {
    this.media.enabled = event?.enabled === true;
    this.media.available = this.media.enabled && Boolean(this.media.title);
    this.mediaChanged();
  }

  private handleMediaProperties(event: Record<string, string> | undefined): void {
    const e = event ?? {};
    this.media.title = typeof e.title === 'string' ? e.title : '';
    this.media.artist = typeof e.artist === 'string' && e.artist ? e.artist : typeof e.albumArtist === 'string' ? e.albumArtist : '';
    this.media.album = typeof e.albumTitle === 'string' ? e.albumTitle : '';
    this.media.contentType = typeof e.contentType === 'string' ? e.contentType : '';
    this.media.available = this.media.enabled && Boolean(this.media.title);
    this.mediaChanged();
  }

  private handleMediaThumbnail(event: Record<string, string> | undefined): void {
    const e = event ?? {};
    const thumb = typeof e.thumbnail === 'string' ? e.thumbnail : '';
    this.media.cover = thumb && !thumb.endsWith(',') ? thumb : '';
    this.media.primaryColor = typeof e.primaryColor === 'string' ? e.primaryColor : '#000000';
    this.media.secondaryColor = typeof e.secondaryColor === 'string' ? e.secondaryColor : '#000000';
    this.media.tertiaryColor = typeof e.tertiaryColor === 'string' ? e.tertiaryColor : '#000000';
    this.mediaChanged();
  }

  private handleMediaPlayback(event: { state?: number } | undefined): void {
    const state = event?.state;
    this.media.state = state === 1 ? 1 : state === 2 ? 2 : 0;
    this.mediaChanged();
  }

  private handleMediaTimeline(event: { position?: number; duration?: number } | undefined): void {
    this.media.position = typeof event?.position === 'number' && Number.isFinite(event.position) ? Math.max(0, event.position) : 0;
    this.media.duration = typeof event?.duration === 'number' && Number.isFinite(event.duration) ? Math.max(0, event.duration) : 0;
    this.mediaChanged();
  }
}

// Created once, at module evaluation (top level), before any component renders.
export const host = new WallpaperHost();
