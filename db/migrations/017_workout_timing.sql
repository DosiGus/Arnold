-- Satzzeiten und Sitzungs-RPE (ARN-WP, W5-01): Haltezeit je Satz (D-072),
-- Satzbeginn und -ende fuer Handy, Chat und neue Uhr-Uploads (F110),
-- Sitzungs-RPE je Training (F82, D-165), erledigte eigene Cardio-Einheiten
-- (AB-60: Aktivitaetsart cardio und Tabelle cardio_results) und der Schalter
-- fuer Bereitschaftshinweise an der Garmin-Einwilligung. Additiv. Alle neuen
-- Spalten sind nullable ohne Default: null heisst "nicht vorhanden".
-- RLS own_rows (001/004/009) deckt neue Spalten; die neue Tabelle bekommt
-- ihre eigene Richtlinie.
-- Undo: db/rollback/017_down.sql (nur mit ausdruecklichem Ja des Owners).

-- Satzzeiten (F110) und Haltezeit (D-072). Die Reihenfolge start <= ende
-- prueft Zod (ArnoldSetSchema), nicht die Datenbank.
alter table arnold.sets add column duration_s integer
  check (duration_s between 1 and 3600);
alter table arnold.sets add column started_at_utc text
  check (started_at_utc ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$');
alter table arnold.sets add column ended_at_utc text
  check (ended_at_utc ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$');

-- Sitzungs-RPE (F82, D-165).
alter table arnold.workouts add column session_rpe integer
  check (session_rpe between 0 and 10);

-- Aktivitaetsart cardio (wie mobility in 009). Der Name der Inline-Pruefung
-- ist der, den Postgres einer Spaltenpruefung gibt (siehe 009).
alter table arnold.workouts drop constraint workouts_activity_type_check;
alter table arnold.workouts add constraint workouts_activity_type_check
  check (activity_type in ('strength', 'run', 'mobility', 'cardio'));
-- Ein Cardio-Training wird nach dem Ende gespeichert, nie in_progress
-- (Muster workouts_mobility_not_in_progress aus 009).
alter table arnold.workouts add constraint workouts_cardio_not_in_progress
  check (activity_type <> 'cardio' or status <> 'in_progress');

-- Erledigte eigene Cardio-Einheit (AB-60), Vorbild mobility_results (009).
create table arnold.cardio_results (
  user_id text not null references arnold.users (user_id) on delete cascade,
  seq bigint generated always as identity,
  workout_id text not null,
  -- Immer 'cardio'; mit dem Fremdschluessel unten gehoert ein Ergebnis nur
  -- zu einem Training der Art cardio.
  activity_type text not null default 'cardio' check (activity_type = 'cardio'),
  plan_version_id text,
  session_id text,
  minutes integer check (minutes between 1 and 600),
  intensity text check (intensity in ('easy', 'moderate', 'hard')),
  modality text check (modality in ('bike', 'cross_trainer', 'rowing', 'walking', 'other')),
  result_source text not null check (result_source in ('chat', 'card', 'watch')),
  created_at_utc text not null,
  updated_at_utc text not null,
  row_revision integer not null check (row_revision > 0),
  primary key (user_id, workout_id),
  check ((plan_version_id is null) = (session_id is null)),
  foreign key (user_id, workout_id, activity_type)
    references arnold.workouts (user_id, workout_id, activity_type)
    deferrable initially deferred
);
alter table arnold.cardio_results enable row level security;
create policy own_rows on arnold.cardio_results for all to arnold_app
  using (user_id = arnold.current_user_id()) with check (user_id = arnold.current_user_id());
-- Wie die uebrigen Trainingstabellen: kein DELETE (Tombstone ueber das Training).
grant select, insert, update on arnold.cardio_results to arnold_app;

-- Bereitschaftshinweise der Uhr (null = aus). Gesetzt ueber
-- set_garmin_health_consent (W6-04b). Kein Teil des ArnoldDataset.
alter table arnold.health_consents add column readiness_hints boolean;

-- Die Supabase-API-Rollen bekommen nichts auf der neuen Tabelle.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on arnold.cardio_results from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on arnold.cardio_results from authenticated;
  end if;
end $$;
