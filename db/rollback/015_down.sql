-- Undoes migration 015 (weekday and cardio of a strength session), back to
-- schema version 14.
--
-- Why it exists: the server starts only on exactly its expected schema
-- version, so after 015 an older revision (version 14) refuses to start. This
-- script makes the database fit such a revision again. Run it only with the
-- owner's explicit yes, with the owner connection, never at request time:
--
--   psql "$DATABASE_ADMIN_URL" -v ON_ERROR_STOP=1 -f db/rollback/015_down.sql
--
-- It DELETES the usual weekday and the cardio minutes of strength sessions
-- (the two columns of 015) and the write receipts whose plan position carries
-- one of these fields (an old server could not read those receipts back).
-- Plans and their positions stay. Audit events stay, as history. One
-- transaction: all of it or nothing. Applying 015 again afterwards (npm run
-- db:migrate) works. Tested in tests/db-plan-session-days.test.ts.
--
-- It is outside db/migrations on purpose: the migration runner must never
-- pick it up.

begin;

select pg_advisory_xact_lock(hashtext('arnold.migrate'));

do $$
begin
  if exists (select 1 from arnold.schema_migrations where version > 15) then
    raise exception 'Schema is newer than 15; undo the newer migrations first.';
  end if;
  if not exists (select 1 from arnold.schema_migrations where version = 15) then
    raise exception 'Migration 015 is not applied; nothing to undo.';
  end if;
end
$$;

delete from arnold.operations
 where jsonb_path_exists(changes,
   '$[*] ? (@.table == "planItems"
            && (exists(@.after.preferred_weekday) || exists(@.before.preferred_weekday)
                || exists(@.after.cardio_finisher_min) || exists(@.before.cardio_finisher_min)))');

alter table arnold.plan_items drop column preferred_weekday;
alter table arnold.plan_items drop column cardio_finisher_min;

delete from arnold.schema_migrations where version = 15;

commit;
