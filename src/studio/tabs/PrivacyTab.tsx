import { resolveEventDisplay, isAppBlacklisted } from '../../shared/privacy';
import type { BucketKey, HudConfig, PrivacyConfig } from '../../shared/types';
import { ChipInput, Section, Segmented, ToggleField } from '../controls';
import { Icon } from '../../ui/Icon';

const SAMPLE: Array<{ bucket: BucketKey; app: string; title: string; body: string }> = [
  { bucket: 'mail', app: 'Outlook', title: '财务部 · 周度报表已送达', body: '请查收本周预算执行表，抄送 lin.yu@example.com，联系电话 13800138000。' },
  { bucket: 'im', app: '微信', title: '设计评审群 · 3 条新消息', body: 'Mira：新版圆环稿已上传，验证码 8842 请勿外泄。' },
  { bucket: 'clipboard', app: '剪贴板', title: '已复制到剪贴板', body: '[URL] https://example.com/secret/abc?token=sk_live_1234567890abcdef' },
];

export function PrivacyTab({ config, update }: { config: HudConfig; update: (fn: (draft: HudConfig) => void) => void }) {
  const p = config.privacy;
  const set = <K extends keyof PrivacyConfig>(key: K, value: PrivacyConfig[K]) =>
    update((d) => { (d.privacy as PrivacyConfig)[key] = value; });
  return (
    <div class="tab-stack">
      <Section title="通知与剪贴板脱敏" kicker="MASKING POLICY" right={<span class="sec-note">与 WE 侧栏隐私分组对应</span>}>
        <div class="ctl ctl-segmented">
          <span class="ctl-label">通知脱敏级别<em>MASK MODE</em></span>
          <div class="seg seg-wide">
            {[
              ['partial', '智能脱敏', '截断 + 模式替换'],
              ['full', '完整内容', '原始文本（合成 / 伴侣数据）'],
              ['masked', '完全隐藏', '仅显示来源与占位'],
            ].map(([v, l, desc]) => (
              <button
                key={v}
                type="button"
                class={p.maskNotifications === v ? 'is-active' : ''}
                onClick={() => set('maskNotifications', v as PrivacyConfig['maskNotifications'])}
              >
                <b>{l}</b><em>{desc}</em>
              </button>
            ))}
          </div>
        </div>
        <div class="toggle-grid top-gap">
          <ToggleField label="剪贴板摘要脱敏" hint="CLIPBOARD MASK" checked={p.maskClipboard} onChange={(v) => set('maskClipboard', v)} />
          <ToggleField label="隐藏主机名 / 账号 / IP" hint="ACCOUNT MASK" checked={p.maskAccount} onChange={(v) => set('maskAccount', v)} />
          <ToggleField label="敏感条目模糊显示" hint="BLUR SENSITIVE" checked={p.blurSensitive} onChange={(v) => set('blurSensitive', v)} />
        </div>
        <p class="sec-help">剪贴板与主机字段即使选择“完整内容”也会保持脱敏；主机名、IP 与账户名仅在本机显示，隐藏开关默认开启。</p>
      </Section>

      <Section title="应用黑名单与关键词打码" kicker="BLACKLIST / REDACTION">
        <div class="form-grid cols-2">
          <ChipInput
            label="应用黑名单（命中即丢弃，不进入 Ring Buffer）"
            hint="EXACT OR PREFIX*"
            values={p.blacklistApps}
            onChange={(vals) => set('blacklistApps', vals.slice(0, 64))}
            placeholder="例如 1Password、微信、Outlook…"
          />
          <ChipInput
            label="始终打码的关键词"
            hint="REDACT KEYWORDS"
            values={p.redactKeywords}
            onChange={(vals) => set('redactKeywords', vals.slice(0, 64))}
            placeholder="例如 项目代号、预算、验证码…"
          />
        </div>
        <div class="inline-note">
          <Icon name="shield" size={14} />
          <span>黑名单支持末尾 <code>*</code> 前缀匹配（例如 <code>WeChat*</code>）。黑名单在事件进入环形缓冲前执行；修改黑名单会立即清除已缓存的对应事件。</span>
        </div>
      </Section>

      <Section title="脱敏效果预览" kicker="LIVE PREVIEW" right={<span class="sec-note">模拟样本，实时反映规则</span>}>
        <div class="privacy-preview">
          {SAMPLE.map((raw, i) => {
            const blocked = isAppBlacklisted(raw.app, p.blacklistApps);
            const shown = resolveEventDisplay(raw, p, { stealth: false, lang: 'zh' });
            return (
              <div class={`pv-row ${blocked ? 'is-blocked' : ''}`} key={i}>
                <div class="pv-head">
                  <span class="pv-app">{raw.app}</span>
                  <span class="pv-bucket">{raw.bucket.toUpperCase()}</span>
                  {blocked ? <span class="pv-tag is-danger">已拦截 · BLOCKED</span> : shown.hidden ? <span class="pv-tag">已隐藏</span> : shown.masked ? <span class="pv-tag is-ok">已脱敏</span> : <span class="pv-tag">原样显示</span>}
                </div>
                {blocked ? (
                  <div class="pv-blocked">该应用在导入管线前被丢弃，不占用环形缓冲，也不会显示在信息流中。</div>
                ) : (
                  <div class="pv-cols">
                    <div class="pv-col">
                      <span class="pv-k">原始</span>
                      <b>{raw.title}</b>
                      <p>{raw.body}</p>
                    </div>
                    <div class="pv-arrow">→</div>
                    <div class="pv-col is-after">
                      <span class="pv-k">展示 / 复制</span>
                      <b>{shown.title}</b>
                      <p>{shown.body}</p>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <p class="sec-help">运行时的“隐蔽模式”（点击圆环核心或顶栏 STEALTH）会临时把所有消息类内容强制隐藏；以上预览对应正常模式。</p>
      </Section>
    </div>
  );
}
