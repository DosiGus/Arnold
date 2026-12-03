-- Undoes migration 016 (planner v2), back to schema version 15.
--
-- Why it exists: the server starts only on exactly its expected schema
-- version, so after 016 an older revision (version 15) refuses to start. This
-- script makes the database fit such a revision again. Run it only with the
-- owner's explicit yes, with the owner connection, never at request time:
--
--   psql "$DATABASE_ADMIN_URL" -v ON_ERROR_STOP=1 -f db/rollback/016_down.sql
--
-- It DELETES (data loss): the scaffolds and exceptions of plan versions, hold
-- times, supersets and place bindings of plan positions, run placements and
-- race flags, the long-run limit and its "firm" flag of the run profile, all
-- own cardio sessions of every plan version, all acknowledgements of the
-- health notice, and the mobility areas "feet" and "adductors" in the
-- mobility profile (the list is cut to 8 entries). It also deletes the write
-- receipts that carry one of these fields (an old server could not read those
-- receipts back). Plans, positions and audit events stay. One transaction:
-- all of it or nothing. Applying 016 again afterwards (npm run db:migrate)
-- works. Run twice, the second run stops with "not applied".
--
-- This undoes the schema only. Once catalog 4 and mob-2 are live, user data
-- holds values that code from before W1 cannot read (see docs/BETRIEB.md);
-- the rollback is then no intended way back.
--
-- It is outside db/migrations on purpose: the migration runner must never
-- pick it up. Tested in tests/db-planner-v2.test.ts.

begin;

select pg_advisory_xact_lock(hashtext('arnold.migrate'));
-- Checks the deferred foreign keys at once, so the ALTER TABLE below does
-- not meet pending trigger events of the deletes.
set constraints all immediate;

do $$
begin
  if exists (select 1 from arnold.schema_migrations where version > 16) then
    raise exception 'Schema is newer than 16; undo the newer migrations first.';
  end if;
  if not exists (select 1 from arnold.schema_migrations where version = 16) then
    raise exception 'Migration 016 is not applied; nothing to undo.';
  end if;
end
$$;

-- Receipts of writes that touched one of the new fields or tables.
delete from arnold.operations
 where jsonb_path_exists(changes,
   '$[*] ? ((@.table == "plans"
              && (exists(@.after.week_scaffold) || exists(@.before.week_scaffold)
                  || exists(@.after.overrides) || exists(@.before.overrides)))
            || (@.table == "planItems"
              && (exists(@.after.superset_group) || exists(@.before.superset_group)
                  || exists(@.after.target_seconds) || exists(@.before.target_seconds)
                  || exists(@.after.slot_id) || exists(@.before.slot_id)))
            || (@.table == "planRunSessions"
              && (exists(@.after.placement) || exists(@.before.placement)
                  || exists(@.after.after_session_id) || exists(@.before.after_session_id)
                  || exists(@.after.is_race) || exists(@.before.is_race)))
            || (@.table == "runProfiles"
              && (exists(@.after.long_run_minutes_max) || exists(@.before.long_run_minutes_max)
                  || exists(@.after.long_run_minutes_firm) || exists(@.before.long_run_minutes_firm)))
            || @.table == "planCardioSessions")');

-- Mobility areas of 016 go; the list is cut to the 8 areas of 009.
update arnold.mobility_profiles
   set stiff_areas = array_remove(array_remove(stiff_areas, 'feet'), 'adductors')
 where stiff_areas && array['feet', 'adductors'];
alter table arnold.mobility_profiles drop constraint mobility_profiles_stiff_areas_check;
alter table arnold.mobility_profiles add constraint mobility_profiles_stiff_areas_check
  check (cardinality(stiff_areas) <= 8
         and array_position(stiff_areas, null) is null
         and stiff_areas <@ array['neck','shoulders','upper_back','lower_back','hips',
                                  'hamstrings','calves_ankles','wrists']);

drop table arnold.plan_cardio_sessions;
drop table arnold.health_notice_acknowledgements;

alter table arnold.run_profiles drop column long_run_minutes_firm;
alter table arnold.run_profiles drop column long_run_minutes_max;

alter table arnold.plan_run_sessions drop constraint plan_run_sessions_after_strength_shape;
alter table arnold.plan_run_sessions drop column is_race;
alter table arnold.plan_run_sessions drop column after_session_id;
alter table arnold.plan_run_sessions drop column placement;

alter table arnold.plan_items drop constraint plan_items_hold_without_reps;
alter table arnold.plan_items drop column slot_id;
alter table arnold.plan_items drop column target_seconds;
alter table arnold.plan_items drop column superset_group;

alter table arnold.plan_versions drop column overrides;
alter table arnold.plan_versions drop column week_scaffold;

delete from arnold.schema_migrations where version = 16;

commit;
