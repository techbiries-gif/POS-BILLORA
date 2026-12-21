import { useSyncExternalStore } from 'react';
import { initialTillState, type TillState } from '../core';

/** In-memory TillState holder. State objects are immutable (core's applyEvent is pure). */
export interface TillStateStore {
  get(): TillState;
  set(next: TillState): void;
  subscribe(listener: () => void): () => void;
}

export const createTillStateStore = (): TillStateStore => {
  let state = initialTillState();
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (next) => {
      state = next;
      listeners.forEach((l) => l());
    },
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
};

export const useTillStateOf = (store: TillStateStore): TillState =>
  useSyncExternalStore(store.subscribe, store.get, store.get);
