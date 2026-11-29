-- Undoes migration 014 (exercise catalog), back to schema version 13.
--
-- Why it exists: the server starts only on exactly its expected schema
-- version, so after 014 an older revision (version 13) refuses to start. This
-- script makes the database fit such a revision again. Run it only with the
-- owner's explicit yes, with the owner connection, never at request time:
--
--   psql "$DATABASE_ADMIN_URL" -v ON_ERROR_STOP=1 -f db/rollback/014_down.sql
--
-- It DELETES what exercises say about their kind, mechanic, level and muscles
-- (the five columns of 014) and the write receipts whose exercise row carries
-- one of these fields (an old server could not read those receipts back),
-- including the receipts "exercise-catalog-v…" of the catalog update.
--
-- The exercises themselves STAY, also the ones the larger catalog added:
-- plans and logged sets may refer to them, and an older server reads them as
-- ordinary exercises. Audit events stay, as history. One transaction: all of
-- it or nothing. Applying 014 again afterwards (npm run db:migrate) works;
-- the server then brings every account up to date again. Tested in
-- tests/db-exercise-catalog.test.ts.
--
-- It is outside db/migrations on purpose: the migration runner must never
-- pick it up.

begin;

select pg_advisory_xact_lock(hashtext('arnold.migrate'));

do $$
begin
  if exists (select 1 from arnold.schema_migrations where version > 14) then
    raise exception 'Schema is newer than 14; undo the newer migrations first.';
  end if;
  if not exists (select 1 from arnold.schema_migrations where version = 14) then
    raise exception 'Migration 014 is not applied; nothing to undo.';
  end if;
end
$$;

delete from arnold.operations
 where request_id like 'exercise-catalog-v%'
    or jsonb_path_exists(changes,
   '$[*] ? (@.table == "exercises"
            && (exists(@.after.kind) || exists(@.before.kind)
                || exists(@.after.mechanic) || exists(@.before.mechanic)
                || exists(@.after.level) || exists(@.before.level)
                || exists(@.after.primary_muscles) || exists(@.before.primary_muscles)
                || exists(@.after.secondary_muscles) || exists(@.before.secondary_muscles)))');

alter table arnold.exercises drop column kind;
alter table arnold.exercises drop column mechanic;
alter table arnold.exercises drop column level;
alter table arnold.exercises drop column primary_muscles;
alter table arnold.exercises drop column secondary_muscles;

delete from arnold.schema_migrations where version = 14;

commit;
