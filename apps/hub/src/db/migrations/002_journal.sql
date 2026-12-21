-- Append-only event journal (expand-only). Columns are snake_case of core's envelope.
CREATE TABLE events (
  hub_seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT UNIQUE NOT NULL,
  business_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  till_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  type TEXT NOT NULL,
  business_date TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  training INTEGER NOT NULL CHECK (training IN (0, 1)),
  schema_version INTEGER NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  body TEXT NOT NULL,
  received_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('till', 'restore')),
  UNIQUE (till_id, seq)
);

CREATE INDEX events_till_date_idx ON events (till_id, business_date);
CREATE INDEX events_type_idx ON events (type);

CREATE TRIGGER events_no_update BEFORE UPDATE ON events
BEGIN
  SELECT RAISE(ABORT, 'journal is append-only');
END;

CREATE TRIGGER events_no_delete BEFORE DELETE ON events
BEGIN
  SELECT RAISE(ABORT, 'journal is append-only');
END;

CREATE TABLE event_cloud_ack (
  hub_seq INTEGER PRIMARY KEY REFERENCES events (hub_seq),
  acked_at TEXT NOT NULL
);

CREATE TABLE till_gaps (
  till_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  first_seen_missing_at TEXT NOT NULL,
  PRIMARY KEY (till_id, seq)
);

CREATE TABLE alerts (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL,
  cleared_at TEXT
);

CREATE INDEX alerts_kind_cleared_idx ON alerts (kind, cleared_at);
