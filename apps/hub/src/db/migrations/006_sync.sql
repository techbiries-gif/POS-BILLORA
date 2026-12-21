-- Events the cloud permanently refused (conflict / rejected). Parked so the rest keep flowing (expand-only).
CREATE TABLE cloud_parked (
  hub_seq INTEGER PRIMARY KEY REFERENCES events (hub_seq),
  reason TEXT NOT NULL,
  parked_at TEXT NOT NULL
);
