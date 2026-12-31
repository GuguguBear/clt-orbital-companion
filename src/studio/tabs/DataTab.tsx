import { useRef, useState } from 'preact/hooks';
import { configToWeSuggestionJson } from '../../shared/weSuggest';
import type { HudConfig } from '../../shared/types';
import { SUPPORT_LINKS } from '../../shared/support';
import { Icon } from '../../ui/Icon';
import { ActionButton, Section, TextField } from '../controls';
import type { FullPreset } from '../presets';
import type { BackupEntry } from '../types';

export interface DataTabProps {
  config: HudConfig;
  presets: FullPreset[];
  backups: BackupEntry[];
  importErrors: string[];
  activePresetId?: string;
  update: (fn: (draft: HudConfig) => void) => void;
  onApplyPreset: (preset: FullPreset) => void;
  onExport: (format: 'json' | 'yaml') => void;
  onImportText: (text: string, filename: string) => void;
  onSaveBackup: () => void;
  onRestoreBackup: (id: string) => void;
  onDeleteBackup: (id: string) => void;
  onReset: () => void;
  onCopy: (label: string, text: string) => void;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function DataTab(props: DataTabProps) {
  const { config, presets, backups, importErrors, update } = props;
  const fileRef = useRef<HTMLInputElement>(null);
  const [deletingBackup, setDeletingBackup] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const suggestions = configToWeSuggestionJson(config);
  const slotsJson = JSON.stringify(config.slots.slice(0, config.appearance.ring.slotCount));
  const rulesJson = JSON.stringify(config.triggers);

  const pickFile = () => fileRef.current?.click();
  const onFile = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      props.onImportText('', file.name);
      return;
    }
    const text = await file.text();
    props.onImportText(text, file.name);
  };

  return (
    <div class="tab-stack">
      <Section title="完整预设方案" kicker="ONE-CLICK PRESETS" right={<span class="sec-note">应用前自动保存当前快照</span>}>
        <div class="preset-grid">
          {presets.map((p, i) => {
            const preview = p.build();
            const pal = preview.appearance.colors;
            const active = props.activePresetId === p.id;
            return (
              <article class={`preset-card ${active ? 'is-active' : ''}`} key={p.id}>
                <div class="preset-top">
                  <span class="preset-index">{String(i + 1).padStart(2, '0')}</span>
                  <div class="preset-titles">
                    <b>{p.name}</b>
                    <em>{p.en}</em>
                  </div>
                  <span class="preset-dots">
                    <i style={{ background: pal.primary }} /><i style={{ background: pal.accent }} /><i style={{ background: pal.alert }} />
                  </span>
                </div>
                <p>{p.desc}</p>
                <div class="preset-meta">
                  <span>{preview.appearance.ring.slotCount} 槽位</span>
                  <span>{preview.appearance.fonts.display}</span>
                  <span>{preview.appearance.motion.performanceTier.toUpperCase()}</span>
                </div>
                <div class="preset-foot">
                  {active ? <span class="preset-applied"><Icon name="check" size={12} /> 当前方案</span> : <span class="preset-applied is-other">可随时覆盖当前配置</span>}
                  <ActionButton tone={active ? 'ghost' : 'default'} onClick={() => props.onApplyPreset(p)}>应用预设</ActionButton>
                </div>
              </article>
            );
          })}
        </div>
      </Section>

      <Section title="预设信息" kicker="META">
        <div class="form-grid cols-2">
          <TextField label="名称" hint="NAME" value={config.meta.name} maxLength={80} onChange={(v) => update((d) => { d.meta.name = v; })} />
          <TextField label="描述" hint="DESCRIPTION" value={config.meta.description} maxLength={240} onChange={(v) => update((d) => { d.meta.description = v; })} />
        </div>
      </Section>

      <Section title="导入 / 导出 / 本地备份" kicker="PORTABILITY / BACKUP">
        <div class="btn-row">
          <ActionButton icon="download" onClick={() => props.onExport('json')}>导出 JSON</ActionButton>
          <ActionButton icon="download" onClick={() => props.onExport('yaml')}>导出 YAML</ActionButton>
          <ActionButton icon="upload" tone="accent" onClick={pickFile}>导入 JSON / YAML</ActionButton>
          <ActionButton icon="save" onClick={props.onSaveBackup}>保存本地快照</ActionButton>
          <input ref={fileRef} type="file" accept=".json,.yaml,.yml,application/json,text/yaml" class="visually-hidden" onChange={onFile} />
        </div>
        {importErrors.length ? (
          <div class="inline-error"><b>导入失败：</b>{importErrors.join('；')}</div>
        ) : null}
        <div class="backup-head">
          <span>本机快照 <b>{backups.length}</b> / 8</span>
          <em>保存在浏览器 localStorage（按显示器 / 浏览器隔离），不会上传</em>
        </div>
        <div class="backup-list">
          {backups.length ? backups.map((b) => (
            <div class="backup-row" key={b.id}>
              <span class="backup-dot" />
              <div class="backup-main">
                <b>{b.name}</b>
                <em>{formatDate(b.createdAt)} · {b.reason} · {b.config.appearance.ring.slotCount} 槽位</em>
              </div>
              <button type="button" class="mini-btn" onClick={() => props.onRestoreBackup(b.id)}><Icon name="reset" size={12} /> 恢复</button>
              <button
                type="button"
                class={`mini-btn ${deletingBackup === b.id ? 'is-danger' : ''}`}
                onClick={() => {
                  if (deletingBackup !== b.id) { setDeletingBackup(b.id); return; }
                  setDeletingBackup(null);
                  props.onDeleteBackup(b.id);
                }}
              >
                <Icon name="trash" size={12} /> {deletingBackup === b.id ? '确认删除' : '删除'}
              </button>
            </div>
          )) : <div class="empty-note">还没有本地快照。保存当前配置或应用其他预设时会自动创建。</div>}
        </div>
        <div class="inline-note">
          <Icon name="database" size={14} />
          <span>工作区草稿会自动保存。恢复快照、应用预设或导入配置前，当前工作区都会先自动备份为一条快照。</span>
        </div>
        <div class="btn-row top-gap">
          <ActionButton
            tone={confirmReset ? 'danger' : 'ghost'}
            icon="reset"
            onClick={() => {
              if (!confirmReset) { setConfirmReset(true); return; }
              setConfirmReset(false);
              props.onReset();
            }}
          >
            {confirmReset ? '再次点击确认恢复默认（当前会先备份）' : '恢复默认配置'}
          </ActionButton>
        </div>
      </Section>

      <Section
        title="同步到 Wallpaper Engine 侧栏"
        kicker="WE PROPERTY BRIDGE"
        right={<span class="sec-note">WE 网页壁纸没有键盘 / 滚轮输入，设置请在侧栏完成</span>}
      >
        <div class="bridge-grid">
          <div class="bridge-card">
            <span class="bridge-k">slots_json</span>
            <b>自定义槽位 JSON</b>
            <p>把下方数组粘贴到 WE 侧栏「槽位映射 → 自定义槽位 JSON」，覆盖槽位预设并实时生效。</p>
            <ActionButton icon="copy" onClick={() => props.onCopy('槽位 JSON', slotsJson)}>复制槽位 JSON（{config.slots.slice(0, config.appearance.ring.slotCount).length} 项）</ActionButton>
          </div>
          <div class="bridge-card">
            <span class="bridge-k">rules_json</span>
            <b>自定义触发器 JSON</b>
            <p>粘贴到「触发器与免打扰 → 自定义触发器 JSON」，将覆盖内置阈值规则；留空恢复内置规则。</p>
            <ActionButton icon="copy" onClick={() => props.onCopy('触发器 JSON', rulesJson)}>复制触发器 JSON（{config.triggers.length} 条）</ActionButton>
          </div>
        </div>
        <div class="we-suggest-head">
          <div>
            <b>全部 WE 侧栏建议值</b>
            <em>包含主题、字体、圆环、模块开关、隐私、触发器与槽位等映射结果；请在 WE 侧栏逐项设置</em>
          </div>
          <ActionButton icon="copy" tone="accent" onClick={() => props.onCopy('WE 侧栏建议 JSON', suggestions)}>复制建议 JSON</ActionButton>
        </div>
        <pre class="code-preview" tabIndex={0}>{suggestions}</pre>
        <div class="bridge-notes">
          <span><i>01</i> 视觉与模块项（主题 / 字体 / 环径 / 转速 / 光丝 / 材质 / 隐私 / 规则阈值等）已逐一对应 WE 侧栏属性，由 <code>applyUserProperties</code> 实时接收。</span>
          <span><i>02</i> 本页“复制建议 JSON”只供对照与手动填入；WE 不提供批量粘贴属性的接口。槽位与触发器请分别直接粘贴到 <code>slots_json</code> / <code>rules_json</code>。</span>
          <span><i>03</i> 支持完整 JSON / YAML 导出，用于本地备份、跨机器迁移，或粘贴到支持本地预设文件的工作流中。</span>
        </div>
      </Section>

      <Section
        title="支持作者"
        kicker="SUPPORT THE PROJECT"
        right={<span class="sec-note">完全自愿 · 不影响任何功能</span>}
      >
        <div class="support-panel">
          <div class="support-copy">
            <b>这个壁纸对你有帮助吗？</b>
            <p>CLT // ORBITAL 的壁纸、Preset Studio 与本地伴侣都保持完整可用。如果它让你的桌面更合心意，可以通过下面的链接请作者喝杯咖啡——支持完全自愿，不会解锁或限制任何功能。</p>
            <em>链接会在新标签页打开；Studio 本身不会据此自动加载外部资源。</em>
          </div>
          <div class="support-links">
            {SUPPORT_LINKS.map((link) => (
              <a
                class="support-link"
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                key={link.id}
              >
                {link.label}<span aria-hidden="true">↗</span>
              </a>
            ))}
          </div>
        </div>
      </Section>

      <Section title="创意工坊上架前检查" kicker="PUBLISHING CHECKLIST">
        <ol class="check-list">
          <li>在 Wallpaper Engine 编辑器中导入 <code>wallpaper/</code> 文件夹（仅包含 <code>index.html</code>、<code>project.json</code> 与 <code>assets/</code>，目录独立，不含 Studio、node_modules、文档或个人文件）。</li>
          <li>核对 <code>project.json</code>：单一类型 <code>web</code>、入口 <code>index.html</code>、单一分类 <code>Sci-Fi</code>、年龄分级 <code>Everyone</code>。不要在编辑器中打开项目时手改文件。</li>
          <li>在编辑器预览中确认 <code>applyUserProperties</code> 首次触发、每个属性实时生效，并检查音频与媒体监听注册成功（<code>supportsaudioprocessing: true</code>）。</li>
          <li>保存项目使编辑器写入 <code>supportsaudioprocessing</code>，再应用到桌面，开启隐身测试全屏应用 / 游戏下的暂停表现（FPS / CPU 接近零）。</li>
          <li>准备正方形预览图（≤ 1024×1024、JPG/PNG ≤ 1 MB，或 256×256 动图 GIF ≤ 1 MB）；在发布表单中用 <b>Import file</b> 导入 <code>store-preview.png</code>。</li>
          <li>只通过编辑器 <b>Workshop → Share Wallpaper on Workshop</b> 发布；描述中说明“系统遥测需可选本地伴侣程序，壁纸本体为纯前端静态资源”。</li>
        </ol>
      </Section>
    </div>
  );
}
