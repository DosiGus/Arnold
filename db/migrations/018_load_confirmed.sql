-- Start weights the user confirmed (25.12.2026).
--
--   load_confirmed   true: the user (or a weight trained before) stands behind
--                    target_load_kg, so the card shows it without "≈" even
--                    where it equals Arnold's estimate.
--
-- Additive. Nullable and without a default: null means "not stated"; the
-- weight then counts as an estimate where it equals the estimate, as before.
-- Existing rows stay unchanged.
--
-- The column belongs to arnold.plan_items, so row level security (policy
-- own_rows of 001) covers it unchanged, and arnold_app keeps its table grants
-- (select, insert, update), which include new columns.
--
-- Undo: db/rollback/018_down.sql (only with the owner's explicit yes).

alter table arnold.plan_items add column load_confirmed boolean
  check (load_confirmed);
