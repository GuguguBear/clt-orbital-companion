import type { JSX } from 'preact';

export type IconName =
  | 'bell'
  | 'eye'
  | 'eyeOff'
  | 'x'
  | 'copy'
  | 'target'
  | 'mute'
  | 'sound'
  | 'check'
  | 'chevronLeft'
  | 'chevronRight'
  | 'chevronDown'
  | 'lock'
  | 'unlock'
  | 'sliders'
  | 'palette'
  | 'shield'
  | 'zap'
  | 'database'
  | 'download'
  | 'upload'
  | 'plus'
  | 'trash'
  | 'reset'
  | 'grip'
  | 'play'
  | 'pause'
  | 'skipPrev'
  | 'skipNext'
  | 'volumeDown'
  | 'volumeUp'
  | 'save'
  | 'grid'
  | 'antenna'
  | 'clock'
  | 'monitor'
  | 'arrowRight'
  | 'file'
  | 'power'
  | 'activity'
  | 'globe';

interface IconProps {
  name: IconName;
  size?: number;
  class?: string;
  strokeWidth?: number;
}

/** Tiny hand-authored line icon set (no icon library, no external assets). */
export function Icon({ name, size = 16, class: cls, strokeWidth = 1.6 }: IconProps) {
  const p: JSX.Element = (() => {
    switch (name) {
      case 'bell':
        return <><path d="M6 8a6 6 0 0 1 12 0c0 7 3 7 3 9H3c0-2 3-2 3-9" /><path d="M10 21h4" /></>;
      case 'eye':
        return <><path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="2.8" /></>;
      case 'eyeOff':
        return <><path d="M3 3l18 18" /><path d="M10.6 5.1A10.6 10.6 0 0 1 12 5c6.2 0 10 7 10 7a17.7 17.7 0 0 1-3 3.9M6.3 6.4A16.5 16.5 0 0 0 2 12s3.8 7 10 7a10 10 0 0 0 4.4-1" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></>;
      case 'x':
        return <><path d="M5 5l14 14M19 5 5 19" /></>;
      case 'copy':
        return <><rect x="9" y="9" width="11" height="11" rx="1" /><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /></>;
      case 'target':
        return <><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /></>;
      case 'mute':
        return <><path d="M4 9v6h4l5 4V5L8 9H4Z" /><path d="M17 9l4 6M21 9l-4 6" /></>;
      case 'sound':
        return <><path d="M4 9v6h4l5 4V5L8 9H4Z" /><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" /></>;
      case 'check':
        return <><path d="M4 12.5l5 5L20 6.5" /></>;
      case 'chevronLeft':
        return <><path d="M15 5l-7 7 7 7" /></>;
      case 'chevronRight':
        return <><path d="M9 5l7 7-7 7" /></>;
      case 'chevronDown':
        return <><path d="M5 9l7 7 7-7" /></>;
      case 'lock':
        return <><rect x="4" y="10" width="16" height="11" rx="1" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>;
      case 'unlock':
        return <><rect x="4" y="10" width="16" height="11" rx="1" /><path d="M8 10V7a4 4 0 0 1 7.5-1.8" /></>;
      case 'sliders':
        return <><path d="M4 7h10M18 7h2M4 17h2M10 17h10M4 12h5M13 12h7" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /><circle cx="11" cy="12" r="2" /></>;
      case 'palette':
        return <><path d="M12 3a9 9 0 1 0 0 18c1.5 0 2-.8 2-1.8 0-1.7-1.2-2-1.2-3.2 0-1 .9-1.5 2.2-1.5H17a4 4 0 0 0 4-4C21 6 17 3 12 3Z" /><circle cx="7.8" cy="11" r=".8" fill="currentColor" /><circle cx="10.5" cy="7.2" r=".8" fill="currentColor" /><circle cx="15" cy="7.8" r=".8" fill="currentColor" /></>;
      case 'shield':
        return <><path d="M12 3l8 3v6c0 5-3.4 8-8 9-4.6-1-8-4-8-9V6l8-3Z" /><path d="M8.5 12l2.4 2.4 4.6-5" /></>;
      case 'zap':
        return <><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" /></>;
      case 'database':
        return <><ellipse cx="12" cy="5.5" rx="7" ry="2.8" /><path d="M5 5.5v6c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-6M5 11.5v6c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-6" /></>;
      case 'download':
        return <><path d="M12 3v12M7 10l5 5 5-5M4 20h16" /></>;
      case 'upload':
        return <><path d="M12 16V4M7 9l5-5 5 5M4 20h16" /></>;
      case 'plus':
        return <><path d="M12 5v14M5 12h14" /></>;
      case 'trash':
        return <><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" /></>;
      case 'reset':
        return <><path d="M4 4v6h6" /><path d="M4.5 10a8 8 0 1 1 2 8.5" /></>;
      case 'grip':
        return <><circle cx="9" cy="6" r="1" fill="currentColor" /><circle cx="15" cy="6" r="1" fill="currentColor" /><circle cx="9" cy="12" r="1" fill="currentColor" /><circle cx="15" cy="12" r="1" fill="currentColor" /><circle cx="9" cy="18" r="1" fill="currentColor" /><circle cx="15" cy="18" r="1" fill="currentColor" /></>;
      case 'play':
        return <><path d="M7 4l13 8-13 8V4Z" /></>;
      case 'pause':
        return <><path d="M8 4v16M16 4v16" /></>;
      case 'skipPrev':
        return <><path d="M19 5l-9 7 9 7V5Z" /><path d="M5 5v14" /></>;
      case 'skipNext':
        return <><path d="M5 5l9 7-9 7V5Z" /><path d="M19 5v14" /></>;
      case 'volumeDown':
        return <><path d="M4 9v6h4l5 4V5L8 9H4Z" /><path d="M16.5 9.5a3.5 3.5 0 0 1 0 5" /></>;
      case 'volumeUp':
        return <><path d="M4 9v6h4l5 4V5L8 9H4Z" /><path d="M16 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" /></>;
      case 'save':
        return <><path d="M5 3h11l4 4v14H5V3Z" /><path d="M8 3v6h8V3M8 21v-7h8v7" /></>;
      case 'grid':
        return <><rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" /></>;
      case 'antenna':
        return <><path d="M12 13V3M8.5 5.5a5 5 0 0 0 0 7M15.5 5.5a5 5 0 0 1 0 7M7 21h10M9 13h6l1.5 4h-9L9 13Z" /></>;
      case 'clock':
        return <><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3.5 2" /></>;
      case 'monitor':
        return <><rect x="3" y="4" width="18" height="12" rx="1" /><path d="M8 20h8M12 16v4" /></>;
      case 'arrowRight':
        return <><path d="M4 12h16M14 6l6 6-6 6" /></>;
      case 'file':
        return <><path d="M6 2h8l4 4v16H6V2Z" /><path d="M14 2v5h4M9 12h6M9 16h6" /></>;
      case 'power':
        return <><path d="M12 2v10" /><path d="M7.1 6.4a8 8 0 1 0 9.8 0" /></>;
      case 'activity':
        return <><path d="M2 12h4l3-8 4 16 3-8h6" /></>;
      case 'globe':
        return <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" /></>;
      default:
        return <circle cx="12" cy="12" r="8" />;
    }
  })();

  return (
    <svg
      class={cls}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={strokeWidth}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {p}
    </svg>
  );
}

/** Brand sigil: segmented orbital ring, reticle ticks and a kern diamond. */
export function Logo({ size = 30, class: cls }: { size?: number; class?: string }) {
  return (
    <svg class={cls} width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <circle cx="32" cy="32" r="25" stroke="currentColor" stroke-opacity=".26" stroke-width="1" />
      <path d="M32 7a25 25 0 0 1 22 13" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
      <path d="M32 57a25 25 0 0 1-22-13" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
      <path d="M32 17a15 15 0 0 1 14 8" stroke="currentColor" stroke-opacity=".72" stroke-width="1.4" stroke-linecap="round" />
      <path d="M32 47a15 15 0 0 1-14-8" stroke="currentColor" stroke-opacity=".72" stroke-width="1.4" stroke-linecap="round" />
      <path d="M12 32h8M44 32h8M32 12v8M32 44v8" stroke="currentColor" stroke-opacity=".6" stroke-width="1.2" />
      <rect x="26" y="26" width="12" height="12" transform="rotate(45 32 32)" stroke="currentColor" stroke-width="1.5" />
      <circle cx="32" cy="32" r="2.2" fill="currentColor" />
    </svg>
  );
}
