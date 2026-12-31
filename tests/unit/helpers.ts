import { cloneConfig, createDefaultConfig } from '../../src/shared/defaults';
import type { HudConfig } from '../../src/shared/types';

export function clonedDefaultConfig(): HudConfig {
  return cloneConfig(createDefaultConfig());
}

export function isConfigLike(value: unknown): value is HudConfig {
  return typeof value === 'object' && value !== null && (value as HudConfig).version === 1;
}
