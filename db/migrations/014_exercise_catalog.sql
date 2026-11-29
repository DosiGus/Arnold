-- Exercise catalog (29.11.2026): an exercise says what kind of work it is and
-- which muscles it trains, so Arnold can count weekly sets by muscle, tell
-- jumps from strength work and treat a user's own exercise like a catalog one.
--
--   kind               strength | power | plyometric
--   mechanic           compound | isolation
--   level              beginner | intermediate | advanced
--   primary_muscles    list of muscle keys the exercise is done for
--   secondary_muscles  list of clearly co-trained muscle keys
--
-- The catalog itself lives in the code (src/shared/exercise-starter-catalog.ts
-- with CATALOG_VERSION). Every account carries it as its own rows and is
-- brought up to date by the server when the version rises; that write goes
-- through the store like any other, as the operation
-- "exercise-catalog-v<version>".
--
-- Additive. Every column is nullable and without a default: null means "not
-- stated" (a user's own exercise, or a row from before this migration until
-- its account is brought up to date). Existing rows stay unchanged.
--
-- The columns belong to arnold.exercises, so row level security (policy
-- own_rows of 001) covers them unchanged, and arnold_app keeps its table
-- grants (select, insert, update), which include new columns.
--
-- Undo: db/rollback/014_down.sql (only with the owner's explicit yes).

alter table arnold.exercises add column kind text
  check (kind in ('strength', 'power', 'plyometric'));

alter table arnold.exercises add column mechanic text
  check (mechanic in ('compound', 'isolation'));

alter table arnold.exercises add column level text
  check (level in ('beginner', 'intermediate', 'advanced'));

alter table arnold.exercises add column primary_muscles jsonb
  check (jsonb_typeof(primary_muscles) = 'array');

alter table arnold.exercises add column secondary_muscles jsonb
  check (jsonb_typeof(secondary_muscles) = 'array');
