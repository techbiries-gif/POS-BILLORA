import { renderJournalText } from '@pos-base/core';
import type { JournalEvent } from '@pos-base/core';

/**
 * Electronic journal as plain text. Core renders every event (training marked TRAINING) and ends
 * with CHAIN OK / CHAIN BROKEN AT <seq>; a mid-journal slice is verified from its first event on.
 */
export const renderEj = (events: readonly JournalEvent[]): string =>
  renderJournalText(events).join('\n');
