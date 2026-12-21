import { renderText, type PrintDoc } from '../core';
import './receiptPreview.css';

export interface ReceiptPreviewProps {
  doc: PrintDoc;
  /** Characters per line of the receipt printer (default 48). */
  width?: 42 | 48;
}

/** The receipt as text, in mono, on a narrow paper-like card: for on-screen confirmation. */
export function ReceiptPreview({ doc, width = 48 }: ReceiptPreviewProps): React.ReactElement {
  const lines = renderText(doc, { width });
  return (
    <pre
      className="receipt-preview"
      role="region"
      tabIndex={0}
      aria-label="Receipt preview"
      data-testid="receipt-preview"
    >
      {lines.join('\n')}
    </pre>
  );
}
