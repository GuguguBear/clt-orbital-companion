import { useEffect, useRef } from 'preact/hooks';
import type { HudEngine } from '../HudEngine';
import type { ScopeKind } from '../telemetryScopes';

interface SparklineProps {
  engine: HudEngine;
  kind: ScopeKind;
  height?: number;
  class?: string;
}

/**
 * Canvas oscilloscope trace. The engine owns the only rAF loop and receives
 * data in `HudEngine.tick`; this component only registers/unregisters its
 * canvas and reports size changes.
 */
export function Sparkline({ engine, kind, height = 56, class: cls }: SparklineProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const detach = engine.attachScope(canvas, kind);
    const apply = (): void => {
      const rect = canvas.getBoundingClientRect();
      engine.resizeScope(canvas, rect.width, rect.height);
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(canvas);
    return () => {
      ro.disconnect();
      detach();
    };
  }, [engine, kind]);
  return (
    <div class={`spark ${cls ?? ''}`} style={{ height: `${height}px` }} aria-hidden="true">
      <canvas ref={canvasRef} class="spark-canvas" width="200" height={height} />
    </div>
  );
}
