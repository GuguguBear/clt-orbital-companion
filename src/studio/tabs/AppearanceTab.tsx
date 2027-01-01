import { PALETTES, THEME_IDS } from '../../shared/defaults';
import { ARCHITECTURES } from '../../shared/architecture';
import { SHIPBOARD_THEMES, SHIP_THEME_IDS, isShipThemeId } from '../../shared/shipboard';
import type { ArchitectureId, HudConfig, Palette, SkinId, ThemeId } from '../../shared/types';
import { Section, Segmented, SliderField, ToggleField } from '../controls';

const THEME_CARDS: Array<{ id: ThemeId; zh: string; en: string }> = [
  { id: 'silver', zh: '银白', en: 'SILVER' },
  { id: 'frost', zh: '霜蓝', en: 'FROST' },
  { id: 'gold', zh: '曜金', en: 'GOLD' },
  { id: 'ember', zh: '余烬', en: 'EMBER' },
  { id: 'violet', zh: '星紫', en: 'VIOLET' },
  ...SHIP_THEME_IDS.map((id) => ({
    id: id as ThemeId,
    zh: SHIPBOARD_THEMES[id].zh,
    en: `${SHIPBOARD_THEMES[id].code} // ${SHIPBOARD_THEMES[id].en}`,
  })),
  { id: 'custom', zh: '自定义', en: 'CUSTOM' },
];

const SKIN_CARDS: Array<{ id: SkinId; zh: string; en: string; swatches: [string, string, string] }> = [
  { id: 'orbital', zh: '经典银白', en: 'ORBITAL // CLASSIC', swatches: ['#edf1f5', '#9bcfeb', '#ff6b57'] },
  { id: 'shipboard', zh: '舰载终端', en: 'SHIPBOARD // OPERATOR', swatches: ['#e8eff4', '#d65a63', '#77d3e1'] },
];

const COLOR_FIELDS: Array<{ key: keyof Palette; label: string; en: string }> = [
  { key: 'primary', label: '主色 · 银白', en: 'PRIMARY' },
  { key: 'accent', label: '强调色 · 辉光', en: 'ACCENT' },
  { key: 'alert', label: '告警色', en: 'ALERT' },
];

function ArchitectureGlyph({ id }: { id: ArchitectureId }) {
  return (
    <span class="arch-glyph" data-arch={id} aria-hidden="true">
      <i class="ag-hud" />
      <i class="ag-telemetry" />
      <i class="ag-processes" />
      <i class="ag-host" />
      <i class="ag-network" />
      <i class="ag-signals" />
      <i class="ag-media" />
    </span>
  );
}

export function AppearanceTab({ config, update }: { config: HudConfig; update: (fn: (draft: HudConfig) => void) => void }) {
  const a = config.appearance;
  const applyTheme = (id: ThemeId) => update((d) => {
    d.appearance.theme = id;
    if (id !== 'custom') d.appearance.colors = { ...PALETTES[id] };
    if (isShipThemeId(id)) d.appearance.skin = 'shipboard';
  });
  return (
    <div class="tab-stack">
      <Section title="界面皮肤" kicker="SURFACE SKIN / 2 FAMILIES" right={<span class="sec-note">与 WE 侧栏 `skin` 对应 · 与架构/配色正交</span>}>
        <div class="theme-grid skin-grid">
          {SKIN_CARDS.map((skin) => (
            <button
              type="button"
              key={skin.id}
              data-skin-choice={skin.id}
              class={`theme-card skin-card ${a.skin === skin.id ? 'is-active' : ''}`}
              onClick={() => update((d) => { d.appearance.skin = skin.id; })}
              aria-pressed={a.skin === skin.id}
            >
              <span class="theme-swatches">
                {skin.swatches.map((color) => <i style={{ background: color }} />)}
              </span>
              <span class="theme-name">{skin.zh}</span>
              <span class="theme-en">{skin.en}</span>
              {a.skin === skin.id ? <span class="theme-check">ACTIVE</span> : null}
            </button>
          ))}
        </div>
        <p class="sec-help">
          ORBITAL 是原始银白圆环皮肤；SHIPBOARD 是原创舰载操作终端皮肤——切角仪表板、舰系色识别带、真实状态灯与高对比控制条。下方 OXIDE / HARBOUR / DRIFT 三张配色卡会自动切换到 SHIPBOARD；经典配色也可以与 SHIPBOARD 混用。所有状态色保持绿=正常、琥珀=注意/不确定、红=严重告警。
        </p>
      </Section>

      <Section title="界面架构主题" kicker={`ARCHITECTURE / ${ARCHITECTURES.length} LAYOUTS`} right={<span class="sec-note">与 WE 侧栏 `layout_theme` 对应 · 结构不只是配色</span>}>
        <div class="arch-grid">
          {ARCHITECTURES.map((arch) => (
            <button
              type="button"
              key={arch.id}
              class={`arch-card ${a.architecture === arch.id ? 'is-active' : ''}`}
              onClick={() => update((d) => { d.appearance.architecture = arch.id; })}
              aria-pressed={a.architecture === arch.id}
              title={arch.descZh}
            >
              <ArchitectureGlyph id={arch.id} />
              <span class="arch-card-text">
                <span class="arch-name">{arch.code} {arch.zh}</span>
                <span class="arch-en">{arch.en}</span>
              </span>
              {a.architecture === arch.id ? <span class="arch-check">ACTIVE</span> : null}
            </button>
          ))}
        </div>
        <p class="sec-help">
          当前架构：{ARCHITECTURES.find((x) => x.id === a.architecture)?.zh ?? '轨道中枢'}。架构主题改变主舞台、六个面板与顶部/底部栏的整体排布；「11 纤维光场」还会启用专属纤维渲染、信号因果追踪与玻璃仪舱，其余架构保持原有绘制路径。配色、字体、动效与数据绑定全部独立保留。窄屏或矮窗口会回退到可读的堆叠布局。
        </p>
      </Section>

      <Section title="配色主题与色彩" kicker="COLOUR PALETTE / 3 SHIP SERIES" right={<span class="sec-note">与 WE 侧栏 `theme` + 自定义颜色属性对应</span>}>
        <div class="theme-grid">
          {THEME_CARDS.map((th) => {
            const palette = th.id === 'custom' ? a.colors : PALETTES[th.id];
            const ship = isShipThemeId(th.id) ? SHIPBOARD_THEMES[th.id] : null;
            return (
              <button
                type="button"
                key={th.id}
                class={`theme-card ${a.theme === th.id ? 'is-active' : ''}`}
                onClick={() => applyTheme(th.id)}
                aria-pressed={a.theme === th.id}
              >
                <span class={`theme-swatches ${ship ? 'is-ship' : ''}`}>
                  {ship ? (
                    <>
                      <i style={{ background: ship.tokens.identityBright }} />
                      <i style={{ background: ship.tokens.instrument }} />
                      <i style={{ background: ship.tokens.ok }} />
                      <i style={{ background: ship.tokens.critical }} />
                    </>
                  ) : (
                    <>
                      <i style={{ background: palette.primary }} />
                      <i style={{ background: palette.accent }} />
                      <i style={{ background: palette.alert }} />
                    </>
                  )}
                </span>
                <span class="theme-name">{th.zh}</span>
                <span class="theme-en">{th.en}</span>
                {a.theme === th.id ? <span class="theme-check">ACTIVE</span> : null}
              </button>
            );
          })}
        </div>
        {a.theme === 'custom' ? (
          <div class="custom-colors">
            {COLOR_FIELDS.map((f) => (
              <label class="color-field" key={f.key}>
                <span class="color-label">{f.label}<em>{f.en}</em></span>
                <span class="color-input-wrap">
                  <input
                    type="color"
                    value={a.colors[f.key]}
                    onInput={(e) => {
                      const value = (e.currentTarget as HTMLInputElement).value;
                      update((d) => { d.appearance.colors[f.key] = value.toLowerCase(); });
                    }}
                  />
                  <code>{a.colors[f.key].toUpperCase()}</code>
                </span>
              </label>
            ))}
          </div>
        ) : (
          <div class="hint-row">
            <span>当前配色色板：{a.colors.primary.toUpperCase()} / {a.colors.accent.toUpperCase()} / {a.colors.alert.toUpperCase()}</span>
            <button
              type="button"
              class="link-btn"
              onClick={() => update((d) => { d.appearance.theme = 'custom'; })}
            >
              以此色板创建自定义 →
            </button>
          </div>
        )}
        <p class="sec-help">
          舰系配色：OXIDE 绛红舰系 / HARBOUR 冷蓝旗舰 / DRIFT 橙棕货船。点击任一舰系卡片会把皮肤切换为 SHIPBOARD；三套舰系的识别色只用于标题带、选中态与仪表，语义状态色保持一致。
        </p>
      </Section>

      <Section title="字体与界面缩放" kicker="TYPOGRAPHY">
        <div class="form-grid cols-3">
          <label class="ctl ctl-select">
            <span class="ctl-label">标题 / 数字字体<em>DISPLAY (LATIN)</em></span>
            <span class="select-wrap">
              <select
                value={a.fonts.display}
                onChange={(e) => {
                  const value = (e.currentTarget as HTMLSelectElement).value as HudConfig['appearance']['fonts']['display'];
                  update((d) => { d.appearance.fonts.display = value; });
                }}
              >
                <option value="Rajdhani">Rajdhani · 窄体机甲</option>
                <option value="Orbitron">Orbitron · 几何宽体</option>
              </select>
              <span class="select-caret">▾</span>
            </span>
          </label>
          <label class="ctl ctl-select">
            <span class="ctl-label">等宽 / 微标签字体<em>MONO (LATIN)</em></span>
            <span class="select-wrap">
              <select
                value={a.fonts.mono}
                onChange={(e) => {
                  const value = (e.currentTarget as HTMLSelectElement).value as HudConfig['appearance']['fonts']['mono'];
                  update((d) => { d.appearance.fonts.mono = value; });
                }}
              >
                <option value="JetBrains Mono">JetBrains Mono</option>
                <option value="Share Tech Mono">Share Tech Mono</option>
              </select>
              <span class="select-caret">▾</span>
            </span>
          </label>
          <SliderField
            label="界面 / 字体缩放"
            hint="SCALE"
            value={a.fonts.scale}
            min={0.8}
            max={1.25}
            step={0.05}
            unit="×"
            onChange={(v) => update((d) => { d.appearance.fonts.scale = v; })}
          />
        </div>
        <p class="sec-help">中文字符自动回退到系统字体（Microsoft YaHei UI / PingFang SC / Noto Sans SC）；四套拉丁字体已随壁纸离线打包。</p>
      </Section>

      <Section title="圆环、槽位与动效" kicker="RING / MOTION">
        <div class="form-grid cols-3">
          <SliderField label="槽位数量" hint="SLOTS" value={a.ring.slotCount} min={12} max={64} step={1} unit="个" onChange={(v) => update((d) => { d.appearance.ring.slotCount = Math.round(v); })} />
          <SliderField label="圆环直径" hint="SCALE" value={a.ring.scale} min={0.75} max={1.08} step={0.01} unit="×" onChange={(v) => update((d) => { d.appearance.ring.scale = v; })} />
          <SliderField label="旋转速度" hint="ROTATION" value={a.ring.rotationSpeed} min={0} max={2.5} step={0.05} unit="°/s" onChange={(v) => update((d) => { d.appearance.ring.rotationSpeed = v; })} />
          <SliderField label="水平偏心" hint="OFFSET X" value={a.ring.offsetX} min={-0.12} max={0.12} step={0.01} onChange={(v) => update((d) => { d.appearance.ring.offsetX = v; })} />
          <SliderField label="垂直偏心" hint="OFFSET Y" value={a.ring.offsetY} min={-0.12} max={0.12} step={0.01} onChange={(v) => update((d) => { d.appearance.ring.offsetY = v; })} />
          <div class="ctl ctl-segmented">
            <span class="ctl-label">旋转方向<em>DIRECTION</em></span>
            <div class="seg">
              <button type="button" class={a.ring.rotationDirection === 'ccw' ? 'is-active' : ''} onClick={() => update((d) => { d.appearance.ring.rotationDirection = 'ccw'; })}>逆时针 CCW</button>
              <button type="button" class={a.ring.rotationDirection === 'cw' ? 'is-active' : ''} onClick={() => update((d) => { d.appearance.ring.rotationDirection = 'cw'; })}>顺时针 CW</button>
            </div>
          </div>
          <SliderField label="条形码矩阵密度" hint="BARS" value={a.ring.matrixDensity} min={0.6} max={2.2} step={0.1} unit="×" onChange={(v) => update((d) => { d.appearance.ring.matrixDensity = v; })} />
          <SliderField label="内环光丝密度" hint="FILAMENTS" value={a.ring.filamentDensity} min={0.25} max={2} step={0.05} unit="×" onChange={(v) => update((d) => { d.appearance.ring.filamentDensity = v; })} />
          <SliderField label="音频律动强度" hint="AUDIO" value={a.motion.audioReactivity} min={0} max={2} step={0.05} unit="×" onChange={(v) => update((d) => { d.appearance.motion.audioReactivity = v; })} />
        </div>
        <div class="form-grid cols-3 top-gap">
          <ToggleField label="显示槽位标签" hint="SLOT LABELS" checked={a.ring.showLabels} onChange={(v) => update((d) => { d.appearance.ring.showLabels = v; })} />
          <div class="ctl ctl-segmented">
            <span class="ctl-label">动态强度<em>MOTION</em></span>
            <div class="seg">
              {[['full', '全动态'], ['calm', '克制'], ['static', '静态省电']].map(([v, l]) => (
                <button type="button" key={v} class={a.motion.level === v ? 'is-active' : ''} onClick={() => update((d) => { d.appearance.motion.level = v as HudConfig['appearance']['motion']['level']; })}>{l}</button>
              ))}
            </div>
          </div>
          <div class="ctl ctl-segmented">
            <span class="ctl-label">性能档位<em>PERFORMANCE TIER</em></span>
            <div class="seg">
              {[['quality', '画质'], ['balanced', '均衡'], ['eco', '节能']].map(([v, l]) => (
                <button type="button" key={v} class={a.motion.performanceTier === v ? 'is-active' : ''} onClick={() => update((d) => { d.appearance.motion.performanceTier = v as HudConfig['appearance']['motion']['performanceTier']; })}>{l}</button>
              ))}
            </div>
          </div>
        </div>
        <p class="sec-help">性能档位在 Wallpaper Engine 用户 FPS 上限的基础上再做封顶：画质跟随 WE 帧率，均衡 ≤ 60 FPS，节能 ≤ 30 FPS。静态模式仅在数据变化或告警时重绘。</p>
      </Section>

      <Section title="材质质感" kicker="MATERIAL">
        <div class="form-grid cols-3">
          <SliderField label="扫描线" hint="SCANLINES" value={a.material.scanlines} min={0} max={1} step={0.05} onChange={(v) => update((d) => { d.appearance.material.scanlines = v; })} />
          <SliderField label="胶片颗粒" hint="GRAIN" value={a.material.grain} min={0} max={1} step={0.05} onChange={(v) => update((d) => { d.appearance.material.grain = v; })} />
          <SliderField label="暗角" hint="VIGNETTE" value={a.material.vignette} min={0} max={1} step={0.05} onChange={(v) => update((d) => { d.appearance.material.vignette = v; })} />
          <SliderField label="面板磨砂（半透明）" hint="FROST / TRANSLUCENCY" value={a.material.frost} min={0} max={1} step={0.05} onChange={(v) => update((d) => { d.appearance.material.frost = v; })} />
        </div>
      </Section>

      <Section title="显示模块开关" kicker="MODULES">
        <div class="toggle-grid">
          <ToggleField label="左栏" hint="遥测 / 进程 / 宿主" checked={a.modules.leftRail} onChange={(v) => update((d) => { d.appearance.modules.leftRail = v; })} />
          <ToggleField label="热进程排行" checked={a.modules.processes} onChange={(v) => update((d) => { d.appearance.modules.processes = v; })} />
          <ToggleField label="右栏" hint="网络 / 信号 / 媒体" checked={a.modules.rightRail} onChange={(v) => update((d) => { d.appearance.modules.rightRail = v; })} />
          <ToggleField label="网络流量" checked={a.modules.network} onChange={(v) => update((d) => { d.appearance.modules.network = v; })} />
          <ToggleField label="信号流" checked={a.modules.events} onChange={(v) => update((d) => { d.appearance.modules.events = v; })} />
          <ToggleField label="媒体链路" checked={a.modules.media} onChange={(v) => update((d) => { d.appearance.modules.media = v; })} />
          <ToggleField label="核心时钟" checked={a.modules.clock} onChange={(v) => update((d) => { d.appearance.modules.clock = v; })} />
          <ToggleField label="底部状态条" checked={a.modules.footer} onChange={(v) => update((d) => { d.appearance.modules.footer = v; })} />
        </div>
      </Section>
    </div>
  );
}

export { THEME_IDS };
