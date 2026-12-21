export const repoRoot: string;
export interface TestDb {
  name: string;
  /** Runs SQL text; throws with psql's stderr on error. Returns stdout (unaligned, tuples only). */
  sql(text: string): string;
  file(path: string, extraArgs?: string[]): { status: number; stdout: string; stderr: string };
  drop(): void;
}
export function postgresAvailable(): boolean;
export function migrationFiles(): string[];
export function createTestDb(opts?: { seed?: boolean; migrations?: boolean }): TestDb;
