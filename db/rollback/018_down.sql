-- Undoes migration 018 (confirmed start weights), back to schema version 17.
--
-- Why it exists: the server starts only on exactly its expected schema
-- version, so after 018 an older revision (version 17) refuses to start. This
-- script makes the database fit such a revision again. Run it only with the
-- owner's explicit yes, with the owner connection, never at request time:
--
--   psql "$DATABASE_ADMIN_URL" -v ON_ERROR_STOP=1 -f db/rollback/018_down.sql
--
-- It DELETES (data loss): which start weights the user confirmed (the weights
-- stay). It also deletes the write receipts that carry the field (an old
-- server could not read those receipts back). Plans, positions and audit
-- events stay. One transaction: all of it or nothing. Applying 018 again
-- afterwards (npm run db:migrate) works. Run twice, the second run stops with
-- "not applied".
--
-- It is outside db/migrations on purpose: the migration runner must never
-- pick it up. Tested in tests/db-load-confirmed.test.ts.

begin;

select pg_advisory_xact_lock(hashtext('arnold.migrate'));
-- Checks the deferred foreign keys at once, so the ALTER TABLE below does
-- not meet pending trigger events of the deletes.
set constraints all immediate;

do $$
begin
  if exists (select 1 from arnold.schema_migrations where version > 18) then
    raise exception 'Schema is newer than 18; undo the newer migrations first.';
  end if;
  if not exists (select 1 from arnold.schema_migrations where version = 18) then
    raise exception 'Migration 018 is not applied; nothing to undo.';
  end if;
end
$$;

delete from arnold.operations
 where jsonb_path_exists(changes,
   '$[*] ? (@.table == "planItems"
            && (exists(@.after.load_confirmed) || exists(@.before.load_confirmed)))');

alter table arnold.plan_items drop column load_confirmed;

delete from arnold.schema_migrations where version = 18;

commit;
