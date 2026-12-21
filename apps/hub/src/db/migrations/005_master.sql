-- Store master data snapshots pulled from the cloud (expand-only). Last 10 kept by the app.
CREATE TABLE master_snapshots (
  version INTEGER PRIMARY KEY,
  body TEXT NOT NULL,
  received_at TEXT NOT NULL
);
