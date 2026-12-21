import { formatManila } from '@pos-base/core';
import { Button } from '../../components/Button';
import { Modal } from './Modal';

interface PairDeviceDialogProps {
  tillName: string;
  code: string;
  expiresAt: Date;
  /** `https://h-….hub.<domain>`, or null when the store has no hub yet. */
  hubAddress: string | null;
  onClose: () => void;
}

/** Shows a till pairing code once. The code lives only in the parent's state while open. */
export function PairDeviceDialog({
  tillName,
  code,
  expiresAt,
  hubAddress,
  onClose,
}: PairDeviceDialogProps) {
  return (
    <Modal title={`Pair a device to ${tillName}`} onClose={onClose}>
      <p className="code-display num" aria-label="Pairing code">
        {code}
      </p>
      <p>Expires {formatManila(expiresAt.toISOString(), 'minute')}. This code is shown once.</p>
      <p>
        {hubAddress ? (
          <>
            Open <strong>{hubAddress}</strong> on the device and enter this code.
          </>
        ) : (
          'Open the hub address on the device and enter this code.'
        )}
      </p>
      <p>
        To replace a broken or lost device, retire the till (support can force-retire a dead till)
        and set up a new till. A code can&apos;t move a till that is still in use to another device.
      </p>
      <div className="dialog-actions">
        <Button data-autofocus onClick={onClose}>
          Done
        </Button>
      </div>
    </Modal>
  );
}
