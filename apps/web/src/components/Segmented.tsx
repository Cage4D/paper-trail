import type { ReactNode } from 'react';

/**
 * A row of mutually exclusive choices drawn as one bordered control: every option reads as a button,
 * the chosen one is highlighted (and aria-pressed). Used for "Start from a centre's copy" (beat 6) and
 * the audit page's centre filter.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  busy,
}: {
  label: string;
  options: { id: T; label: ReactNode }[];
  value: T;
  onChange: (id: T) => void;
  /** the option whose action is in flight (spinner cursor, ignores clicks) */
  busy?: T;
}) {
  return (
    <div className="pt-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          className="pt-seg__opt"
          aria-pressed={value === o.id}
          aria-busy={busy === o.id || undefined}
          onClick={() => busy === undefined && onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
