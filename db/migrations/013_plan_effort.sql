-- Effort in the strength plan (Stufe 1, 29.11.2026): a planned exercise can
-- say what it is in its session and how hard its sets should be.
--
--   exercise_role  main | secondary | accessory
--   target_rir     repetitions in reserve the working sets aim for, 0 to 5
--
-- The progression (src/analytics/progression.ts, version 1.1.0) compares the
-- effort the user reported for the last working set (arnold.sets.rir, there
-- since 001) with target_rir.
--
-- Additive. Both columns are nullable on purpose and without a default: null
-- means "not stated" (older plans, the user's own plan), and the progression
-- then works with its standard target. Existing rows stay unchanged.
--
-- The columns belong to arnold.plan_items, so row level security (policy
-- own_rows of 001) covers them unchanged, and arnold_app keeps its table
-- grants (select, insert, update), which include new columns.
--
-- Undo: db/rollback/013_down.sql (only with the owner's explicit yes).

alter table arnold.plan_items add column exercise_role text
  check (exercise_role in ('main', 'secondary', 'accessory'));

alter table arnold.plan_items add column target_rir integer
  check (target_rir between 0 and 5);
