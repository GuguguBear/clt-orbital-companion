/** Wallpaper Engine Web API surface used by this project (see docs/04). */
export {};

declare global {
  interface Window {
    wallpaperPropertyListener?: {
      applyUserProperties?: (properties: Record<string, { value?: unknown } | undefined>) => void;
      applyGeneralProperties?: (properties: { fps?: number; language?: string }) => void;
      setPaused?: (isPaused: boolean) => void;
    };
    wallpaperRegisterAudioListener?: (callback: (audioArray: number[]) => void) => void;
    wallpaperRegisterMediaStatusListener?: (callback: (event: { enabled: boolean }) => void) => void;
    wallpaperRegisterMediaPropertiesListener?: (
      callback: (event: {
        title: string;
        artist: string;
        subTitle: string;
        albumTitle: string;
        albumArtist: string;
        genres: string;
        contentType: string;
      }) => void,
    ) => void;
    wallpaperRegisterMediaThumbnailListener?: (
      callback: (event: {
        thumbnail: string;
        primaryColor: string;
        secondaryColor: string;
        tertiaryColor: string;
        textColor: string;
        highContrastColor: string;
      }) => void,
    ) => void;
    wallpaperRegisterMediaPlaybackListener?: (callback: (event: { state: number }) => void) => void;
    wallpaperRegisterMediaTimelineListener?: (callback: (event: { position: number; duration: number }) => void) => void;
    wallpaperMediaIntegration?: {
      PLAYBACK_PLAYING: number;
      PLAYBACK_PAUSED: number;
      PLAYBACK_STOPPED: number;
    };
    wallpaperGetUtilities?: () => { isScreensaver(): boolean; isWallpaper(): boolean };
  }
}
