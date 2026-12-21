-- Gaps found by the RLS coverage test (supabase/tests/900_rls_coverage.test.sql).
-- app.touch_updated_at() (a trigger function) kept the default PUBLIC execute grant, so anon could
-- reach it; every other app.* trigger function already revokes it. Triggers fire regardless of the
-- EXECUTE privilege (it is only checked at CREATE TRIGGER time).
revoke execute on function app.touch_updated_at() from public, anon, authenticated;
