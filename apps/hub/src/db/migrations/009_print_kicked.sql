-- Whether the attempt whose bytes reached the printer carried the drawer kick (round 9 review fix 5).
-- The till journals drawer.opened for a hub print only when this is 1. Expand-only: additive column.
ALTER TABLE print_jobs ADD COLUMN kicked INTEGER NOT NULL DEFAULT 0;
