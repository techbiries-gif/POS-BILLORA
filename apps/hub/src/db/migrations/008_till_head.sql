-- The till's own journal head, reported with each POST /v1/events (round 8 retire-a-till). Expand-only.
-- head_seq: the till's last journal seq; unsent_sales: its non-training sales not yet in the batch.
ALTER TABLE till_seen ADD COLUMN head_seq INTEGER;
ALTER TABLE till_seen ADD COLUMN unsent_sales INTEGER;
ALTER TABLE till_seen ADD COLUMN head_reported_at TEXT;
