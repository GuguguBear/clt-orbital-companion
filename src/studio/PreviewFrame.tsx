import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { HudConfig } from '../shared/types';
import { Icon } from '../ui/Icon';

const RESOLUTIONS = [
  { id: '169', label: '16:9', note: '2560 × 1440', w: 2560, h: 1440 },
  { id: '219', label: '21:9', note: '3440 × 1440', w: 3440, h: 1440 },
  { id: '1610', label: '16:10', note: '1920 × 1200', w: 1920, h: 1200 },
  { id: '916', label: '9:16', note: '1080 × 1920', w: 1080, h: 1920 },
];

export function PreviewFrame({ config }: { config: HudConfig }) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const configRef = useRef(config);
  const [res, setRes] = useState(RESOLUTIONS[0]);
  const [ready, setReady] = useState(false);
  const [scale, setScale] = useState(0.5);
  const [actualSize, setActualSize] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const runtimeUrl = new URL('../wallpaper/index.html', window.location.href).href;
  configRef.current = config;

  const send = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage({ type: 'clt:studio-config', config: configRef.current }, '*');
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (event.data && event.data.type === 'clt:runtime-ready') {
        setReady(true);
        send();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [send]);

  useEffect(() => {
    const id = window.setTimeout(send, 55);
    return () => window.clearTimeout(id);
  }, [config, send]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    if (!actualSize) {
      el.scrollTo(0, 0);
      return;
    }
    /* 1:1 inspection mode: start centered, then let the user scroll the
       oversized native-resolution runtime instead of scaling it down. */
    const id = window.requestAnimationFrame(() => {
      el.scrollLeft = Math.max(0, (res.w - el.clientWidth) / 2);
      el.scrollTop = Math.max(0, (res.h - el.clientHeight) / 2);
    });
    return () => window.cancelAnimationFrame(id);
  }, [actualSize, res]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const next = Math.min((rect.width - 14) / res.w, (rect.height - 14) / res.h);
      setScale(Math.max(0.08, next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [res]);

  const reload = () => {
    setReady(false);
    setReloadKey((k) => k + 1);
  };

  return (
    <div class="pv-pane">
      <div class="pv-toolbar">
        <div class="pv-toolbar-left">
          <span class="pv-kicker">LIVE PREVIEW</span>
          <span class="pv-title">壁纸运行时预览</span>
          <span class={`pv-status ${ready ? 'is-ready' : ''}`}><i />{ready ? '已连接 Shims' : '加载中…'}</span>
        </div>
        <div class="pv-toolbar-right">
          <div class="pv-res" role="group" aria-label="预览分辨率">
            {RESOLUTIONS.map((r) => (
              <button
                key={r.id}
                type="button"
                class={res.id === r.id ? 'is-active' : ''}
                title={r.note}
                onClick={() => setRes(r)}
              >
                {r.label}
              </button>
            ))}
          </div>
          <span class="pv-res-note">{res.note}</span>
          <button
            type="button"
            class="pv-reload"
            aria-pressed={actualSize}
            title="切换适应窗口 / 1:1 原始像素检查（1:1 下可滚动查看）"
            onClick={() => setActualSize((v) => !v)}
          >
            <Icon name="monitor" size={13} /> {actualSize ? '适应窗口' : '1:1 原尺寸'}
          </button>
          <button type="button" class="pv-reload" onClick={reload} title="重新载入预览运行时">
            <Icon name="reset" size={13} /> 重载
          </button>
        </div>
      </div>
      <div class={`pv-viewport ${actualSize ? 'is-actual' : ''}`} ref={viewportRef}>
        <div class="pv-grid-bg" aria-hidden="true" />
        <div class="pv-frame-label pv-frame-tl">RUNTIME // WALLPAPER_ENGINE SHIMS</div>
        <div class="pv-frame-label pv-frame-br">STUDIO AUTHORING VIEW · NOT SHIPPED IN WALLPAPER/</div>
        <iframe
          key={reloadKey}
          ref={iframeRef}
          title="CLT Orbital HUD runtime preview"
          class="pv-iframe"
          src={runtimeUrl}
          style={{
            width: `${res.w}px`,
            height: `${res.h}px`,
            transform: actualSize ? 'none' : `translate(-50%, -50%) scale(${scale})`,
          }}
          onLoad={() => {
            window.setTimeout(() => {
              setReady(true);
              send();
            }, 350);
          }}
        />
        {!ready ? <div class="pv-loading"><span class="empty-ring is-large" /><b>正在装载运行时…</b></div> : null}
      </div>
      <div class="pv-foot">
        <span><Icon name="monitor" size={13} /> 以 {res.note} 虚拟视口渲染；适应窗口时等比缩略，切到 1:1 原尺寸后可用滚动条检查 ≥12 px 的实际字号。</span>
        <span><Icon name="antenna" size={13} /> 预览中音频、媒体与系统遥测由浏览器 Shims 模拟；WE 中由原生监听与可选伴侣接管。</span>
      </div>
    </div>
  );
}
