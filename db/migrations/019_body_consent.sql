-- Consent to body data (31.12.2026).
--
--   erase_body_data   deletes the caller's body weight entries and body weight
--                     goals; the server calls it when the consent is revoked.
--
-- The consent itself and the answers it covers stand in the setup's profile
-- (arnold.onboarding_sessions), where the server removes them.
--
-- Additive, no row changes. arnold_app has no DELETE on goals and
-- body_weights (002) and gets none: only this function deletes, only for the
-- user of the transaction, and only these rows. It runs as its owner, so the
-- user is named in every statement instead of relying on row level security.
--
-- Undo: db/rollback/019_down.sql (only with the owner's explicit yes).

create function arnold.erase_body_data() returns void
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_user text := arnold.current_user_id();
begin
  if v_user is null then
    raise exception 'No user' using errcode = '42501';
  end if;
  delete from arnold.body_weights where user_id = v_user;
  delete from arnold.goals where user_id = v_user and kind = 'body_weight';
end;
$$;

revoke all on function arnold.erase_body_data() from public;
grant execute on function arnold.erase_body_data() to arnold_app;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on function arnold.erase_body_data() from %I', r);
    end if;
  end loop;
end
$$;
