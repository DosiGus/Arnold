-- Undoes migration 019 (consent to body data), back to schema version 18.
--
-- Why it exists: the server starts only on exactly its expected schema
-- version, so after 019 an older revision (version 18) refuses to start. Run
-- it only with the owner's explicit yes, with the owner connection, never at
-- request time:
--
--   psql "$DATABASE_ADMIN_URL" -v ON_ERROR_STOP=1 -f db/rollback/019_down.sql
--
-- It DELETES (data loss): the consents to body data stored in the setups. An
-- older server knows neither the field nor the consent and could not read
-- those setups. The body data itself stays. One transaction: all of it or
-- nothing. Run twice, the second run stops with "not applied".
--
-- It is outside db/migrations on purpose: the migration runner must never
-- pick it up. Tested in tests/db-body-consent.test.ts.

begin;

select pg_advisory_xact_lock(hashtext('arnold.migrate'));

do $$
begin
  if exists (select 1 from arnold.schema_migrations where version > 19) then
    raise exception 'Schema is newer than 19; undo the newer migrations first.';
  end if;
  if not exists (select 1 from arnold.schema_migrations where version = 19) then
    raise exception 'Migration 019 is not applied; nothing to undo.';
  end if;
end
$$;

update arnold.onboarding_sessions
   set record = record #- '{session,profile,person,body_consent}'
                       #- '{previous_answers,profile,person,body_consent}'
 where record #> '{session,profile,person,body_consent}' is not null
    or record #> '{previous_answers,profile,person,body_consent}' is not null;

drop function arnold.erase_body_data();

delete from arnold.schema_migrations where version = 19;

commit;
