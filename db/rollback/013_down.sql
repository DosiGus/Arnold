-- Undoes migration 013 (effort in the strength plan), back to schema version 12.
--
-- Why it exists: the server starts only on exactly its expected schema
-- version, so after 013 an older revision (version 12) refuses to start. This
-- script makes the database fit such a revision again. Run it only with the
-- owner's explicit yes, with the owner connection, never at request time:
--
--   psql "$DATABASE_ADMIN_URL" -v ON_ERROR_STOP=1 -f db/rollback/013_down.sql
--
-- It DELETES the stored roles and effort targets of planned exercises
-- (columns exercise_role and target_rir), their set scheme (set_scheme), the mark "lighter week" of
-- adjustments for a while (column lighter; the adjustments themselves stay
-- and read as ordinary ones) and the write receipts whose row carries one of
-- these fields (an old server could not read those receipts back).
-- The plans and their exercises stay, and so does the effort the user
-- reported for a set (arnold.sets.rir, part of 001). Audit events stay, as
-- history. One transaction: all of it or nothing. Applying 013 again
-- afterwards (npm run db:migrate) works. Tested in
-- tests/db-plan-effort.test.ts.
--
-- It is outside db/migrations on purpose: the migration runner must never
-- pick it up.

begin;

select pg_advisory_xact_lock(hashtext('arnold.migrate'));

do $$
begin
  if exists (select 1 from arnold.schema_migrations where version > 13) then
    raise exception 'Schema is newer than 13; undo the newer migrations first.';
  end if;
  if not exists (select 1 from arnold.schema_migrations where version = 13) then
    raise exception 'Migration 013 is not applied; nothing to undo.';
  end if;
end
$$;

delete from arnold.operations
 where jsonb_path_exists(changes,
   '$[*] ? (@.table == "planItems"
            && (exists(@.after.exercise_role) || exists(@.before.exercise_role)
                || exists(@.after.target_rir) || exists(@.before.target_rir)
                || exists(@.after.set_scheme) || exists(@.before.set_scheme)))')
    or jsonb_path_exists(changes,
   '$[*] ? (@.table == "planAdjustments"
            && (exists(@.after.lighter) || exists(@.before.lighter)))');

alter table arnold.plan_items drop column exercise_role;
alter table arnold.plan_items drop column target_rir;
alter table arnold.plan_items drop column set_scheme;
alter table arnold.plan_adjustments drop column lighter;

delete from arnold.schema_migrations where version = 13;

commit;
