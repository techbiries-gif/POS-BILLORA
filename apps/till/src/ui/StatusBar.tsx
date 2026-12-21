import './statusBar.css';

export interface StatusBarProps {
  hub: 'online' | 'standalone';
  /** Events in the outbox not yet confirmed by the hub. */
  waiting: number;
  printPath: 'hub' | 'helper' | 'none';
  clockSkewMs?: number | null;
}

const CLOCK_WARN_MS = 5 * 60_000;

const PRINT_TEXT: Record<StatusBarProps['printPath'], string> = {
  hub: 'Printing via hub',
  helper: 'Printing via print helper',
  none: 'No printer — receipts queued',
};

export function hubText(hub: StatusBarProps['hub'], waiting: number): string {
  if (hub === 'standalone') return `Standalone — selling offline, ${waiting} waiting to sync`;
  return waiting > 0 ? `Hub connected — ${waiting} waiting to sync` : 'Hub connected';
}

export function StatusBar({
  hub,
  waiting,
  printPath,
  clockSkewMs,
}: StatusBarProps): React.ReactElement {
  const skew = clockSkewMs ?? 0;
  const skewWarn = Math.abs(skew) > CLOCK_WARN_MS;
  const minutes = Math.ceil(Math.abs(skew) / 60_000);
  return (
    <div className={`dl-statusbar dl-statusbar--${hub}`} role="status" aria-live="polite">
      <span className="dl-statusbar__item">
        <span className="dl-statusbar__dot" aria-hidden="true" />
        <span>{hubText(hub, waiting)}</span>
      </span>
      <span className="dl-statusbar__item">{PRINT_TEXT[printPath]}</span>
      {skewWarn ? (
        <span className="dl-statusbar__warn">{`Device clock is off by ${minutes} min — check the time`}</span>
      ) : null}
    </div>
  );
}
