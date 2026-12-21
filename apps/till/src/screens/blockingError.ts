import { useSyncExternalStore } from 'react';

export interface BlockingError {
  message: string;
  detail?: string;
}

export const BLOCKING_MESSAGES = {
  writeFailed: "Couldn't save to this device — the sale was NOT completed. Call support.",
  integrity: 'Journal integrity check failed — call support',
  tabHeld: 'Till already open in another window',
} as const;

let current: BlockingError | null = null;
const listeners = new Set<() => void>();

export const getBlockingError = (): BlockingError | null => current;

export const raiseBlockingError = (message: string, detail?: string): void => {
  current = detail === undefined ? { message } : { message, detail };
  listeners.forEach((l) => l());
};

export const clearBlockingError = (): void => {
  current = null;
  listeners.forEach((l) => l());
};

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const useBlockingError = (): BlockingError | null =>
  useSyncExternalStore(subscribe, getBlockingError, getBlockingError);
