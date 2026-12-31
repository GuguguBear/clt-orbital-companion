import { useCallback, useRef } from 'preact/hooks';
import type { TelemetrySnapshot } from '../shared/types';
import type { HudEngine } from './HudEngine';

export type SmoothFormatter = (snapshot: TelemetrySnapshot, offline: boolean) => string;
export type SmoothScale = (snapshot: TelemetrySnapshot, offline: boolean) => number;

/**
 * Imperative leaf-DOM binding for values that must move with every drawn frame.
 * It deliberately bypasses React state: structural UI snapshots stay throttled
 * by `uiThrottleMs`, while numbers and meters update at the HUD frame cadence.
 *
 * The returned callback ref attaches when an element appears (including after
 * a conditional render) and detaches whenever Preact replaces or removes it.
 */
export function useSmoothText<T extends HTMLElement>(
  engine: HudEngine,
  format: SmoothFormatter,
): (element: T | null) => void {
  const formatRef = useRef(format);
  formatRef.current = format;
  const cleanupRef = useRef<(() => void) | null>(null);
  return useCallback((element: T | null): void => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    if (!element) return;
    const update = (snapshot: TelemetrySnapshot, offline: boolean): void => {
      const text = formatRef.current(snapshot, offline);
      if (element.textContent !== text) element.textContent = text;
    };
    cleanupRef.current = engine.subscribeDisplay(update);
    update(engine.getDisplaySnapshot(), engine.isDisplayOffline());
  }, [engine]);
}

/** Same frame-cadence binding for horizontal meters / progress bars. */
export function useSmoothScale<T extends HTMLElement>(
  engine: HudEngine,
  scale: SmoothScale,
): (element: T | null) => void {
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const cleanupRef = useRef<(() => void) | null>(null);
  return useCallback((element: T | null): void => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    if (!element) return;
    const update = (snapshot: TelemetrySnapshot, offline: boolean): void => {
      const raw = scaleRef.current(snapshot, offline);
      const value = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
      element.style.transform = `scaleX(${value.toFixed(4)})`;
    };
    cleanupRef.current = engine.subscribeDisplay(update);
    update(engine.getDisplaySnapshot(), engine.isDisplayOffline());
  }, [engine]);
}
