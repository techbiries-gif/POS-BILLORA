import { useTillState } from '../db/journal';
import { RETIRING_CLOSE_SHIFT_TEXT, RETIRING_NO_SALES_TEXT, useTillStatus } from './status';
import './retire.css';

/** Sell-screen banner while the back office is retiring this till; nothing when the till is active. */
export function RetiringBanner(): React.ReactElement | null {
  const status = useTillStatus();
  const { openShiftId } = useTillState();
  if (status !== 'retiring') return null;
  return (
    <div className="retire-banner" role="status">
      <span>{RETIRING_NO_SALES_TEXT}</span>
      {openShiftId !== null ? <span>{RETIRING_CLOSE_SHIFT_TEXT}</span> : null}
    </div>
  );
}
