/**
 * Additive-only check for hub SQLite migrations (see the rule in migrate.ts). Used by
 * test/migrations-additive.test.ts, which runs it over every file in the migrations directory.
 *
 * Returns one human-readable violation per problem found; an empty list means the SQL is expand-only.
 */
const strip = (sql: string): string =>
  sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/\s+/g, ' ');

const RULES: ReadonlyArray<[RegExp, string]> = [
  [
    /\bDROP\s+(?:TABLE|INDEX|VIEW|TRIGGER|COLUMN)\b/i,
    'DROP of a table, index, view, trigger or column',
  ],
  [/\bALTER\s+TABLE\b[^;]*\bDROP\b/i, 'ALTER TABLE ... DROP'],
  [/\bALTER\s+TABLE\b[^;]*\bRENAME\b/i, 'ALTER TABLE ... RENAME'],
  [/\bRENAME\s+(?:TO|COLUMN)\b/i, 'RENAME'],
  [/\bDELETE\s+FROM\b/i, 'DELETE FROM (removes existing rows)'],
  [/\bwritable_schema\b/i, 'PRAGMA writable_schema'],
  [
    /\bALTER\s+TABLE\b[^;]*\bADD\s+(?:COLUMN\s+)?[^;]*\bNOT\s+NULL\b(?![^;]*\bDEFAULT\b)/i,
    'ADD COLUMN NOT NULL without DEFAULT (the previous version cannot insert into it)',
  ],
];

export const findNonAdditive = (sql: string): string[] => {
  const clean = strip(sql);
  const found: string[] = [];
  for (const [re, label] of RULES) if (re.test(clean)) found.push(label);
  // A table rebuild (copy into a new table, then swap) always needs DROP/RENAME, flagged above;
  // INSERT ... SELECT from another table alongside a CREATE TABLE is reported explicitly too.
  if (
    /\bCREATE\s+TABLE\b/i.test(clean) &&
    /\bINSERT\s+INTO\b[^;]*\bSELECT\b[^;]*\bFROM\b/i.test(clean)
  ) {
    found.push('table rebuild (CREATE TABLE + INSERT ... SELECT)');
  }
  return found;
};
