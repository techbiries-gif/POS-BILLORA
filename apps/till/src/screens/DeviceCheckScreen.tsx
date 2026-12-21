import { useEffect, useState } from 'react';
import { renderBytes, type PrintDoc } from '../core';
import { Button } from '../ui/Button';
import { ReceiptPreview } from '../ui/ReceiptPreview';
import { uuidv7 } from '../ids';
import { hubClient } from '../sync/hubClient';
import { useMasterData } from '../sync/masterData';
import {
  helperClient,
  setMinHelperVersion,
  toBase64,
  type HelperClient,
  type HelperStatus,
} from '../print/helperClient';
import './deviceCheck.css';

type Check =
  | { state: 'checking' }
  | { state: 'ok'; text: string }
  | { state: 'problem'; text: string; hint: string };

export const TEST_DOC: PrintDoc = [{ kind: 'text', text: 'pos-base test print' }, { kind: 'cut' }];

export interface DeviceCheckProps {
  onContinue: () => void;
  helper?: HelperClient;
  /** Hub reachability check; default asks the hub for its time (and learns the minimum helper version). */
  checkHub?: () => Promise<void>;
}

const HELPER_PROBLEM: Record<Exclude<HelperStatus, 'present'>, { text: string; hint: string }> = {
  absent: {
    text: 'Print helper not found',
    hint: 'Start the print helper on this device. Without it, receipts wait in a queue while the hub is down.',
  },
  blocked: {
    text: 'Local network access is blocked',
    hint: 'Allow local network access for printing: click the lock icon in the address bar, set Local network access to Allow, then check again.',
  },
  outdated: {
    text: 'Print helper is out of date',
    hint: 'Install the latest print helper from the hub, then check again.',
  },
};

const defaultCheckHub = async (): Promise<void> => {
  const t = await hubClient().time();
  setMinHelperVersion(t.minHelperVersion);
};

async function checkStorage(): Promise<Check> {
  try {
    const persisted = (await navigator.storage?.persisted?.()) === true;
    return persisted
      ? { state: 'ok', text: 'Storage is protected' }
      : {
          state: 'problem',
          text: 'Storage is not protected',
          hint: 'The browser may clear offline sales to free space. Install the till as an app or allow persistent storage in site settings.',
        };
  } catch {
    return {
      state: 'problem',
      text: 'Could not check storage',
      hint: 'Check the browser site settings for this page.',
    };
  }
}

function Row({ label, check }: { label: string; check: Check }): React.ReactElement {
  return (
    <li className={`device-check__row device-check__row--${check.state}`}>
      <span className="device-check__label">{label}</span>
      <span className="device-check__state">
        {check.state === 'checking'
          ? 'Checking…'
          : check.state === 'ok'
            ? `OK — ${check.text}`
            : `Problem — ${check.text}`}
      </span>
      {check.state === 'problem' ? <span className="device-check__hint">{check.hint}</span> : null}
    </li>
  );
}

/** Shown once after pairing (and from settings). Never blocks Continue. */
export function DeviceCheckScreen({
  onContinue,
  helper = helperClient,
  checkHub = defaultCheckHub,
}: DeviceCheckProps): React.ReactElement {
  const master = useMasterData();
  const [hub, setHub] = useState<Check>({ state: 'checking' });
  const [storage, setStorage] = useState<Check>({ state: 'checking' });
  const [helperCheck, setHelperCheck] = useState<Check>({ state: 'checking' });
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string>('');
  const [round, setRound] = useState(0);

  useEffect(() => {
    let live = true;
    setHub({ state: 'checking' });
    setStorage({ state: 'checking' });
    setHelperCheck({ state: 'checking' });
    void (async () => {
      // Hub first: it teaches us the minimum helper version the helper check compares against.
      try {
        await checkHub();
        if (live) {
          const secure =
            location.protocol === 'https:' ||
            location.hostname === '127.0.0.1' ||
            location.hostname === 'localhost';
          setHub(
            secure
              ? { state: 'ok', text: 'Hub reachable' }
              : {
                  state: 'problem',
                  text: 'Hub reachable, but not over HTTPS',
                  hint: 'Open the till from the hub’s https:// address.',
                },
          );
        }
      } catch {
        if (live)
          setHub({
            state: 'problem',
            text: 'Hub not reachable',
            hint: 'Check the Wi-Fi. The till can still sell offline once it has store settings.',
          });
      }
      const s = await checkStorage();
      if (live) setStorage(s);
      // The first helper request also raises Chrome's local-network-access prompt.
      const status = await helper.probe();
      if (live) {
        setHelperCheck(
          status === 'present'
            ? { state: 'ok', text: 'Print helper found' }
            : { state: 'problem', ...HELPER_PROBLEM[status] },
        );
      }
    })();
    return () => {
      live = false;
    };
  }, [helper, checkHub, round]);

  async function testPrint(): Promise<void> {
    const printer = master?.receiptPrinter ?? null;
    if (printer === null) {
      setTestResult('No receipt printer is set up for this till yet.');
      return;
    }
    setTesting(true);
    setTestResult('');
    const res = await helper.print({
      jobId: uuidv7(),
      printer: { host: printer.host, port: printer.port },
      bytesBase64: toBase64(renderBytes(TEST_DOC, { width: printer.width })),
    });
    setTesting(false);
    setTestResult(
      res.status === 'printed'
        ? 'Test print sent through the helper'
        : res.status === 'failed'
          ? 'Test print failed — nothing reached the printer'
          : 'Test print may have printed partly — check the paper',
    );
    void helper.probe();
  }

  return (
    <div className="pairing">
      <div className="pairing__card device-check">
        <h1 className="pairing__title">Device check</h1>
        <p className="pairing__help">
          Make sure this till can reach the hub, keep its sales safe, and print.
        </p>
        <ul className="device-check__list">
          <Row label="Hub (HTTPS)" check={hub} />
          <Row label="Storage" check={storage} />
          <Row label="Print helper" check={helperCheck} />
        </ul>
        <div className="device-check__test">
          <Button onClick={() => void testPrint()} disabled={testing || master === null}>
            Test print through helper
          </Button>
          <Button onClick={() => setRound((n) => n + 1)}>Check again</Button>
        </div>
        <p role="status" className="device-check__result">
          {testResult}
        </p>
        <details className="device-check__preview">
          <summary>What the test page looks like</summary>
          <ReceiptPreview doc={TEST_DOC} width={master?.receiptPrinter?.width ?? 48} />
        </details>
        <Button variant="primary" size="xl" onClick={onContinue}>
          Continue
        </Button>
      </div>
    </div>
  );
}
