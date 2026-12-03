-- Wochenplaner v2 (ARN-WP): Gerüst und Ausnahmen an der Planversion,
-- Haltezeit, Supersatz und Platzbindung an der Planposition, Laufplatzierung,
-- eigene Cardio-Einheiten, langer Lauf (Grenze und "fest"), neue Mobility-
-- Bereiche, Gesundheitshinweis. Additiv. Alle neuen Spalten nullable ohne
-- Default: null heißt "nicht vorhanden" (Altplan, keine Ausnahme ...).
-- RLS own_rows (001/004/009) deckt neue Spalten; neue Tabellen mit eigener Richtlinie.
-- Undo: db/rollback/016_down.sql (nur mit ausdrücklichem Ja des Owners).

-- Planversion: Gerüst und Ausnahmen
alter table arnold.plan_versions add column week_scaffold jsonb
  check (week_scaffold is null
         or (jsonb_typeof(week_scaffold) = 'object'
             and week_scaffold ? 'format' and week_scaffold ? 'kind'));
alter table arnold.plan_versions add column overrides jsonb
  check (overrides is null
         or (jsonb_typeof(overrides) = 'array'
             and jsonb_array_length(overrides) between 1 and 5));

-- Planposition: Supersatz, Haltezeit, Platzbindung (AB-61)
alter table arnold.plan_items add column superset_group integer
  check (superset_group between 1 and 20);
alter table arnold.plan_items add column target_seconds integer
  check (target_seconds between 5 and 600);
alter table arnold.plan_items add constraint plan_items_hold_without_reps
  check (target_seconds is null or (rep_min is null and rep_max is null));
alter table arnold.plan_items add column slot_id text
  check (slot_id is null or char_length(slot_id) between 1 and 40);

-- Laufplatzierung (AB-23); same_day_split wird nicht gespeichert, sondern abgeleitet.
alter table arnold.plan_run_sessions add column placement text
  check (placement in ('own_day', 'after_strength'));
alter table arnold.plan_run_sessions add column after_session_id text;
-- Eigene Formprüfung nach dem Muster von 009 (die Bedingung selbst unterscheidet sich).
alter table arnold.plan_run_sessions add constraint plan_run_sessions_after_strength_shape
  check (coalesce(placement = 'after_strength', false) = (after_session_id is not null));
-- Rennen als eigenes Merkmal (G-13: zählt nicht als harte Einheit); null in Altplänen = kein Rennen.
alter table arnold.plan_run_sessions add column is_race boolean;

-- Langer Lauf (D-081, AB-24)
alter table arnold.run_profiles add column long_run_minutes_max integer
  check (long_run_minutes_max between 30 and 240);
alter table arnold.run_profiles add column long_run_minutes_firm boolean;

-- Mobility-Bereiche feet, adductors (D-101); bis zu 10 Bereiche.
-- Name der Inline-Prüfung aus 009 im Test bestätigen (<tabelle>_<spalte>_check).
alter table arnold.mobility_profiles drop constraint mobility_profiles_stiff_areas_check;
alter table arnold.mobility_profiles add constraint mobility_profiles_stiff_areas_check
  check (cardinality(stiff_areas) <= 10
         and array_position(stiff_areas, null) is null
         and stiff_areas <@ array['neck','shoulders','upper_back','lower_back','hips',
                                  'hamstrings','calves_ankles','wrists','feet','adductors']);

-- Eigene Cardio-Einheiten (AB-60), Vorbild plan_mobility_sessions (009).
create table arnold.plan_cardio_sessions (
  user_id text not null references arnold.users (user_id) on delete cascade,
  seq bigint generated always as identity,
  plan_cardio_session_id text not null,
  plan_version_id text not null,
  session_id text not null,
  session_order integer not null check (session_order > 0),
  session_name text not null,
  preferred_weekday integer check (preferred_weekday between 1 and 7),
  minutes integer not null check (minutes between 10 and 90),
  intensity text not null check (intensity in ('easy', 'moderate', 'hard')),
  modality text not null
    check (modality in ('bike', 'cross_trainer', 'rowing', 'walking', 'other')),
  status text not null check (status in ('active', 'removed')),
  row_revision integer not null check (row_revision > 0),
  primary key (user_id, plan_cardio_session_id),
  unique (user_id, plan_version_id, session_id),
  foreign key (user_id, plan_version_id)
    references arnold.plan_versions (user_id, plan_version_id)
    deferrable initially deferred
);
alter table arnold.plan_cardio_sessions enable row level security;
create policy own_rows on arnold.plan_cardio_sessions for all to arnold_app
  using (user_id = arnold.current_user_id()) with check (user_id = arnold.current_user_id());
-- Wie die übrigen Plantabellen: kein DELETE (Tombstone über status).
grant select, insert, update on arnold.plan_cardio_sessions to arnold_app;

-- Gesundheitshinweis (D-162, D-170): nur Textversion und Zeitpunkt.
-- Nur Einfügen; eine neue Textversion ist eine neue Zeile. Kein Teil des ArnoldDataset.
create table arnold.health_notice_acknowledgements (
  user_id text not null references arnold.users (user_id) on delete cascade,
  text_version text not null check (text_version ~ '^hn-[0-9]+$'),
  acknowledged_at_utc text not null
    check (acknowledged_at_utc ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$'),
  adult_confirmed boolean not null check (adult_confirmed),
  primary key (user_id, text_version)
);
alter table arnold.health_notice_acknowledgements enable row level security;
create policy own_rows on arnold.health_notice_acknowledgements for all to arnold_app
  using (user_id = arnold.current_user_id()) with check (user_id = arnold.current_user_id());
grant select, insert on arnold.health_notice_acknowledgements to arnold_app;

-- Die Supabase-API-Rollen bekommen nichts auf den neuen Tabellen.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on arnold.plan_cardio_sessions, arnold.health_notice_acknowledgements from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on arnold.plan_cardio_sessions, arnold.health_notice_acknowledgements
      from authenticated;
  end if;
end $$;
