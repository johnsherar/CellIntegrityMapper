import type { ComponentChildren, JSX } from 'preact';
import { useState } from 'preact/hooks';

const PATHS: Record<string, string> = {
  locate:
    'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm9 3h-2.07A7 7 0 0 0 13 5.07V3h-2v2.07A7 7 0 0 0 5.07 11H3v2h2.07A7 7 0 0 0 11 18.93V21h2v-2.07A7 7 0 0 0 18.93 13H21v-2Zm-9 6a5 5 0 1 1 0-10 5 5 0 0 1 0 10Z',
  search: 'M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l5 4.99L20.49 19l-4.99-5Zm-6 0a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9Z',
  compass:
    'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16Zm-5.5-2.5 7.51-3.49L17.5 6.5 9.99 9.99 6.5 17.5Zm5.5-6.6a1.1 1.1 0 1 1 0 2.2 1.1 1.1 0 0 1 0-2.2Z',
  close: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41Z',
  menu: 'M3 18h18v-2H3v2Zm0-5h18v-2H3v2Zm0-7v2h18V6H3Z',
  tower:
    'M12 9a2 2 0 0 0-1 3.73L7 22h2l.88-2h4.24l.88 2h2l-4-9.27A2 2 0 0 0 12 9Zm-1.24 9L12 15.18 13.24 18h-2.48ZM7.05 5.05l1.41 1.41a5 5 0 0 0 0 7.08l-1.41 1.41a7 7 0 0 1 0-9.9Zm9.9 0a7 7 0 0 1 0 9.9l-1.41-1.41a5 5 0 0 0 0-7.08l1.41-1.41ZM4.22 2.22l1.42 1.42a9 9 0 0 0 0 12.72l-1.42 1.42a11 11 0 0 1 0-15.56Zm15.56 0a11 11 0 0 1 0 15.56l-1.42-1.42a9 9 0 0 0 0-12.72l1.42-1.42Z',
  download: 'M5 20h14v-2H5v2Zm14-9h-4V3H9v8H5l7 7 7-7Z',
  trash: 'M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z',
  pin: 'M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7Zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z',
  upload: 'M9 16h6v-6h4l-7-7-7 7h4v6Zm-4 2h14v2H5v-2Z',
  refresh:
    'M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.75 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35Z',
  move: 'M10 9h4V6h3l-5-5-5 5h3v3Zm-1 1H6V7l-5 5 5 5v-3h3v-4Zm14 2-5-5v3h-3v4h3v3l5-5Zm-9 3h-4v3H7l5 5 5-5h-3v-3Z',
  chevron: 'M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41Z',
  back: 'M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2Z',
  star: 'M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21 12 17.27Z',
  radar:
    'M12 2a10 10 0 1 0 10 10h-2a8 8 0 1 1-8-8V2Zm0 4a6 6 0 1 0 6 6h-2a4 4 0 1 1-4-4V6Zm0 4a2 2 0 1 0 2 2l7.07-7.07-1.41-1.41L12.7 10.1A2 2 0 0 0 12 10Z',
  sound: 'M3 9v6h4l5 5V4L7 9H3Zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05A4.47 4.47 0 0 0 16.5 12ZM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06A9 9 0 0 0 14 3.23Z',
  mute: 'M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63Zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12a9 9 0 0 0-7-8.77v2.06A7 7 0 0 1 19 12ZM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3ZM12 4 9.91 6.09 12 8.18V4Z',
};

export function Icon({ name, size = 20, title }: { name: keyof typeof PATHS | string; size?: number; title?: string }) {
  return (
    <svg class="icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden={title ? undefined : 'true'} role={title ? 'img' : undefined}>
      {title && <title>{title}</title>}
      <path d={PATHS[name] ?? ''} fill="currentColor" />
    </svg>
  );
}

export function Section(props: {
  title: string;
  badge?: ComponentChildren;
  defaultOpen?: boolean;
  children: ComponentChildren;
  id?: string;
}) {
  const [open, setOpen] = useState(props.defaultOpen ?? true);
  return (
    <section class={`section ${open ? 'open' : ''}`} id={props.id}>
      <button type="button" class="section-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{props.title}</span>
        {props.badge}
        <Icon name="chevron" size={18} />
      </button>
      {open && <div class="section-body">{props.children}</div>}
    </section>
  );
}

export function Chip(props: {
  on: boolean;
  onClick: () => void;
  children: ComponentChildren;
  swatch?: string;
  count?: number;
  title?: string;
  dashed?: boolean;
  /** Off, but not crossed out: an option that is neither chosen nor excluded. */
  neutral?: boolean;
}) {
  return (
    <button
      type="button"
      class={`chip ${props.on ? 'on' : props.neutral ? 'neutral' : ''}`}
      aria-pressed={props.on}
      onClick={props.onClick}
      title={props.title}
    >
      {props.swatch && <i class={`sw ${props.dashed ? 'dashed' : ''}`} style={{ background: props.swatch }} />}
      <span>{props.children}</span>
      {props.count !== undefined && <span class="count">{props.count}</span>}
    </button>
  );
}

export function Segmented<T extends string>(props: {
  value: T;
  options: { value: T; label: string; title?: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div class="segmented" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          type="button"
          role="radio"
          aria-checked={props.value === o.value}
          class={props.value === o.value ? 'on' : ''}
          title={o.title}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Four signal bars; colour-free so it never competes with series colours. */
export function SignalBars({ bars, title }: { bars: number; title?: string }) {
  return (
    <span class="bars" role="img" aria-label={title ?? `${bars} of 4 bars`} title={title}>
      {[1, 2, 3, 4].map((b) => (
        <i class={b <= bars ? 'on' : ''} style={{ height: `${b * 25}%` }} />
      ))}
    </span>
  );
}

export function Field(props: { label: string; children: ComponentChildren; hint?: ComponentChildren }) {
  return (
    <label class="field">
      <span class="field-label">{props.label}</span>
      {props.children}
      {props.hint && <span class="hint">{props.hint}</span>}
    </label>
  );
}

export function NumberInput(props: {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (v: number) => void;
  suffix?: string;
} & Omit<JSX.HTMLAttributes<HTMLInputElement>, 'onChange' | 'value'>) {
  const { value, onChange, suffix, ...rest } = props;
  // What is being typed, until it is saved (Enter, the arrows or leaving the box). Other
  // updates re-render the panel meanwhile and must not put the saved value back.
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <span class="num-input">
      <input
        type="number"
        inputMode="decimal"
        {...rest}
        value={draft ?? value}
        onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
        onChange={(e) => {
          const raw = (e.target as HTMLInputElement).value;
          setDraft(null);
          if (raw.trim() !== '' && Number.isFinite(Number(raw))) onChange(Number(raw));
        }}
        onBlur={() => setDraft(null)}
      />
      {suffix && <span class="suffix">{suffix}</span>}
    </span>
  );
}
