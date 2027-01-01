import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { configToJson, configToYaml, parseConfigText } from '../shared/configIo';
import { validateConfig } from '../shared/config';
import { cloneConfig, createDefaultConfig, ensureSlotCapacity } from '../shared/defaults';
import type { HudConfig } from '../shared/types';
import { Icon, Logo, type IconName } from '../ui/Icon';
import { PreviewFrame } from './PreviewFrame';
import { AppearanceTab } from './tabs/AppearanceTab';
import { SlotsTab } from './tabs/SlotsTab';
import { PrivacyTab } from './tabs/PrivacyTab';
import { RulesTab } from './tabs/RulesTab';
import { DataTab } from './tabs/DataTab';
import { FULL_PRESETS, type FullPreset } from './presets';
import type { BackupEntry } from './types';
import { APP_VERSION } from '../shared/version';
import {
  APP_THEME_CHOICES,
  STUDIO_SKIN_KEY,
  isAppThemeChoice,
  studioShipboardStyle,
  type AppThemeChoice,
} from '../shared/shipboard';

const WORKSPACE_KEY = 'cltOrbitalStudio.v1.workspace';
const BACKUPS_KEY = 'cltOrbitalStudio.v1.backups';
const MAX_BACKUPS = 8;
type TabId = 'appearance' | 'slots' | 'privacy' | 'rules' | 'data';

const TABS: Array<{ id: TabId; label: string; en: string; icon: IconName }> = [
  { id: 'appearance', label: '外观', en: 'APPEARANCE', icon: 'palette' },
  { id: 'slots', label: '槽位', en: 'SLOTS', icon: 'grid' },
  { id: 'privacy', label: '隐私', en: 'PRIVACY', icon: 'shield' },
  { id: 'rules', label: '规则', en: 'RULES', icon: 'zap' },
  { id: 'data', label: '数据与发布', en: 'DATA', icon: 'database' },
];

function sanitizeForStudio(cfg: HudConfig): HudConfig {
  const draft = cloneConfig(cfg);
  draft.slots = ensureSlotCapacity(draft.slots, draft.appearance.ring.slotCount);
  return draft;
}

function loadWorkspace(): HudConfig {
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY);
    if (raw) {
      const res = validateConfig(JSON.parse(raw));
      if (res.ok) return sanitizeForStudio(res.value);
    }
  } catch {
    /* fall through to defaults */
  }
  return createDefaultConfig();
}

function loadBackups(): BackupEntry[] {
  try {
    const raw = localStorage.getItem(BACKUPS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    const out: BackupEntry[] = [];
    for (const item of arr.slice(0, MAX_BACKUPS)) {
      if (typeof item !== 'object' || item === null) continue;
      const candidate = item as Partial<BackupEntry>;
      const res = validateConfig(candidate.config);
      if (!res.ok) continue;
      out.push({
        id: typeof candidate.id === 'string' ? candidate.id : `bk-${out.length}`,
        name: typeof candidate.name === 'string' ? candidate.name : res.value.meta.name,
        createdAt: typeof candidate.createdAt === 'string' ? candidate.createdAt : new Date().toISOString(),
        reason: typeof candidate.reason === 'string' ? candidate.reason : '快照',
        config: sanitizeForStudio(res.value),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function loadStudioTheme(): AppThemeChoice {
  try {
    const raw = localStorage.getItem(STUDIO_SKIN_KEY);
    if (isAppThemeChoice(raw)) return raw;
  } catch {
    /* storage unavailable */
  }
  return 'oxide';
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

interface ToastState {
  key: number;
  kind: 'ok' | 'err' | 'info';
  text: string;
}

export function App() {
  const [config, setConfig] = useState<HudConfig>(() => loadWorkspace());
  const [backups, setBackups] = useState<BackupEntry[]>(() => loadBackups());
  const [tab, setTab] = useState<TabId>('appearance');
  const [toast, setToast] = useState<ToastState | null>(null);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [activePresetId, setActivePresetId] = useState<string | undefined>('orbital-silver');
  const [studioTheme, setStudioTheme] = useState<AppThemeChoice>(() => loadStudioTheme());
  const [savedAt, setSavedAt] = useState<number>(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const topFileRef = useRef<HTMLInputElement>(null);

  const showToast = useCallback((kind: ToastState['kind'], text: string) => {
    setToast({ key: Date.now() + Math.random(), kind, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast((cur) => (cur && cur.key === toast.key ? null : cur)), 3600);
    return () => window.clearTimeout(id);
  }, [toast]);

  useEffect(() => {
    const apply = () => {
      const base = Math.max(14, Math.min(17, Math.min(window.innerWidth / 150, window.innerHeight / 88)));
      document.documentElement.style.fontSize = `${base.toFixed(2)}px`;
    };
    apply();
    window.addEventListener('resize', apply);
    return () => window.removeEventListener('resize', apply);
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        const check = validateConfig(config);
        if (check.ok) {
          localStorage.setItem(WORKSPACE_KEY, JSON.stringify(check.value));
          setSavedAt(Date.now());
        }
        localStorage.setItem(BACKUPS_KEY, JSON.stringify(backups.slice(0, MAX_BACKUPS)));
      } catch {
        /* storage unavailable: keep working in memory */
      }
    }, 160);
    return () => window.clearTimeout(id);
  }, [config, backups]);

  useEffect(() => {
    try {
      localStorage.setItem(STUDIO_SKIN_KEY, studioTheme);
    } catch {
      /* storage unavailable: keep the chosen skin in memory only */
    }
  }, [studioTheme]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [tab]);

  const validity = useMemo(() => validateConfig(config), [config]);

  const update = useCallback((fn: (draft: HudConfig) => void) => {
    setActivePresetId(undefined);
    setConfig((prev) => {
      const draft = cloneConfig(prev);
      fn(draft);
      draft.appearance.ring.slotCount = Math.max(12, Math.min(64, Math.round(draft.appearance.ring.slotCount)));
      draft.slots = ensureSlotCapacity(draft.slots, draft.appearance.ring.slotCount);
      draft.meta.updatedAt = new Date().toISOString();
      const check = validateConfig(draft);
      return check.ok ? check.value : draft;
    });
  }, []);

  const pushBackup = useCallback((cfg: HudConfig, reason: string): void => {
    const check = validateConfig(cfg);
    if (!check.ok) return;
    const entry: BackupEntry = {
      id: `bk-${Date.now().toString(36)}-${Math.floor(Math.random() * 46656).toString(36)}`,
      name: check.value.meta.name || '未命名预设',
      createdAt: new Date().toISOString(),
      reason,
      config: sanitizeForStudio(check.value),
    };
    setBackups((prev) => [entry, ...prev].slice(0, MAX_BACKUPS));
  }, []);

  const replaceWith = useCallback((next: HudConfig, backupReason: string, okMessage: string, presetId?: string): boolean => {
    const check = validateConfig(next);
    if (!check.ok) {
      showToast('err', `配置无效：${check.errors[0]}`);
      return false;
    }
    pushBackup(config, backupReason);
    setConfig(sanitizeForStudio(check.value));
    setActivePresetId(presetId);
    setImportErrors([]);
    showToast('ok', okMessage);
    return true;
  }, [config, pushBackup, showToast]);

  const applyPreset = useCallback((preset: FullPreset) => {
    replaceWith(preset.build(), `应用「${preset.name}」前`, `已应用预设：${preset.name}`, preset.id);
  }, [replaceWith]);

  const importText = useCallback((text: string, filename: string): boolean => {
    if (!text.trim()) {
      const errors = ['文件为空、超过 2 MB，或没有可读取的内容'];
      setImportErrors(errors);
      showToast('err', '导入失败：文件为空或过大');
      return false;
    }
    const parsed = parseConfigText(text);
    if (!parsed.ok) {
      setImportErrors(parsed.errors);
      showToast('err', '导入失败：配置校验未通过');
      return false;
    }
    pushBackup(config, `导入 ${filename} 前`);
    setConfig(sanitizeForStudio(parsed.config));
    setActivePresetId(undefined);
    setImportErrors([]);
    showToast('ok', `已导入 ${filename}${parsed.warnings.length ? `（${parsed.warnings[0]}）` : ''}`);
    return true;
  }, [config, pushBackup, showToast]);

  const onTopFile = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const text = file.size > 2 * 1024 * 1024 ? '' : await file.text();
    importText(text, file.name);
  };

  const exportPreset = useCallback((format: 'json' | 'yaml') => {
    const check = validateConfig(config);
    if (!check.ok) {
      showToast('err', `导出失败：${check.errors[0]}`);
      return;
    }
    const content = format === 'json' ? configToJson(check.value) : configToYaml(check.value);
    const blob = new Blob([content], { type: format === 'json' ? 'application/json;charset=utf-8' : 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `clt-orbital-preset-${stamp()}.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast('ok', `已导出 ${format.toUpperCase()} 预设`);
  }, [config, showToast]);

  const copyText = useCallback(async (label: string, text: string) => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch {
        ok = false;
      }
    }
    showToast(ok ? 'ok' : 'err', ok ? `已复制：${label}` : `复制失败（剪贴板受限）：${label}`);
  }, [showToast]);

  const saveBackup = useCallback(() => {
    const check = validateConfig(config);
    if (!check.ok) {
      showToast('err', '当前配置有待修正，无法保存快照');
      return;
    }
    pushBackup(config, '手动快照');
    showToast('ok', '已保存本机快照');
  }, [config, pushBackup, showToast]);

  const restoreBackup = (id: string) => {
    const target = backups.find((b) => b.id === id);
    if (!target) return;
    pushBackup(config, '恢复快照前自动备份');
    setConfig(sanitizeForStudio(cloneConfig(target.config)));
    setActivePresetId(undefined);
    setImportErrors([]);
    showToast('ok', `已恢复快照：${target.name}`);
  };

  const deleteBackup = (id: string) => {
    setBackups((prev) => prev.filter((b) => b.id !== id));
    showToast('info', '已删除本地快照');
  };

  const resetConfig = () => {
    pushBackup(config, '恢复默认前自动备份');
    setConfig(createDefaultConfig());
    setActivePresetId('orbital-silver');
    setImportErrors([]);
    showToast('ok', '已恢复默认配置');
  };

  const savedLabel = savedAt > 0 ? new Date(savedAt) : null;
  const valid = validity.ok;
  const slotCount = config.appearance.ring.slotCount;

  const studioSkin = studioTheme === 'orbital' ? 'orbital' : 'shipboard';
  return (
    <div
      class="st-root"
      data-tab={tab}
      data-skin={studioSkin}
      data-variant={studioTheme}
      style={studioTheme === 'orbital' ? undefined : studioShipboardStyle(studioTheme)}
    >
      <header class="st-top">
        <div class="st-brand">
          <Logo size={34} class="st-logo" />
          <div class="st-brand-text">
            <div class="st-brand-name">CLT // ORBITAL <span>PRESET STUDIO</span><span class="st-version">v{APP_VERSION}</span></div>
            <div class="st-brand-sub">预设工坊 · WALLPAPER ENGINE WEB WALLPAPER AUTHORING · 本地离线运行</div>
          </div>
        </div>
        <div class="st-flow" aria-hidden="true">
          <span class="is-on"><i>01</i>编辑预设</span>
          <em>→</em>
          <span><i>02</i>导出 JSON / 复制高级字段</span>
          <em>→</em>
          <span><i>03</i>填入 Wallpaper Engine 侧栏</span>
        </div>
        <div class="st-top-actions">
          <label class="st-theme-picker" title="Preset Studio 自身外观；不会写入导出的 Wallpaper Engine 属性">
            <span>界面</span>
            <select
              data-studio-theme
              aria-label="Preset Studio 界面主题"
              value={studioTheme}
              onChange={(e) => {
                const value = (e.currentTarget as HTMLSelectElement).value;
                if (isAppThemeChoice(value)) setStudioTheme(value);
              }}
            >
              {APP_THEME_CHOICES.map((choice) => (
                <option value={choice.id} key={choice.id}>{choice.code} // {choice.zh}</option>
              ))}
            </select>
          </label>
          <button type="button" class="st-top-btn" onClick={() => topFileRef.current?.click()}><Icon name="upload" size={14} /> 导入</button>
          <button type="button" class="st-top-btn" onClick={() => exportPreset('json')}><Icon name="download" size={14} /> 导出 JSON</button>
          <button type="button" class="st-top-btn" onClick={() => exportPreset('yaml')}><Icon name="download" size={14} /> YAML</button>
          <button type="button" class="st-top-btn is-accent" onClick={saveBackup}><Icon name="save" size={14} /> 保存快照</button>
          <input ref={topFileRef} type="file" accept=".json,.yaml,.yml,application/json,text/yaml" class="visually-hidden" onChange={onTopFile} />
        </div>
      </header>

      <div class="st-workspace">
        <aside class="st-editor">
          <nav class="st-tabs" aria-label="预设编辑器分区">
            {TABS.map((t) => (
              <button
                type="button"
                key={t.id}
                class={`st-tab ${tab === t.id ? 'is-active' : ''}`}
                aria-selected={tab === t.id}
                role="tab"
                onClick={() => setTab(t.id)}
              >
                <Icon name={t.icon} size={16} />
                <span class="st-tab-text"><b>{t.label}</b><em>{t.en}</em></span>
              </button>
            ))}
          </nav>
          <div class="st-editor-status">
            <span class={`st-valid ${valid ? 'is-ok' : 'is-err'}`}><i />{valid ? '配置有效' : `待修正：${validity.errors[0] ?? ''}`}</span>
            <span class="st-status-meta">{slotCount} 槽位 · {config.triggers.length} 规则 · {config.slots.slice(0, slotCount).filter((s) => s.enabled).length} 启用</span>
            <span class="st-status-saved"><Icon name="save" size={11} /> {savedLabel ? `草稿已存 ${savedLabel.toTimeString().slice(0, 5)}` : '本地草稿自动保存'}</span>
          </div>
          <div class="st-tab-scroll" ref={scrollRef}>
            {tab === 'appearance' ? <AppearanceTab config={config} update={update} /> : null}
            {tab === 'slots' ? <SlotsTab config={config} update={update} /> : null}
            {tab === 'privacy' ? <PrivacyTab config={config} update={update} /> : null}
            {tab === 'rules' ? <RulesTab config={config} update={update} /> : null}
            {tab === 'data' ? (
              <DataTab
                config={config}
                presets={FULL_PRESETS}
                backups={backups}
                importErrors={importErrors}
                activePresetId={activePresetId}
                update={update}
                onApplyPreset={applyPreset}
                onExport={exportPreset}
                onImportText={importText}
                onSaveBackup={saveBackup}
                onRestoreBackup={restoreBackup}
                onDeleteBackup={deleteBackup}
                onReset={resetConfig}
                onCopy={(label, text) => { void copyText(label, text); }}
              />
            ) : null}
          </div>
        </aside>
        <main class="st-preview">
          <PreviewFrame config={config} />
        </main>
      </div>

      {toast ? (
        <div class={`st-toast tone-${toast.kind}`} role="status" key={toast.key}>
          <Icon name={toast.kind === 'ok' ? 'check' : toast.kind === 'err' ? 'x' : 'shield'} size={15} />
          <span>{toast.text}</span>
        </div>
      ) : null}
    </div>
  );
}
