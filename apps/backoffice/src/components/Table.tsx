import type { ReactNode } from 'react';

interface TableProps {
  caption: string;
  columns: string[];
  children?: ReactNode;
  empty?: string;
  isEmpty?: boolean;
}

/** Semantic table. Pass `isEmpty` to show the empty-state row instead of children. */
export function Table({
  caption,
  columns,
  children,
  empty = 'Nothing here yet.',
  isEmpty,
}: TableProps) {
  return (
    <table className="table">
      <caption>{caption}</caption>
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c} scope="col">
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {isEmpty ? (
          <tr>
            <td colSpan={columns.length} className="table-empty">
              {empty}
            </td>
          </tr>
        ) : (
          children
        )}
      </tbody>
    </table>
  );
}
