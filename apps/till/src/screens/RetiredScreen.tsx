import { useEffect, useState } from 'react';
import { liveQuery } from 'dexie';
import { tillDb } from '../db/instance';
import './pairing.css';

export const RETIRED_FINISHING_TEXT = 'Finishing — sending the last records to the hub';
export const RETIRED_DONE_TEXT = 'This till has been retired. All its sales have been sent.';

/**
 * Full-screen block once the journal holds `till.retired`. Nothing else is reachable. It says "Finishing"
 * until the hub has acknowledged every record (the outbox is empty), then the final message.
 */
export function RetiredScreen(): React.ReactElement {
  const [waiting, setWaiting] = useState<number | null>(null);
  useEffect(() => {
    const sub = liveQuery(() => tillDb().outbox.count()).subscribe({
      next: setWaiting,
      error: () => undefined,
    });
    return () => sub.unsubscribe();
  }, []);
  const done = waiting === 0;
  return (
    <div className="pairing">
      <div className="pairing__card" role="status">
        <h1 className="pairing__title">{done ? RETIRED_DONE_TEXT : RETIRED_FINISHING_TEXT}</h1>
      </div>
    </div>
  );
}
