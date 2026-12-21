-- Per-till liveness and clock skew (mutable status, not journal). Expand-only.
CREATE TABLE till_seen (
  till_id TEXT PRIMARY KEY,
  last_seen_at TEXT NOT NULL,
  last_skew_seconds REAL
);

-- Invoice lookup by document number (refund at another till): sale events only.
CREATE INDEX events_sale_docno_idx
  ON events (json_extract(body, '$.payload.invoice.documentNo'))
  WHERE type = 'sale.completed';
