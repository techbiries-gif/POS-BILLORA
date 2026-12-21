import { useState, type ChangeEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { formatPesos, centavos } from '@pos-base/core';
import { Button } from '../../components/Button';
import { Table } from '../../components/Table';
import { useSupabase } from '../../lib/supabase';
import {
  parsePluCsv,
  type PluCsvError,
  type PluImportRow,
} from '../../features/plu-import/parsePluCsv';
import templateCsv from '../../features/plu-import/template.csv?raw';
import { MENU_COLUMNS, useBusinessRows, useMenuBusinessId, type DepartmentRow } from './menuData';

const PREVIEW_ROWS = 20;
const TEMPLATE_HREF = `data:text/csv;charset=utf-8,${encodeURIComponent(templateCsv)}`;

interface Preview {
  rows: PluImportRow[];
  errors: PluCsvError[];
}

function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the file'));
    reader.readAsText(file);
  });
}

/** "import_row_invalid:3:reason" -> "Row 5: reason" (index is the 0-based data row). */
export function importErrorMessage(message: string): string {
  const m = /import_row_invalid:(\d+):(.*)/s.exec(message);
  if (m) return `Row ${String(Number(m[1]) + 2)}: ${(m[2] ?? '').trim()}`;
  if (message.includes('not_authorized')) return 'Only owners and admins can import items.';
  return message;
}

export function ImportPlus() {
  const businessId = useMenuBusinessId();
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const departments = useBusinessRows<DepartmentRow>(
    'departments',
    businessId,
    MENU_COLUMNS.departments,
    'code',
  );
  const [preview, setPreview] = useState<Preview | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setResult(null);
    setImportError(null);
    setFileError(null);
    setPreview(null);
    if (!file) return;
    try {
      setPreview(parsePluCsv(await readText(file), departments.data ?? []));
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Could not read the file');
    }
  }

  async function onImport() {
    if (!preview || preview.errors.length > 0 || preview.rows.length === 0) return;
    setBusy(true);
    setImportError(null);
    setResult(null);
    const { data, error } = await supabase.rpc('import_plus', {
      p_business: businessId,
      p_rows: preview.rows.map((r) => ({ ...r })),
    });
    setBusy(false);
    if (error) {
      setImportError(importErrorMessage(error.message));
      return;
    }
    const counts = data as { inserted: number; updated: number };
    setResult(`${String(counts.inserted)} added, ${String(counts.updated)} updated`);
    setPreview(null);
    await queryClient.invalidateQueries({ queryKey: ['menu'] });
  }

  const errorCount = preview?.errors.length ?? 0;
  const rowCount = preview?.rows.length ?? 0;
  return (
    <div className="stack">
      <section className="card" aria-labelledby="import-heading">
        <h2 id="import-heading">Import items from a CSV file</h2>
        <p>
          Existing items with the same code are updated; new codes are added. Nothing is imported
          until every row is valid.
        </p>
        <div className="form-actions">
          <div className="field">
            <label htmlFor="plu-file">CSV file</label>
            <input
              id="plu-file"
              type="file"
              accept=".csv,text/csv"
              disabled={departments.isPending}
              onChange={(e) => void onFile(e)}
            />
          </div>
          <a className="btn btn-quiet" href={TEMPLATE_HREF} download="plu-template.csv">
            Download template
          </a>
        </div>
        {fileError ? (
          <p className="form-error" role="alert">
            {fileError}
          </p>
        ) : null}
        {result ? (
          <p role="status" className="toast">
            {result}
          </p>
        ) : null}
      </section>
      {preview ? (
        <section className="card" aria-labelledby="preview-heading">
          <h2 id="preview-heading">Preview</h2>
          {errorCount > 0 ? (
            <>
              <p className="form-error" role="alert">
                {errorCount === 1 ? '1 error found' : `${String(errorCount)} errors found`}
              </p>
              <ul>
                {preview.errors.map((er, i) => (
                  <li key={i}>
                    Line {er.line}, {er.column}: {er.message}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <Table
              caption={`First ${String(Math.min(rowCount, PREVIEW_ROWS))} of ${String(rowCount)} rows`}
              columns={['Code', 'Name', 'Department', 'Level 1 price']}
            >
              {preview.rows.slice(0, PREVIEW_ROWS).map((r) => (
                <tr key={r.code}>
                  <td>{r.code}</td>
                  <td>{r.name}</td>
                  <td>{r.departmentCode ?? '—'}</td>
                  <td>{r.prices[0] == null ? '—' : formatPesos(centavos(r.prices[0]))}</td>
                </tr>
              ))}
            </Table>
          )}
          {importError ? (
            <p className="form-error" role="alert">
              {importError}
            </p>
          ) : null}
          <div>
            <Button
              loading={busy}
              disabled={errorCount > 0 || rowCount === 0}
              onClick={() => void onImport()}
            >
              {`Import ${String(rowCount)} ${rowCount === 1 ? 'item' : 'items'}`}
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
