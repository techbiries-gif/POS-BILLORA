-- Till pairing and token auth (expand-only). Only hashes are stored: never a token or pairing code.
CREATE TABLE till_tokens (
  token_hash TEXT PRIMARY KEY,
  till_id TEXT NOT NULL,
  device_label TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX till_tokens_till_idx ON till_tokens (till_id);

CREATE TABLE used_pairing_codes (
  code_hash TEXT PRIMARY KEY,
  till_id TEXT NOT NULL,
  used_at TEXT NOT NULL
);

CREATE TABLE pair_attempts (
  ip TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE INDEX pair_attempts_ip_idx ON pair_attempts (ip, at);
