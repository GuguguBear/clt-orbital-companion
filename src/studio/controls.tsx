import { useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Icon, type IconName } from '../ui/Icon';

export function Section({
  title,
  kicker,
  children,
  right,
  class: cls,
}: {
  title: string;
  kicker?: string;
  children: ComponentChildren;
  right?: ComponentChildren;
  class?: string;
}) {
  return (
    <section class={`st-section ${cls ?? ''}`}>
      <header class="st-sec-head">
        <div class="st-sec-titles">
          <h3>{title}</h3>
          {kicker ? <span>{kicker}</span> : null}
        </div>
        {right ? <div class="st-sec-right">{right}</div> : null}
      </header>
      {children}
    </section>
  );
}

export function SliderField({
  label,
  hint,
  value,
  min,
  max,
  step,
  unit = '',
  onChange,
  disabled = false,
}: {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  const decimals = step < 0.01 ? 3 : step < 1 ? 2 : 0;
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  const display = step < 1 ? Number(value.toFixed(decimals)).toString() : String(Math.round(value));
  return (
    <label class={`ctl ctl-slider ${disabled ? 'is-disabled' : ''}`}>
      <span class="ctl-head">
        <span class="ctl-label">{label}{hint ? <em>{hint}</em> : null}</span>
        <span class="ctl-readout">
          <input
            type="number"
            class="ctl-num"
            value={display}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            onChange={(e) => {
              const next = Number((e.currentTarget as HTMLInputElement).value);
              if (Number.isFinite(next)) onChange(clamp(next));
            }}
          />
          {unit ? <i>{unit}</i> : null}
        </span>
      </span>
      <span class="ctl-range-wrap">
        <span class="ctl-min">{min}</span>
        <input
          type="range"
          class="ctl-range"
          value={value}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          onInput={(e) => onChange(Number((e.currentTarget as HTMLInputElement).value))}
        />
        <span class="ctl-max">{max}</span>
      </span>
    </label>
  );
}

export function ToggleField({
  label,
  hint,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div class={`ctl ctl-toggle ${disabled ? 'is-disabled' : ''}`}>
      <span class="ctl-label">{label}{hint ? <em>{hint}</em> : null}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        class={`switch ${checked ? 'is-on' : ''}`}
        onClick={() => onChange(!checked)}
      >
        <span class="switch-knob" />
        <b>{checked ? 'ON' : 'OFF'}</b>
      </button>
    </div>
  );
}

export interface SelectOption {
  value: string;
  label: string;
}

export function SelectField({
  label,
  hint,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  hint?: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label class={`ctl ctl-select ${disabled ? 'is-disabled' : ''}`}>
      <span class="ctl-label">{label}{hint ? <em>{hint}</em> : null}</span>
      <span class="select-wrap">
        <select value={value} disabled={disabled} onChange={(e) => onChange((e.currentTarget as HTMLSelectElement).value)}>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <Icon name="chevronDown" size={13} />
      </span>
    </label>
  );
}

export function TextField({
  label,
  hint,
  value,
  placeholder,
  onChange,
  mono = false,
  maxLength,
  disabled = false,
}: {
  label: string;
  hint?: string;
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
  mono?: boolean;
  maxLength?: number;
  disabled?: boolean;
}) {
  return (
    <label class={`ctl ctl-text ${mono ? 'is-mono' : ''} ${disabled ? 'is-disabled' : ''}`}>
      <span class="ctl-label">{label}{hint ? <em>{hint}</em> : null}</span>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        disabled={disabled}
        spellcheck={false}
        autocomplete="off"
        onInput={(e) => onChange((e.currentTarget as HTMLInputElement).value)}
      />
    </label>
  );
}

export function Segmented({
  label,
  value,
  options,
  onChange,
}: {
  label?: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  return (
    <div class="ctl ctl-segmented">
      {label ? <span class="ctl-label">{label}</span> : null}
      <div class="seg" role="group" aria-label={label}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            class={value === o.value ? 'is-active' : ''}
            aria-pressed={value === o.value}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ChipInput({
  label,
  hint,
  values,
  onChange,
  placeholder,
}: {
  label: string;
  hint?: string;
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
}) {
  const [text, setText] = useState('');
  const commit = () => {
    const parts = text.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return;
    const next = Array.from(new Set([...values, ...parts])).slice(0, 48);
    onChange(next);
    setText('');
  };
  return (
    <div class="ctl ctl-chips">
      <span class="ctl-label">{label}{hint ? <em>{hint}</em> : null}</span>
      <div class="chip-box">
        {values.map((v) => (
          <span class="chip" key={v}>
            <span>{v}</span>
            <button type="button" aria-label={`移除 ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
              <Icon name="x" size={11} />
            </button>
          </span>
        ))}
        <input
          type="text"
          value={text}
          placeholder={placeholder ?? '输入后回车添加…'}
          spellcheck={false}
          onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Backspace' && !text && values.length) {
              onChange(values.slice(0, -1));
            }
          }}
          onBlur={commit}
        />
        <button type="button" class="chip-add" onClick={commit} disabled={!text.trim()}>
          <Icon name="plus" size={12} /> 添加
        </button>
      </div>
    </div>
  );
}

export function ActionButton({
  children,
  icon,
  onClick,
  tone = 'default',
  disabled = false,
  title,
  class: cls,
}: {
  children: ComponentChildren;
  icon?: IconName;
  onClick: () => void;
  tone?: 'default' | 'accent' | 'ghost' | 'danger';
  disabled?: boolean;
  title?: string;
  class?: string;
}) {
  return (
    <button type="button" class={`st-btn tone-${tone} ${cls ?? ''}`} onClick={onClick} disabled={disabled} title={title}>
      {icon ? <Icon name={icon} size={14} /> : null}
      <span>{children}</span>
    </button>
  );
}

export function TogglePill({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button type="button" class={`st-pill ${checked ? 'is-on' : ''}`} aria-pressed={checked} onClick={() => onChange(!checked)}>
      <i />
      {label}
    </button>
  );
}
