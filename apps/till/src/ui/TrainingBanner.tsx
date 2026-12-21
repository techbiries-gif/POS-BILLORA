import { useTillState } from '../db/journal';
import { TRAINING_BANNER_TEXT } from '../training/training';
import './trainingBanner.css';

/** Persistent amber bar while the till is in training mode; renders nothing otherwise. */
export function TrainingBanner(): React.ReactElement | null {
  const { inTraining } = useTillState();
  if (!inTraining) return null;
  return (
    <div className="training-banner" role="status">
      {TRAINING_BANNER_TEXT}
    </div>
  );
}
