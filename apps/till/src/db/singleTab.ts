/**
 * Only one tab/window may run the till (two writers would race the serial counter).
 * The lock is held for the lifetime of the page by a never-settling callback.
 * Where Web Locks is unsupported we cannot enforce it and report 'acquired'.
 */
export const acquireTillLock = async (): Promise<'acquired' | 'held-elsewhere'> => {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (locks === undefined) return 'acquired';
  return new Promise((resolve, reject) => {
    locks
      .request('pos-till', { ifAvailable: true }, (lock) => {
        if (lock === null) {
          resolve('held-elsewhere');
          return undefined;
        }
        resolve('acquired');
        return new Promise<never>(() => undefined);
      })
      .catch(reject);
  });
};

export const requestPersistentStorage = async (): Promise<boolean> => {
  const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
  if (storage === undefined || typeof storage.persist !== 'function') return false;
  try {
    return await storage.persist();
  } catch {
    return false;
  }
};
