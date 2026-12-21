import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { boot, startTill } from './boot';
import type { DeviceIdentity } from './device/pairing';
import { BlockingErrorScreen } from './screens/BlockingErrorScreen';
import { DeviceCheckScreen } from './screens/DeviceCheckScreen';
import { LoginScreen } from './screens/LoginScreen';
import { TrainingBanner } from './ui/TrainingBanner';
import { SignedIn } from './screens/SignedIn';
import { SupervisorHost } from './auth/SupervisorPrompt';
import { useSession } from './auth/session';
import { PairingScreen } from './screens/PairingScreen';
import { shellBlock } from './retire/shell';
import { RetiredScreen } from './screens/RetiredScreen';
import { journal } from './db/journal';
import { RepairScreen } from './screens/RepairScreen';
import { useNeedsRepair } from './device/repair';
import { useBlockingError } from './screens/blockingError';
import { useConnectivity } from './sync/connectivity';
import { StatusBar } from './ui/StatusBar';
import { usePrintPath } from './print/printer';
import { PrintPromptHost } from './print/PrintPromptHost';
import { useOutboxCount } from './sync/outbox';
import { tillDb } from './db/instance';
import { isSupportedTill } from './pwa/device';
import { UpdateNotice } from './pwa/UpdateNotice';
import { UnsupportedDeviceScreen } from './screens/UnsupportedDeviceScreen';

type Phase = 'booting' | 'pairing' | 'device-check' | 'login' | 'blocked';

/** Unsupported devices (iPhone/iPad/Safari/macOS...) get only the refusal screen: no pairing, no lock, no boot. */
export default function App(): React.ReactElement {
  if (!isSupportedTill(navigator.userAgent, navigator.maxTouchPoints)) {
    return <UnsupportedDeviceScreen />;
  }
  return <Till />;
}

/** True once the till's own journal holds `till.retired` (the journal is the source of truth). */
function useSealed(enabled: boolean): boolean {
  const subscribe = useCallback(
    (l: () => void) => {
      if (!enabled) return () => undefined;
      try {
        return journal().subscribe(l);
      } catch {
        return () => undefined;
      }
    },
    [enabled],
  );
  const get = useCallback((): boolean => {
    if (!enabled) return false;
    try {
      return journal().getState().retired;
    } catch {
      return false;
    }
  }, [enabled]);
  return useSyncExternalStore(subscribe, get, get);
}

/** The till shell: blocking error overrides everything; otherwise StatusBar + the current screen. */
function Till(): React.ReactElement {
  const [phase, setPhase] = useState<Phase>('booting');
  const blocking = useBlockingError();
  const needsRepair = useNeedsRepair();
  const sealed = useSealed(phase !== 'booting' && phase !== 'pairing' && phase !== 'blocked');
  const { user } = useSession();
  const conn = useConnectivity();
  const printPath = usePrintPath();
  const waiting = useOutboxCount(phase === 'pairing' || phase === 'booting' ? null : tillDb());

  useEffect(() => {
    let live = true;
    void boot().then((r) => {
      if (!live) return;
      setPhase(
        r.kind === 'blocked' ? 'blocked' : r.kind === 'unpaired' ? 'pairing' : 'device-check',
      );
    });
    return () => {
      live = false;
    };
  }, []);

  const onPaired = (device: DeviceIdentity): void => {
    startTill(device).then(
      () => setPhase('device-check'),
      () => setPhase('blocked'), // the integrity error is already raised
    );
  };

  const block = shellBlock({ blocking: blocking !== null, sealed, needsRepair, phase });
  if (block === 'blocking' && blocking !== null) return <BlockingErrorScreen error={blocking} />;
  if (block === 'retired') return <RetiredScreen />;
  // The hub no longer recognises this till: nothing else is reachable until it is paired again.
  if (block === 'repair') return <RepairScreen />;

  return (
    <>
      <StatusBar
        hub={conn.state}
        waiting={waiting}
        printPath={printPath}
        clockSkewMs={conn.clockSkewMs}
      />
      {phase === 'login' && user !== null ? (
        <SignedIn user={user} />
      ) : (
        <main className="dl-page">
          {phase === 'booting' ? <p>Starting…</p> : null}
          {phase === 'pairing' ? <PairingScreen onPaired={onPaired} /> : null}
          {phase === 'device-check' ? (
            <DeviceCheckScreen onContinue={() => setPhase('login')} />
          ) : null}
          {phase === 'login' ? (
            <>
              {/* Journal exists from the login phase on; SignedIn mounts its own banner. */}
              <TrainingBanner />
              <LoginScreen />
            </>
          ) : null}
        </main>
      )}
      <SupervisorHost />
      <PrintPromptHost />
      <UpdateNotice />
    </>
  );
}
