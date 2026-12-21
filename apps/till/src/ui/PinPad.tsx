import { useState } from 'react';
import { Keypad } from './Keypad';

const PIN_KEYS: string[][] = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['C', '0', '⌫'],
];

export interface PinPadProps {
  /** Number of digits, 4 to 6. */
  length: number;
  onSubmit: (pin: string) => void;
  label?: string;
}

export function PinPad({ length, onSubmit, label = 'PIN' }: PinPadProps): React.ReactElement {
  const [pin, setPin] = useState('');

  function onKey(k: string): void {
    if (k === 'C') setPin('');
    else if (k === '⌫') setPin((p) => p.slice(0, -1));
    else if (/^[0-9]$/.test(k)) {
      const next = pin + k;
      if (next.length > length) return;
      if (next.length === length) {
        setPin('');
        onSubmit(next);
      } else setPin(next);
    }
  }

  return (
    <div className="dl-pinpad">
      <div className="dl-pin-dots" aria-hidden="true">
        {Array.from({ length }, (_, i) => (
          <span key={i} className={`dl-pin-dot${i < pin.length ? ' dl-pin-dot--on' : ''}`} />
        ))}
      </div>
      <p role="status" className="dl-pin-status">
        {pin.length} of {length} digits
      </p>
      <Keypad onKey={onKey} keys={PIN_KEYS} label={label} />
    </div>
  );
}
