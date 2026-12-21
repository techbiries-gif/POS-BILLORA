import { createTillDb, type TillDb } from './schema';

let instance: TillDb | null = null;

/** The app-wide IndexedDB handle (lazily created). Tests swap it with `setTillDb()`. */
export const tillDb = (): TillDb => {
  instance ??= createTillDb();
  return instance;
};

export const setTillDb = (db: TillDb | null): void => {
  instance = db;
};
