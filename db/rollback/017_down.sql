-- Undoes migration 017 (workout timing and cardio), back to schema version 16.
--
-- Why it exists: the server starts only on exactly its expected schema
-- version, so after 017 an older revision (version 16) refuses to start. This
-- script makes the database fit such a revision again. Run it only with the
-- owner's explicit yes, with the owner connection, never at request time:
--
--   psql "$DATABASE_ADMIN_URL" -v ON_ERROR_STOP=1 -f db/rollback/017_down.sql
--
-- It DELETES (data loss): the hold time and the start and end of every set,
-- the session RPE of every workout, all own cardio workouts with their
-- results (activity_type cardio, table cardio_results), and the readiness
-- switch of the Garmin consent. It also deletes the write receipts that carry
-- one of these fields (an old server could not read those receipts back).
-- Strength workouts, sets, runs, mobility and audit events stay. One
-- transaction: all of it or nothing. Applying 017 again afterwards
-- (npm run db:migrate) works. Run twice, the second run stops with "not
-- applied".
--
-- It is outside db/migrations on purpose: the migration runner must never
-- pick it up. Tested in tests/db-workout-timing.test.ts.

begin;

select pg_advisory_xact_lock(hashtext('arnold.migrate'));
-- Checks the deferred foreign keys at once, so the ALTER TABLE below does
-- not meet pending trigger events of the deletes.
set constraints all immediate;

do $$
begin
  if exists (select 1 from arnold.schema_migrations where version > 17) then
    raise exception 'Schema is newer than 17; undo the newer migrations first.';
  end if;
  if not exists (select 1 from arnold.schema_migrations where version = 17) then
    raise exception 'Migration 017 is not applied; nothing to undo.';
  end if;
end
$$;

-- Receipts of writes that touched one of the new fields or tables.
delete from arnold.operations
 where jsonb_path_exists(changes,
   '$[*] ? ((@.table == "sets"
              && (exists(@.after.duration_s) || exists(@.before.duration_s)
                  || exists(@.after.started_at_utc) || exists(@.before.started_at_utc)
                  || exists(@.after.ended_at_utc) || exists(@.before.ended_at_utc)))
            || (@.table == "workouts"
              && (exists(@.after.session_rpe) || exists(@.before.session_rpe)
                  || @.after.activity_type == "cardio"
                  || @.before.activity_type == "cardio"))
            || @.table == "cardioResults")');

-- Results first: they refer to the cardio workouts. A cardio workout never
-- has sets or a run.
delete from arnold.cardio_results;
delete from arnold.workouts where activity_type = 'cardio';
drop table arnold.cardio_results;

alter table arnold.workouts drop constraint workouts_cardio_not_in_progress;
alter table arnold.workouts drop constraint workouts_activity_type_check;
alter table arnold.workouts add constraint workouts_activity_type_check
  check (activity_type in ('strength', 'run', 'mobility'));

alter table arnold.health_consents drop column readiness_hints;
alter table arnold.workouts drop column session_rpe;
alter table arnold.sets drop column ended_at_utc;
alter table arnold.sets drop column started_at_utc;
alter table arnold.sets drop column duration_s;

delete from arnold.schema_migrations where version = 17;

commit;
