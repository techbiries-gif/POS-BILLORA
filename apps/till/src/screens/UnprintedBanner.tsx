import { useEffect, useState } from 'react';
import { tillDb } from '../db/instance';
import { useTillState } from '../db/journal';
import { printEvent, type PrintOptions } from '../print/printer';
import { findUnprinted, type UnprintedSale } from '../sale/unprinted';
import type { JournalEvent, UserId } from '../core';
import { Button } from '../ui/Button';
import './payment.css';

export interface UnprintedBannerProps {
  actorId: UserId;
  /** Test seam; defaults to the app-wide printer. */
  print?: (e: JournalEvent, opts?: PrintOptions) => Promise<unknown>;
  /** Test seam; defaults to the shared Dexie journal. */
  load?: () => Promise<JournalEvent[]>;
}

const defaultLoad = (): Promise<JournalEvent[]> =>
  tillDb().journal.where('type').anyOf('sale.completed', 'print.result').sortBy('seq');

/**
 * Review Focus 1: a sale that is journaled but not printed (crash, queue, printer fault) is listed here with
 * "Print now". Printing never re-rings the sale — it prints the stored invoice (or a REPRINT if a copy may exist).
 */
export function UnprintedBanner({
  actorId,
  print,
  load,
}: UnprintedBannerProps): React.ReactElement | null {
  const { lastSeq } = useTillState();
  const [items, setItems] = useState<UnprintedSale[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (load ?? defaultLoad)().then((rows) => {
      if (live) setItems(findUnprinted(rows));
    });
    return () => {
      live = false;
    };
  }, [lastSeq, load]);

  if (items.length === 0) return null;
  const run = print ?? printEvent;
  const printNow = async (u: UnprintedSale): Promise<void> => {
    setBusy(u.event.eventId);
    try {
      await run(u.event, { reprint: u.reprint, actorId });
    } catch {
      // The printer surfaces its own prompts; the sale stays listed until a print.result of "printed".
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="unprinted-list" role="region" aria-label="Unprinted invoices">
      {items.map((u) => (
        <div key={u.event.eventId} className="unprinted" role="alert">
          <span>Invoice {u.documentNo} saved — not printed.</span>
          <Button
            variant="primary"
            disabled={busy === u.event.eventId}
            onClick={() => void printNow(u)}
          >
            Print now
          </Button>
        </div>
      ))}
    </div>
  );
}
