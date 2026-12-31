import type { HudConfig } from '../shared/types';

export interface BackupEntry {
  id: string;
  name: string;
  createdAt: string;
  reason: string;
  config: HudConfig;
}
