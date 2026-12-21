import { useSyncExternalStore } from 'react';
import { cartStore } from '../sale/cartStore';
import { shouldApplyUpdate } from './policy';

/**
 * Safe service-worker updates. A new worker waits (registerType 'prompt'); we tell the cashier and take it
 * over only between sales — empty bill and no dialog open — so a reload can never lose or interrupt a sale.
 */

let ready = false;
let applyFn: (() => void) | null = null;
const listeners = new Set<() => void>();

const notify = (): void => {
  for (const l of listeners) l();
};
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** True while a new version is downloaded and waiting for the next quiet moment. */
export function useUpdateReady(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => ready,
    () => ready,
  );
}

export function isUpdateReady(): boolean {
  return ready;
}

function cartIsEmpty(): boolean {
  try {
    const view = cartStore().getView();
    return view === null || !view.cart.lines.some((l) => l.voided !== true);
  } catch {
    return false; // not booted yet: do not risk a reload
  }
}

function dialogIsOpen(): boolean {
  return document.querySelector('[role="dialog"]') !== null;
}

/** Applies the waiting update if (and only if) it is safe right now. Returns whether it did. */
export function applyWhenSafe(): boolean {
  if (!ready || applyFn === null) return false;
  if (!shouldApplyUpdate({ cartEmpty: cartIsEmpty(), dialogOpen: dialogIsOpen() })) return false;
  const apply = applyFn;
  ready = false;
  notify();
  apply();
  return true;
}

/**
 * Registers the service worker (production builds only; call once from main.tsx). Done by hand rather than
 * through `virtual:pwa-register` so the till needs no extra `workbox-window` dependency: a worker that is
 * installed while another controls the page is "waiting"; vite-plugin-pwa's generated worker activates on a
 * SKIP_WAITING message.
 */
export async function startUpdates(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });
  applyFn = () => {
    reg.waiting?.postMessage({ type: 'SKIP_WAITING' });
  };

  let unsubCart: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const needRefresh = (): void => {
    if (ready) return;
    ready = true;
    notify();
    try {
      unsubCart ??= cartStore().subscribe(() => {
        applyWhenSafe();
      });
    } catch {
      /* the periodic check below still covers it */
    }
    timer ??= setInterval(() => {
      applyWhenSafe();
    }, 5000);
    applyWhenSafe();
  };
  const watch = (w: ServiceWorker): void => {
    w.addEventListener('statechange', () => {
      if (w.state === 'installed' && navigator.serviceWorker.controller !== null) needRefresh();
    });
  };
  if (reg.waiting !== null && navigator.serviceWorker.controller !== null) needRefresh();
  if (reg.installing !== null) watch(reg.installing);
  reg.addEventListener('updatefound', () => {
    if (reg.installing !== null) watch(reg.installing);
  });
  // look for a new version hourly; a till stays open all day
  setInterval(() => void reg.update().catch(() => undefined), 3_600_000);
}
