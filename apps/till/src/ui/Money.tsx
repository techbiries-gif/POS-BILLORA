import { formatPesos } from '../core';
import type { Centavos } from '../core';

export interface MoneyProps {
  value: Centavos;
  className?: string;
}

export function Money({ value, className }: MoneyProps): React.ReactElement {
  return (
    <span className={['dl-money', className].filter(Boolean).join(' ')}>
      {formatPesos(value, { peso: true })}
    </span>
  );
}
