-- Strength sessions with a usual weekday and cardio after the session
-- (OBP-001, 30.11.2026).
--
--   preferred_weekday     ISO weekday of the session, 1 = Monday … 7 = Sunday
--   cardio_finisher_min   minutes of easy cardio after the strength part,
--                         5 to 30 (set by default for the goal fat loss)
--
-- A strength session has no row of its own: its name and order are stored
-- on every position (plan_items) of the session, and the plan service keeps
-- them equal. The two new values are stored the same way. Run sessions keep
-- their own preferred_weekday (004).
--
-- Additive. Both columns are nullable and without a default: null means
-- "none" (older plans, a session without a fixed day or without cardio).
-- Existing rows stay unchanged.
--
-- The columns belong to arnold.plan_items, so row level security (policy
-- own_rows of 001) covers them unchanged, and arnold_app keeps its table
-- grants (select, insert, update), which include new columns.
--
-- Undo: db/rollback/015_down.sql (only with the owner's explicit yes).

alter table arnold.plan_items add column preferred_weekday integer
  check (preferred_weekday between 1 and 7);

alter table arnold.plan_items add column cardio_finisher_min integer
  check (cardio_finisher_min between 5 and 30);
