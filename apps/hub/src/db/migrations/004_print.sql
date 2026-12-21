-- Persistent print queue. Not append-only: state, attempts and (on reprint) doc are updated.
CREATE TABLE print_jobs (
  job_id TEXT PRIMARY KEY,
  till_id TEXT NOT NULL,
  printer_id TEXT NOT NULL,
  source_event_id TEXT,
  doc TEXT NOT NULL,
  kick_drawer INTEGER NOT NULL CHECK (kick_drawer IN (0, 1)),
  state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'printed', 'needs_attention', 'uncertain', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_fault TEXT,
  next_at INTEGER NOT NULL DEFAULT 0,
  retry_since INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_by TEXT
);

CREATE INDEX print_jobs_printer_state_idx ON print_jobs (printer_id, state, created_at);
