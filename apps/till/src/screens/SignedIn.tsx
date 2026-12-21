import { useEffect, useState } from 'react';
import { session } from '../auth/session';
import type { StaffUser } from '../core';
import { useTillState } from '../db/journal';
import { cartStore, useCart } from '../sale/cartStore';
import { Button } from '../ui/Button';
import { RetiringBanner } from '../retire/RetiringBanner';
import { TrainingBanner } from '../ui/TrainingBanner';
import { endTraining, startTraining, TrainingError } from '../training/training';
import { PaymentScreen } from './PaymentScreen';
import { ReadingsScreen } from './ReadingsScreen';
import { SalesScreen } from './SalesScreen';
import { ShiftCloseScreen } from './ShiftCloseScreen';
import { ShiftOpenScreen } from './ShiftOpenScreen';
import { TransactionsScreen } from './TransactionsScreen';
import { UnprintedBanner } from './UnprintedBanner';
import { NoSaleDialog } from './NoSaleDialog';
import { VoidLineDialog } from './VoidLineDialog';

type View = 'sales' | 'pay' | 'transactions' | 'readings' | 'close-shift';

/** Everything after login: the shell header plus shift-open / sales / the screens reached from sales. */
export function SignedIn({ user }: { user: StaffUser }): React.ReactElement {
  const { openShiftId, inTraining } = useTillState();
  const [trainingError, setTrainingError] = useState('');
  const cart = useCart();
  const [view, setView] = useState<View>('sales');
  const [voidLineId, setVoidLineId] = useState<string | null>(null);
  const [noSaleOpen, setNoSaleOpen] = useState(false);
  const [noSaleDone, setNoSaleDone] = useState(false);
  useEffect(() => {
    void cartStore().load(); // resume an open bill after a reload
  }, []);
  const back = (): void => setView('sales');
  const billEmpty = cart === null || cart.cart.lines.every((l) => l.voided === true);
  const toggleTraining = (): void => {
    setTrainingError('');
    const run = inTraining ? endTraining : startTraining;
    run({ actorId: user.id }).catch((e: unknown) => {
      setTrainingError(e instanceof TrainingError ? e.message : "Couldn't change training mode");
    });
  };

  let body: React.ReactElement;
  if (view === 'close-shift') {
    // Shown even after the shift closes, so the result stays on screen until "Done".
    body = <ShiftCloseScreen actorId={user.id} onClosed={back} />;
  } else if (view === 'readings') {
    // Reachable without a shift: the Z needs the shift closed first.
    body = <ReadingsScreen onBack={back} onCloseShift={() => setView('close-shift')} />;
  } else if (openShiftId === null) {
    body = <ShiftOpenScreen actorId={user.id} onOpened={back} />;
  } else if (view === 'pay') {
    body = <PaymentScreen onBack={back} onDone={back} />;
  } else if (view === 'transactions') {
    body = <TransactionsScreen onBack={back} actorId={user.id} />;
  } else {
    body = (
      <SalesScreen
        onPay={() => setView('pay')}
        onTransactions={() => setView('transactions')}
        onReadings={() => setView('readings')}
        onVoidLine={(id) => setVoidLineId(id)}
      />
    );
  }

  return (
    <>
      <TrainingBanner />
      <div className="shell-user">
        <span>{user.name}</span>
        {view === 'sales' ? (
          <Button
            variant="quiet"
            disabled={openShiftId === null || inTraining}
            title={
              inTraining
                ? 'Training mode: the drawer does not open'
                : openShiftId === null
                  ? 'Open a shift first'
                  : undefined
            }
            onClick={() => {
              setNoSaleDone(false);
              setNoSaleOpen(true);
            }}
          >
            No sale
          </Button>
        ) : null}
        {openShiftId !== null && view === 'sales' && billEmpty ? (
          <Button variant="quiet" onClick={() => setView('close-shift')}>
            Close shift
          </Button>
        ) : null}
        {openShiftId === null && view === 'sales' ? (
          <Button variant="quiet" onClick={() => setView('readings')}>
            Readings
          </Button>
        ) : null}
        {openShiftId !== null && view === 'sales' && billEmpty ? (
          <Button variant="quiet" onClick={toggleTraining}>
            {inTraining ? 'End training' : 'Start training'}
          </Button>
        ) : null}
        <Button onClick={() => session.logout()}>Log out</Button>
      </div>
      {noSaleDone ? <p role="status">Drawer opened (no sale)</p> : null}
      {trainingError !== '' ? <p role="alert">{trainingError}</p> : null}
      {view === 'sales' ? <RetiringBanner /> : null}
      {view === 'sales' ? <UnprintedBanner actorId={user.id} /> : null}
      <main
        className={view === 'sales' && openShiftId !== null ? 'dl-page dl-page--wide' : 'dl-page'}
      >
        {body}
      </main>
      {noSaleOpen && view === 'sales' ? (
        <NoSaleDialog
          actorId={user.id}
          onOpened={() => {
            setNoSaleOpen(false);
            setNoSaleDone(true);
          }}
          onClose={() => setNoSaleOpen(false)}
        />
      ) : null}
      {voidLineId !== null && view === 'sales' ? (
        <VoidLineDialog lineId={voidLineId} actorId={user.id} onClose={() => setVoidLineId(null)} />
      ) : null}
    </>
  );
}
