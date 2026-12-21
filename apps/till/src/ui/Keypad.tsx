import { useEffect, useRef } from 'react';
import type { KeyboardEvent } from 'react';

export const DEFAULT_KEYS: string[][] = [
  ['7', '8', '9'],
  ['4', '5', '6'],
  ['1', '2', '3'],
  ['0', '00', '.'],
  ['⌫', 'C', 'Enter'],
];

const LABELS: Record<string, string> = { '⌫': 'Backspace', C: 'Clear' };

export interface KeypadProps {
  onKey: (key: string) => void;
  keys?: string[][];
  label?: string;
  /** Focus the pad on mount so digits can be typed straight away. */
  autoFocus?: boolean;
}

/** Map a physical key to a keypad key, or null if the pad has no such key. */
function physicalToKey(e: KeyboardEvent, all: Set<string>): string | null {
  let k: string | null = null;
  if (/^[0-9]$/.test(e.key) || e.key === '.') k = e.key;
  else if (e.key === 'Backspace') k = '⌫';
  else if (e.key === 'Delete' || e.key === 'Escape') k = 'C';
  else if (e.key === 'Enter') k = 'Enter';
  return k !== null && all.has(k) ? k : null;
}

export function Keypad({
  onKey,
  keys = DEFAULT_KEYS,
  label = 'Keypad',
  autoFocus = false,
}: KeypadProps): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  const all = new Set(keys.flat());
  const cols = Math.max(...keys.map((r) => r.length));

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>): void {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // A focused key button handles Enter/Space itself via click; don't double-fire.
    if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'BUTTON') return;
    const k = physicalToKey(e, all);
    if (k === null) return;
    e.preventDefault();
    onKey(k);
  }

  return (
    <div
      ref={ref}
      role="group"
      aria-label={label}
      tabIndex={0}
      className="dl-keypad"
      style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}
      onKeyDown={handleKeyDown}
    >
      {keys.flat().map((k) => (
        <button
          key={k}
          type="button"
          tabIndex={-1}
          className={`dl-key${k === 'Enter' ? ' dl-key--enter' : ''}`}
          aria-label={LABELS[k]}
          onClick={() => onKey(k)}
        >
          {k}
        </button>
      ))}
    </div>
  );
}
