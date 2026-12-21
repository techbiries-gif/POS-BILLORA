/** Read the till's own IndexedDB (`till`) from the page: journal, outbox, device token. */
import type { Page } from '@playwright/test';
import type { JournalEvent } from '@pos-base/core';

const readAll = <T>(page: Page, store: 'journal' | 'outbox'): Promise<T[]> =>
  page.evaluate(
    (name) =>
      new Promise<unknown[]>((resolve, reject) => {
        const open = indexedDB.open('till');
        open.onerror = (): void => reject(open.error);
        open.onsuccess = (): void => {
          const all = open.result.transaction(name).objectStore(name).getAll();
          all.onerror = (): void => reject(all.error);
          all.onsuccess = (): void => resolve(all.result);
        };
      }),
    store,
  ) as Promise<T[]>;

/** Every event in the till's journal, oldest first. */
export const tillJournal = (page: Page): Promise<JournalEvent[]> =>
  readAll<JournalEvent>(page, 'journal');

/** Events still waiting to be sent to the hub. */
export const tillOutboxCount = async (page: Page): Promise<number> =>
  (await readAll<unknown>(page, 'outbox')).length;

/** The bearer token the hub issued at pairing. */
export const tillToken = (page: Page): Promise<string> =>
  page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const open = indexedDB.open('till');
        open.onerror = (): void => reject(open.error);
        open.onsuccess = (): void => {
          const get = open.result.transaction('device').objectStore('device').get('self');
          get.onerror = (): void => reject(get.error);
          get.onsuccess = (): void => {
            const row = get.result as { identity?: { tillToken?: string } } | undefined;
            const token = row?.identity?.tillToken;
            if (token === undefined) reject(new Error('till has no token'));
            else resolve(token);
          };
        };
      }),
  );
