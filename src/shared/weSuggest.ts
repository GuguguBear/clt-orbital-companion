import { hexToWeColor } from './color';
import type { HudConfig } from './types';

/**
 * Convert a full Studio preset into suggested values for EVERY Wallpaper Engine
 * user property that affects runtime behaviour. Wallpaper Engine has no bulk
 * "paste all properties" API, so Studio shows these as a reference / copyable
 * JSON; `slots_json` and `rules_json` are direct paste targets in the sidebar.
 *
 * `mapWeProperties(configToWeSuggestions(config))` reproduces all mapped runtime fields.
 */
export function configToWeSuggestions(config: HudConfig): Record<string, string | number | boolean> {
  const a = config.appearance;
  const zh = config.meta.description;
  void zh;
  const out: Record<string, string | number | boolean> = {};
  out.theme = a.theme;
  out.skin = a.skin;
  out.layout_theme = a.architecture;
  if (a.theme === 'custom') {
    out.primary_color = hexToWeColor(a.colors.primary);
    out.accent_color = hexToWeColor(a.colors.accent);
    out.alert_color = hexToWeColor(a.colors.alert);
  }
  out.slot_count = a.ring.slotCount;
  out.rotation_speed = a.ring.rotationSpeed;
  out.filament_density = a.ring.filamentDensity;
  out.motion_level = a.motion.level;
  out.font_display = a.fonts.display;
  out.font_mono = a.fonts.mono;
  out.font_scale = a.fonts.scale;
  out.ring_scale = a.ring.scale;
  out.ring_offset_x = a.ring.offsetX;
  out.ring_offset_y = a.ring.offsetY;
  out.rotation_direction = a.ring.rotationDirection;
  out.matrix_density = a.ring.matrixDensity;
  out.show_slot_labels = a.ring.showLabels;
  out.material_scanlines = a.material.scanlines;
  out.material_grain = a.material.grain;
  out.material_vignette = a.material.vignette;
  out.material_frost = a.material.frost;
  out.performance_tier = a.motion.performanceTier;
  out.audio_reactivity = a.motion.audioReactivity;
  out.event_window = config.aggregator.windowSec;
  out.ui_throttle_ms = config.aggregator.uiThrottleMs;
  out.ring_buffer_size = config.aggregator.ringSizePerSlot;
  out.show_left_rail = a.modules.leftRail;
  out.show_processes = a.modules.processes;
  out.show_right_rail = a.modules.rightRail;
  out.show_network = a.modules.network;
  out.show_events = a.modules.events;
  out.show_media = a.modules.media;
  out.show_clock = a.modules.clock;
  out.show_footer = a.modules.footer;
  out.slot_preset = 'telemetry';
  out.slots_json = JSON.stringify(config.slots.slice(0, a.ring.slotCount));
  out.mask_notifications = config.privacy.maskNotifications;
  out.mask_clipboard = config.privacy.maskClipboard;
  out.mask_account = config.privacy.maskAccount;
  out.blur_sensitive = config.privacy.blurSensitive;
  out.blacklist_apps = config.privacy.blacklistApps.join(', ');
  out.redact_keywords = config.privacy.redactKeywords.join(', ');
  out.rule_cpu_enabled = false;
  out.rule_cpu_threshold = 85;
  out.rule_gpu_enabled = false;
  out.rule_gpu_threshold = 90;
  out.rule_latency_enabled = false;
  out.rule_latency_threshold = 150;
  out.rule_keywords = '';
  out.rules_json = JSON.stringify(config.triggers);
  out.quiet_hours_enabled = config.quietHours.enabled;
  out.quiet_hours_start = config.quietHours.start;
  out.quiet_hours_end = config.quietHours.end;
  out.companion_enabled = config.companion.enabled;
  out.companion_port = String(config.companion.port);
  out.companion_token = config.companion.token;
  out.simulation_fallback = config.companion.fallbackSimulation;
  return out;
}

export function configToWeSuggestionJson(config: HudConfig): string {
  return JSON.stringify(configToWeSuggestions(config), null, 2);
}
