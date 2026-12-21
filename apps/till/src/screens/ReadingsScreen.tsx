import { useState } from 'react';
import { useSession } from '../auth/session';
import {
  businessDateFor,
  printDocFor,
  type Invoice,
  type IsoTimestamp,
  type MasterDataSnapshot,
} from '../core';
import { useTillState } from '../db/journal';
import { printEvent } from '../print/printer';
import { ReadingSummary } from '../readings/ReadingSummary';
import {
  ReadingError,
  runXReadingFull,
  runZReadingFull,
  TRAINING_READING_MESSAGE,
  type XReadingResult,
  type ZReadingResult,
} from '../readings/readings';
import { useMasterData } from '../sync/masterData';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { ReceiptPreview } from '../ui/ReceiptPreview';
import './shift.css';
import './readings.css';

type Scope = 'day' | 'shift';

/**
 * Readings: X (any time, no reset) and Z (end of business day; Task 20 fills the Z card).
 * One card per reading kind; a result region below shows the last reading run.
 */
export function ReadingsScreen({
  onBack,
  onCloseShift,
}: {
  onBack: () => void;
  onCloseShift?: () => void;
}): React.ReactElement {
  const { user } = useSession();
  const { inTraining, openShiftId } = useTillState();
  const master = useMasterData();
  const [scope, setScope] = useState<Scope>('day');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<XReadingResult | null>(null);
  const [zResult, setZResult] = useState<ZReadingResult | null>(null);
  const [zError, setZError] = useState('');
  const [confirmZ, setConfirmZ] = useState(false);
  const { openBusinessDate } = useTillState();
  const zDate =
    openBusinessDate ??
    (master === null
      ? null
      : businessDateFor(new Date().toISOString() as IsoTimestamp, master.store.businessDayCutoff));
  const shiftOpen = openShiftId !== null;
  const zBlocked = inTraining || shiftOpen || zDate === null || busy;

  const runZ = async (): Promise<void> => {
    if (zBlocked || user === null || zDate === null) return;
    setConfirmZ(false);
    setBusy(true);
    setZError('');
    try {
      setResult(null);
      setZResult(await runZReadingFull(zDate, { actorId: user.id, printEvent }));
    } catch (err) {
      if (!(err instanceof ReadingError && err.code === 'CANCELLED')) {
        setZError(err instanceof Error ? err.message : "Couldn't run the Z reading");
      }
    } finally {
      setBusy(false);
    }
  };

  const runX = async (): Promise<void> => {
    if (busy || user === null || inTraining) return;
    setBusy(true);
    setError('');
    try {
      setZResult(null);
      setResult(
        await runXReadingFull(
          scope === 'shift' && openShiftId !== null ? { shiftId: openShiftId } : {},
          { actorId: user.id, printEvent },
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't run the X reading");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="readings">
      <div className="readings__head">
        <h1 className="shift__title">Readings</h1>
        <Button onClick={onBack}>Back</Button>
      </div>
      <div className="readings__cards">
        <section className="readings__card" aria-labelledby="x-reading-h">
          <h2 id="x-reading-h">X reading</h2>
          <p className="readings__note">Totals so far. Nothing is reset; run it any time.</p>
          {openShiftId !== null ? (
            <fieldset className="readings__scope">
              <legend className="shift__label">Scope</legend>
              <label>
                <input
                  type="radio"
                  name="x-scope"
                  checked={scope === 'day'}
                  onChange={() => setScope('day')}
                />
                Whole day so far
              </label>
              <label>
                <input
                  type="radio"
                  name="x-scope"
                  checked={scope === 'shift'}
                  onChange={() => setScope('shift')}
                />
                This shift
              </label>
            </fieldset>
          ) : (
            <p className="readings__note">Whole day so far</p>
          )}
          <Button
            variant="primary"
            size="xl"
            disabled={busy || inTraining}
            onClick={() => void runX()}
          >
            Print X reading
          </Button>
          {inTraining ? <p className="readings__note">{TRAINING_READING_MESSAGE}</p> : null}
          <p className="readings__error" role="alert">
            {error}
          </p>
        </section>
        <section className="readings__card" aria-labelledby="z-reading-h">
          <h2 id="z-reading-h">Z reading</h2>
          <p className="readings__note">
            Closes the business day: prints, resets the day totals and carries the grand total.
          </p>
          {zDate !== null ? (
            <p className="readings__note" data-testid="z-date">
              Close business day {zDate}
            </p>
          ) : null}
          {inTraining ? <p className="readings__note">{TRAINING_READING_MESSAGE}</p> : null}
          {shiftOpen && !inTraining ? (
            <>
              <p className="readings__note">Close the open shift first</p>
              {onCloseShift !== undefined ? (
                <Button onClick={onCloseShift}>Close shift</Button>
              ) : null}
            </>
          ) : null}
          <Button variant="danger" size="xl" disabled={zBlocked} onClick={() => setConfirmZ(true)}>
            Run Z reading
          </Button>
          <p className="readings__error" role="alert">
            {zError}
          </p>
        </section>
      </div>
      {confirmZ && zDate !== null ? (
        <Dialog title="Run the Z reading?" onClose={() => setConfirmZ(false)}>
          <p>This closes business day {zDate} for this till. It can&apos;t be undone.</p>
          <div className="readings__confirm">
            <Button onClick={() => setConfirmZ(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => void runZ()}>
              Close business day
            </Button>
          </div>
        </Dialog>
      ) : null}
      {zResult !== null ? <ZResult result={zResult} master={master} /> : null}
      {result !== null ? <XResult result={result} master={master} /> : null}
    </div>
  );
}

function XResult({
  result,
  master,
}: {
  result: XReadingResult;
  master: MasterDataSnapshot | null;
}): React.ReactElement {
  const doc =
    master === null
      ? null
      : printDocFor(
          result.event,
          { master, invoiceById: (): Invoice | undefined => undefined },
          { reprint: false },
        );
  return (
    <div className="readings__result" data-testid="x-result">
      <div className="readings__card">
        <h2>X reading printed</h2>
        <ReadingSummary reading={result.reading} master={master} title="X reading" />
      </div>
      {doc !== null ? (
        <ReceiptPreview doc={doc} width={master?.receiptPrinter?.width ?? 48} />
      ) : null}
    </div>
  );
}

function ZResult({
  result,
  master,
}: {
  result: ZReadingResult;
  master: MasterDataSnapshot | null;
}): React.ReactElement {
  const doc =
    master === null
      ? null
      : printDocFor(
          result.event,
          { master, invoiceById: (): Invoice | undefined => undefined },
          { reprint: false },
        );
  return (
    <div className="readings__result" data-testid="z-result">
      <div className="readings__card">
        <h2>Z reading printed</h2>
        <ReadingSummary reading={result.reading} master={master} title="Z reading" />
      </div>
      {doc !== null ? (
        <ReceiptPreview doc={doc} width={master?.receiptPrinter?.width ?? 48} />
      ) : null}
    </div>
  );
}
