/**
 * Interface types v1 of the weekly planner (ARN-WP, W1-01; Handbuch Teil 4.1 to 4.5 and 4.8).
 * Types only, no logic. Frozen after W1-01: a change is a contract change
 * (Handbuch 7.1). Functions are declared here and implemented by later packages.
 * Imports: only the run contract (RunGoal), nothing else.
 */
import type { RunGoalSchema } from "../../shared/run-contract.js";
import type { z } from "zod";

/** Run goal of the run contract (closed list). */
export type RunGoal = z.infer<typeof RunGoalSchema>;

/* ------------------------------------------------------------- closed lists
 * Handbuch 4.3 Nr. 5: values are closed lists, each with its rule id.
 * Additions are a contract change (7.1) with a contract test (R-F99-04). */

/** Reason for the priority (F2, R-F2-11). */
export type PriorityReason =
  | "single_module_strength" // R-F2-01: only the strength module
  | "single_module_running" // R-F2-01: only the running module
  | "goal_strength_no_race" // R-F2-02, R-F2-08: strength or muscle goal, no race
  | "goal_strength_with_race" // R-F2-03, R-F2-10: strength or muscle goal with a race
  | "goal_running_alone" // R-F2-04, R-F2-09: running goal, no strength secondary goal
  | "goal_running_with_strength" // R-F2-05, R-F2-10: running goal, strength secondary goal
  | "goal_general_both_no_race" // R-F2-06: fat loss or fitness, both modules, no race
  | "goal_general_both_race" // R-F2-07: fat loss or fitness, both modules, race
  | "user_override"; // R-F2-12: priority_override of the user

/** Reason of an assumption (F1, R-F1-04, R-F1-05, R-F1-06, R-F1-08). */
export type AssumptionReason =
  | "run_placement_missing" // R-F1-04: assumed_run_placement_split
  | "runs_per_week_default" // R-F1-05: runsPerWeekOf default
  | "run_level_unknown" // R-F1-05, R-F1-08: unknown run minutes = beginner
  | "strength_level_unknown" // R-F1-08: unclear level, beginner values
  | "equipment_bodyweight_default" // R-F1-05: no equipment named = body weight
  | "training_days_free" // R-F1-05: no fixed days, spread freely
  | "run_minutes_assumed"; // R-F21-09: run minutes unknown, runs x 40 (OR-33)

/** Reason of a decision (F99, R-F99-01, R-F99-02, R-F99-04). */
export type DecisionReason =
  | "daily_sitting" // R-F7-01: job sitting
  | "physical_job" // R-F7-02: job physical
  | "hard_run_gap_heavy_legs" // R-F99 (example of the contract), R-F50-01: gap between hard run and heavy legs
  | "priority_balanced" // R-F99-02: priority with both modules
  | "feasibility_limited" // R-F99-02: feasibility is not ok
  | "assumption_made" // R-F99-02: an assumption from assumptions
  | "override_applied" // R-F99-02, R-F76: applied override with drawback
  | "cardio_gap" // R-F99-02, R-F94: gap in the cardio target
  | "modules_exceed_days" // R-F4-03: secondary module gets maintenance dose
  | "beginner_days_capped" // R-F14-01: fewer days for beginners
  | "secondary_goal_dropped_time" // R-F3-07: secondary goal dropped for time
  | "superset_for_time" // R-F65: supersets because of time
  | "leg_split" // R-F106: legs split into front and back
  | "run_deload_week" // R-F46: lighter running week
  | "taper_before_race"; // R-F47: taper before a race

/** Code of the feasibility assessment (F5, R-F5-01 to R-F5-07; "unknown" of F5 is no level here). */
export type FeasibilityCode =
  | "no_strength_session" // R-F5-01
  | "strength_single_session" // R-F5-02
  | "strength_sets_below_minimum" // R-F5-02, R-F5-03
  | "race_5k_few_runs" // R-F5-04
  | "race_5k_short_prep" // R-F5-04
  | "race_10k_few_runs" // R-F5-05
  | "race_10k_short_prep" // R-F5-05
  | "race_half_few_runs" // R-F5-06
  | "race_half_short_prep" // R-F5-06
  | "race_half_small_base" // R-F5-06
  | "long_run_above_max" // R-F5-07
  | "session_time_tight"; // E6 2.13 Zeit Schritt 4: a session between 1.20 and 1.35 of its budget, up to 1.40 at 30 min or less (VA-4, OR-52, OR-56 Nr. 3)

/** Reason of a leg load class (F27, R-F27-02 to R-F27-05). */
export type LegLoadReason =
  | "no_leg_work" // R-F27-02: no leg sets, no jumps
  | "leg_sets_le_5" // R-F27-03: 1 to 5 leg sets
  | "leg_sets_ge_6" // R-F27-04: HEAVY_LEG_MIN_WORKING_SETS
  | "high_damage_rir" // R-F27-04: high damage exercise with RIR <= 2
  | "plyo_low_gt_40" // R-F27-04: more than 40 low contacts
  | "plyo_high" // R-F27-04: high or drop contacts
  | "unknown_sets" // R-F27-05
  | "unknown_rir" // R-F27-05
  | "unknown_exercise" // R-F27-05
  | "leg_rir_below_light"; // R-F27-03: a leg exercise below LIGHT_LEG_RIR_MIN (OR-33)

/** ISO-Wochentag, 1 = Montag … 7 = Sonntag. Heißt bewusst nicht `Weekday`: Diesen Namen trägt im Bestand der Typ "mon"…"sun" (shared/weekdays.ts). */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;
/** Stufe Kraft oder Lauf (F6). */
export type Level = "beginner" | "intermediate" | "advanced";
/** Vorrang (F2); entsteht nur im Planer. */
export type Priority = "strength" | "running" | "balanced";
/** Aufrufart des Planers (E6 U-a-44). */
export type PlannerMode = "onboarding" | "rebuild" | "analysis";
/** Beinlast eines Tages (F27). */
export type LegLoadLevel = "none" | "light" | "heavy";
/** Beinschaden je Übung (E3-2): none = kein Beinmuskel in primary_muscles und kein Sprung. */
export type LegDamage = "none" | "low" | "medium" | "high";
/** Regelklasse (F75). */
export type RuleClass = "hard" | "overridable" | "hint";
/** Belegstärke (D-008, W-21). */
export type Evidence = "belegt" | "fachkonsens" | "faustregel" | "produkt";
/** Bewegungsmuster, explizit je Übung (E6 E3-1, PATTERNS). */
export type Pattern =
  | "squat"
  | "hinge"
  | "hip_extension"
  | "push_horizontal"
  | "push_vertical"
  | "pull_horizontal"
  | "pull_vertical"
  | "knee_flexion"
  | "knee_extension"
  | "calves"
  | "core"
  | "carry"
  | "plyo"
  | "power"
  | "isolation_upper"
  | "isolation_lower";
/** Rumpf-Art (F89, E3); posterior zählt weder für „2 Typen“ noch für Läufer-Art 6. */
export type CoreType =
  "flexion" | "anti_extension" | "anti_rotation" | "lateral" | "posterior";
/** Schulterkopf (E6 E3-8, DELT_HEADS). */
export type DeltHead = "front" | "side" | "rear";
/** Druckwinkel (E6 E3-8, PUSH_ANGLES); vertical bei allen push_vertical. */
export type PushAngle = "flat" | "incline" | "decline" | "vertical";
/** Läufer-Art 1–7 (F111, D-123). Merkmal einer Übung: 1–6. 7 nur Mobility. */
export type RunnerSlotType = 1 | 2 | 3 | 4 | 5 | 6 | 7;
/** Arten, die einen Kraftplatz belegen dürfen (Art 7 nie). Art 5 (Schienbein) bekommt seit
 *  23.12.2026 einen kleinen Platz (template-runner.ts), erkannt am Muskel. */
export type StrengthRunnerSlotType = 1 | 2 | 3 | 4 | 6;
/** Schonbereiche (E6 4.9 BODY_AREAS, ankle angehängt). */
export type BodyArea =
  | "shoulder"
  | "elbow"
  | "wrist"
  | "neck"
  | "lower_back"
  | "hip"
  | "knee"
  | "ankle";
export type SlotRole = "main" | "secondary" | "accessory";
export type RunPlacement = "split" | "combine" | "extra";
/** Laufklasse (F43). counts_as_hard = moderate oder hard. */
export type IntensityClass = "easy" | "moderate" | "hard";
/** Volumen-Ebene. legs_front/legs_back ersetzen legs bei geteilten Beinen (F106, G-1).
 *  core enthält hip_flexors; calves enthält tibialis (W-10). glutes → legs bzw. legs_back. */
export type VolumeGroup =
  | "chest"
  | "back"
  | "shoulders"
  | "legs"
  | "legs_front"
  | "legs_back"
  | "arms"
  | "core"
  | "calves";
/** Vorlage einer Krafteinheit (R-F26-01). */
export type SessionTemplateKey =
  | "fb_a"
  | "fb_b"
  | "fb_c"
  | "fb_light"
  | "upper"
  | "lower_heavy"
  | "lower_light"
  | "push"
  | "pull"
  | "legs_heavy"
  | "legs_light"
  | "runner_strength";
/** Ort eines Tages. */
export type Place = "gym" | "home" | "outdoor";
export type PlyoContactClass = "low" | "high" | "drop";
/** Sicherheitszustand aus F100 (Quelle siehe A2-abgleich L-06). */
export type SafetyState = "none" | "stop_and_check";
export type PrimaryGoal =
  | "muscle_gain"
  | "strength"
  | "fat_loss"
  | "general_fitness"
  | "endurance_running";

/** Eingang von planTemplate. Baut nur planner-profile.ts; nie aus Tool-Argumenten. */
export interface PlannerProfile {
  /** own_plan → nur Analysemodus (F78). */
  path: "arnold_plan" | "own_plan";
  modules: {
    strength: boolean;
    running: boolean;
    mobility: boolean;
    morning_routine: boolean;
    mobility_sessions: boolean;
  };
  primary_goal: PrimaryGoal;
  /** höchstens 3. */
  secondary_goals: PrimaryGoal[];
  strength_level: Level | null;
  /** Level of the weekly sets alone (Kevin 23.12.2026); absent = `strength_level`. */
  volume_level?: Level;
  /** D-161; ohne Antwort aus recent/pause abgeleitet, sonst null. Stufe nach LAST_TRAINING_TO_STAGE (U-b-37). */
  strength_last_training:
    "current" | "lt3m" | "3to12m" | "gt12m" | "never" | null;
  /** Abgeleitet: keine Läufe und kein Krafttraining in den letzten 3 Monaten (F109-03); null = unbekannt. */
  inactive_3m: boolean | null;
  /** Trainingstage gesamt (D-020). Bei extra: Krafttage (F104-01), Gesamttage dann in `days_total`. */
  days_per_week: number;
  /** Feste Wochentage; null = frei. */
  training_days: IsoWeekday[] | null;
  /** F13: Tage wechseln wöchentlich (Schicht); null = nicht gefragt. */
  days_change_weekly: boolean | null;
  /** Richtwert je Kraft- oder Kombi-Einheit, 20–150 min. */
  session_minutes: number;
  /** Pflicht bei Kraft plus Laufen (D-021); null → onboarding: needs_input, rebuild: Annahme split. */
  run_placement: RunPlacement | null;
  /**
   * Trainingstage gesamt der Einrichtung (Kevin 09.12.2026, `dayBudgetOf`), nur bei Kraft plus
   * Laufen mit genannter Aufteilung: dann ist `days_per_week` die Zahl der Krafttage, `run_placement`
   * `extra` und `runs_with_strength` die Läufe nach Kraft. Fehlt = alte Lesart (days_per_week wie oben).
   */
  days_total?: number;
  /** Läufe nach dem Krafttraining am selben Tag (kein eigener Tag), nur mit `days_total`. */
  runs_with_strength?: number;
  /**
   * 22.12.2026: Studio und Zuhause gewählt, zuhause fehlen Geräte für ein Wochenmuster, kein Ort je Tag:
   * Das Krafttraining ist fürs Studio geplant (`environment` ist dann `gym`), die Plankarte sagt es.
   */
  strength_at_gym_for_bare_home?: true;
  /** R-F2-12: Wunsch zum Vorrang (geänderte Eingabe, keine Ausnahme). */
  priority_override: Priority | null;
  environment: "gym" | "home" | "outdoor" | "mixed";
  /** F107: Ort je Wochentag bei mixed; null = kleinster gemeinsamer Gerätebestand. */
  place_by_weekday: Partial<Record<IsoWeekday, Place>> | null;
  /** Geräte zuhause/draußen; Studio = alles. */
  equipment: string[];
  split: "auto" | "full_body" | "upper_lower" | "push_pull_legs" | "body_part";
  /** Schwerpunktgruppen (Namen aus MUSCLE_GROUPS), höchstens 3. */
  focus_muscle_groups: string[];
  /** 05.12.2026: finer parts of a focus (back_width, shoulders_rear, biceps ...); fehlt = ganze Gruppe. */
  focus_detail?: string[];
  /** E5 B09b: gewünschte Krafttage; null/fehlt = kein Wunsch (VA-4, OR-52). */
  strength_days_wish?: number | null;
  preferred_exercise_ids: string[];
  /** Im Plan hart verboten (avoided_exercise). */
  avoided_exercise_ids: string[];
  /**
   * Stable spread of equal candidates: a short digest of the verified user,
   * never the identity itself. Absent = the old order (by exercise id).
   * Only decides between exercises the ranking cannot tell apart.
   */
  variation_seed?: string;
  protect_areas: BodyArea[];
  /** F100: vorübergehend geschonte Bereiche (wirken wie protect_areas bis Ablauf, 14 Tage). */
  protect_areas_temp: BodyArea[];
  /** F100: stop_and_check → warning_sign_active (hard), kein Gerüst. */
  safety_state: SafetyState;
  /** Alltag, auch ohne Mobility (D-163). */
  job: "sitting" | "moving" | "physical" | "mixed" | null;
  /** null = keine Altersregel. Unter 18 → age_below_minimum. Ab 65 → Schutzregeln. */
  age_years: number | null;
  /**
   * Startlast (M5, 09.12.2026), optional: je Übung mit Gewichtstabelle, deren Startgewicht für diesen Nutzer
   * unter dem Leergewicht des Geräts liegt (die leere Stange wiegt 20 kg), die höchste Wiederholungszahl
   * (0–29), bei der das Gerät noch erreicht wird. Der Planer zieht eine Übung nach hinten, deren Platz
   * mehr Wiederholungen hat. Fehlt das Feld oder die Übung darin, wird nicht geprüft.
   */
  start_load_reach?: Record<string, number>;
  /**
   * Beginners only: the user named enough pull-ups or does them in training
   * (`pullUpTooHard`). Absent = not known, then none is planned.
   */
  pull_ups_known?: true;
  /** Gesundheitshinweis bestätigt (nur Textversion, D-170); null → missing_required_input. */
  health_notice: { text_version: string; adult_confirmed: true } | null;
  /** „Nur Maschinen“ im Studio (`fitsMachineWish`); fehlt = alles, was das Studio hat. */
  machines_only?: true;
  /** R-F64-07, Standard true. */
  supersets_allowed: boolean;
  /** R-F110-06. Quelle: TrainingSchema.short_rests_by_choice (W1-03, optional); null = nicht gesagt, gilt als false. */
  short_rests_by_choice: boolean | null;
  /** Quelle: TrainingSchema.cardio_finisher_wanted (W1-03, optional), gesetzt über set_cardio_finisher; null = Standard. */
  cardio_finisher_wanted: boolean | null;
  /** F94: bisherige Ausdauerminuten je Woche bei Abnehmen; null = unbekannt. */
  current_cardio_minutes_week: number | null;
  /** Laufteil; null ohne Modul Laufen. */
  run: {
    /** RunGoal aus run-contract.ts (geschlossene Liste). */
    goal: RunGoal;
    race_date: string | null;
    /** > 21,1 → race_beyond_half_marathon (hard). null = kein Wettkampf. */
    race_distance_km: number | null;
    runs_per_week: number | null;
    long_run_weekday: IsoWeekday | null;
    /** Laufwochentage des Nutzers (05.12.2026); fehlt oder null = frei. */
    run_weekdays?: IsoWeekday[] | null;
    base_minutes_per_week: number | null;
    longest_run_4w_min: number | null;
    /** D-081, F101: Obergrenze langer Lauf; null = max(session_minutes, 90). */
    long_run_minutes_max: number | null;
    /** R-F101-05: Nutzer nennt feste Grenze; null = weich. */
    long_run_minutes_firm: boolean | null;
    run_level: Level | null;
    run_gap: "none" | "lt3m" | "3to12m" | "gt12m" | "never" | null;
    /** Laufziele der Karte (fit, schneller, länger); fehlt = keine Angabe. */
    aims?: Array<"fitness" | "faster" | "longer">;
    /**
     * Tester round 2 (09.12.2026): more than 10 runs in the last three
     * months (`background.recent` gt10) = true, fewer or none = false;
     * absent or null = unknown.
     */
    runs_regularly?: boolean | null;
    /**
     * Months of running as the setup's answer names them at least (12 or 36,
     * null = under a year or not said). Sets the run lengths of the plan the
     * way the run week reads them (`runLengthLevelOf`); absent = a plan from
     * before 26.12.2026, whose lengths stay as they were built.
     */
    experience_months?: number | null;
    /** Kevin 23.12.2026: the user said yes to jumps; absent = not asked or no. */
    jumps?: boolean;
  } | null;
  /** Mobility-Teil; null ohne Mobility. */
  mobility: {
    /** MobilityArea, inkl. feet und adductors, höchstens 10. */
    stiff_areas: string[];
    morning_minutes: 5 | 10 | 15 | null;
    /** Wochentage der Morgenroutine aus MobilityMorningPref.weekdays; null = täglich bzw. nicht gewählt. */
    morning_weekdays: IsoWeekday[] | null;
    sessions_per_week: number | null;
    sessions_minutes: 15 | 20 | 30 | null;
    placement: "own_days" | "after_strength" | "arnold_decides" | null;
  } | null;
}

/** Änderungen am Profil (Konfliktoptionen, profile_changes beim Neubau, 9.1). */
export interface PlannerProfilePatch {
  days_per_week?: number;
  /** Krafttage innerhalb von days_per_week, nur mit Kraft und Laufen. */
  strength_days_per_week?: number;
  training_days?: IsoWeekday[] | null;
  session_minutes?: number;
  run_placement?: RunPlacement;
  priority_override?: Priority | null;
  split?: PlannerProfile["split"];
  place_by_weekday?: PlannerProfile["place_by_weekday"];
  supersets_allowed?: boolean;
  run?: Partial<
    Pick<
      NonNullable<PlannerProfile["run"]>,
      | "runs_per_week"
      | "long_run_weekday"
      | "long_run_minutes_max"
      | "long_run_minutes_firm"
    >
  >;
}

/** Eingang von planWeek. Der Planer kennt kein „heute“ außer diesen Werten (R-F102-01). */
export interface PlannerState {
  week_start_local: string;
  today_local: string;
  plan_start_date: string;
  /** Erledigte Einheiten seit Planstart, je Modul. */
  completed: { strength: number; runs: number; mobility: number };
  days_to_race: number | null;
  /** Tage seit dem letzten Rennen (Sperre X+1 … X+n, G-8); null = keins. */
  days_since_race: number | null;
  last_race_distance: "5k" | "10k" | "half_marathon" | null;
  longest_30d_min: number | null;
  last_week_run_minutes: number | null;
  strength_gap_days: number | null;
  run_gap_days: number | null;
  /** G-8: erster Tag der ersten Version mit Laufmodul bzw. Wiedereinstieg; Tag 0–27 gesperrt. */
  run_block_start_date: string | null;
  /** 3:1-Zähler der Laufwoche (1–4); null = unbekannt. */
  run_build_week: number | null;
  weeks_since_lighter_week: number | null;
  days_since_lighter_week: number | null;
  /** U-a-38: Kalenderwochen seit erstem Bein-Krafttag der Version; Neustart nach Kraftpause > 28 Tage. */
  leg_block_week: number | null;
  /** U-b-40: Woche im Sprungblock (1–12, danach 4 Wochen Pause); null = kein Block. */
  plyo_block_week: number | null;
  /** Bestätigte leichtere Woche: strength = A1/A2/A4, overload = A3 (F69). */
  lighter_week: null | "strength" | "overload";
}

/** Planer-Merkmale einer Übung (D-007: Tabelle im Analytics-Code, kein Katalogfeld). */
export interface ExerciseTraits {
  exercise_id: string;
  /** Explizit aus der Tabelle; Ableitung (E3 2.2) nur für eigene Übungen. */
  pattern: Pattern;
  /** Tabelle; eigene Übung ohne Eintrag: high bei Beinmuskel in primary (Isolation und Halten weniger) oder kind ≠ strength, sonst none. */
  leg_damage: LegDamage;
  /** Bereichsbelastung; fehlt = niedrig. reviewed = fachlich geprüft (E3-10). */
  area_load: Partial<
    Record<BodyArea, { level: "medium" | "high"; reviewed: boolean }>
  >;
  core_type: CoreType | null;
  /** Läufer-Arten der Übung (1–6); leer = keine. Kraftplätze nutzen nur 1, 2, 3, 4, 6. */
  runner_slot_types: RunnerSlotType[];
  /** seconds, wenn hold_s gesetzt ist; sonst reps. */
  measure: "reps" | "seconds";
  /** Richtwert Haltezeit je Satz (je Seite bei einseitig), 15–60 (Rumpf bis 45, Carry bis 60 nach HOLD_*); null bei reps. */
  hold_s: number | null;
  /** Sprungkontakte; null ohne Sprung. Kontakte je Satz = Wdh. × contacts_per_rep (× 2 einseitig). */
  plyo: { contact_class: PlyoContactClass; contacts_per_rep: number } | null;
  delt_head: DeltHead | null;
  push_angle: PushAngle | null;
  /** Nur bei pattern isolation_upper, sonst null: shoulder = primary_muscles enthält shoulders (ohne scapular-push-up); arms = Bizeps, Trizeps, Unterarm; sonst chest_back. Schulter- und Arm-Plätze filtern hierüber, nicht über isolation_upper allein. */
  isolation_group: "shoulder" | "arms" | "chest_back" | null;
  /** Darf main sein (AB-09). */
  main_ok: boolean;
  /** mechanic compound. */
  compound: boolean;
  /** execution_mode unilateral oder alternating: Ausführungszeit doppelt (F63). */
  unilateral: boolean;
  /** Langhantel/Rack: Wechselzeit 1,5 statt 1,0 min. */
  long_setup: boolean;
  /** true ohne Tabelleneintrag (eigene Übung); nur für Hinweise. */
  derived: boolean;
}

/** Katalogzeile, wie der Planer sie sieht (aus ArnoldExercise, keine Server-Typen). */
export interface PlannerExercise {
  exercise_id: string;
  name_de: string;
  status: "active" | "retired";
  family_key: string;
  muscle_group: string;
  primary_muscles: string[];
  secondary_muscles: string[];
  mechanic: "compound" | "isolation" | null;
  /** strength, plyometric, power … (F72-05: kind ≠ strength gesperrt bei Knie/Hüfte/LWS/Sprunggelenk). */
  kind: string | null;
  level: string | null;
  needs: string[];
  default_execution_mode: string | null;
}

/** Eingang je Planposition für Zählungen und Beinlast. */
export interface CountedItem {
  exercise_id: string;
  /** Arbeitssätze; null = unbekannt. */
  sets: number | null;
  /** Ziel-RIR; null = unbekannt (gilt wie RIR ≤ 2). Bei Halteübungen null ohne Wirkung. */
  target_rir: number | null;
  /** Wiederholungen oben (für Sprungkontakte); null = unbekannt. */
  reps_max: number | null;
  /** Haltezeit-Ziel; Haltesatz zählt als Arbeitssatz (HOLD_WORKING_SET_SHARE). */
  target_seconds: number | null;
  /** Aufwärm-Drill (Mobility): Kontakte zählen für die Stufe, nicht für Strafpunkte (E3-7). */
  warmup_drill: boolean;
}

/** Beinlast eines Tages (F27). */
export interface LegLoad {
  /** unbekannt → heavy (R-F27-05). */
  level: LegLoadLevel;
  /** Ganze Arbeitssätze mit Beinmuskel in primary_muscles; calves, tibialis, hip_flexors nie. */
  leg_sets: number | null;
  plyo_contacts: { low: number; high: number; drop: number } | null;
  /** Eine high-Übung mit RIR ≤ 2 ist dabei (macht heavy). */
  high_damage_low_rir: boolean;
  unknown: boolean;
  /** z. B. "leg_sets_ge_6", "high_damage_rir", "plyo_low_gt_40", "plyo_high", "unknown_sets". */
  reasons: LegLoadReason[];
}

/** Zählfunktionen (set-count.ts). */
export declare function volumeGroupOf(
  muscle: string,
  legSplit: boolean,
  chain?: "front" | "back",
): VolumeGroup | null;
export declare function legSetsOf(
  items: readonly CountedItem[],
  muscles: (id: string) => { primary: string[] },
): number | null;
export declare function fractionalSets(
  items: readonly CountedItem[],
  muscles: (id: string) => { primary: string[]; secondary: string[] },
  legSplit: boolean,
): Partial<Record<VolumeGroup, number | null>>;

export type PlannerNoticeCode =
  | "assumed_run_placement_split"
  | "modules_exceed_days"
  | "beginner_days_capped"
  | "secondary_goal_dropped_time"
  | "superset_for_time"
  | "slot_dropped_no_candidate"
  | "run_dropped_no_light_day"
  | "downgraded_for_spacing"
  | "unit_dropped_for_spacing"
  | "focus_bonus_halved" // R-F20-02: more than two focus groups (OR-33)
  | "run_walk_capped" // R-F96-02: more than RUN_WALK_SESSIONS_PER_WEEK (OR-37)
  | "runs_over_week_limit" // F46, U-a-42: minimum durations exceed the week limit (OR-37)
  | "runner_strength_dropped_time" // R-F9-03: runner_strength falls away for time (VA-4, OR-52)
  | "days_capped_fixed_weekdays" // fixed weekdays cut the training days (VA-4, OR-52)
  | "combine_run_moved_short_session" // K3 (OR-51): combine below 40 min, the run moves to a free day (VA-4, OR-52)
  | "race_day_units_dropped" // B-01 (W2-09b): the race day holds the race only (G-13, R-F103-01)
  | "race_eve_strength_dropped" // B-03, K1 (W2-09b): no strength or cardio on X−1 (R-F103-02)
  | "post_race_run_dropped" // B-06 (W2-09b): no run on X+1 (R-F103-03)
  | "taper_strength_dropped" // B-04 (W2-09b): running priority, 1 strength unit per taper week (R-F40-03)
  | "taper_run_dropped" // K2 (W2-09b, OR-51): an easy run falls away to reach the taper factor
  | "pattern_week_uncovered" // OR-53 Nr. 2 (W2-09b): a weekly pattern has no candidate
  | "split_wish_fallback" // OR-53 Nr. 3 (W2-09b): the wished split falls back to full body
  | "focus_margin_unreachable" // OR-53 Nr. 8 (W2-09c): the focus misses median + margin for structural reasons (U-a-10)
  | "strength_days_wish_raised" // OR-61 Nr. 2 (W2-09d): fat loss keeps 2 strength days against a wish of 1 (R-F9-04, R-F73-01)
  | "ramp_below_range" // OR-61 Nr. 3 (W2-09d): ramp week, 2 sets per exercise put T below range_min (R-F24-01)
  | "preferred_exercise_not_placed" // W3-09c2 (OR-79, R-F31): a wish no slot of the week holds; data exercise_id, reason weekly_pattern | no_fitting_slot
  | "group_frequency_unreachable"; // W3-09c (OR-73): a beginner's main group stays below two sessions for structural reasons (R-F70-04); data group, sessions, required

/** Ergebnis von planTemplate: stabil, mit dem Plan gespeichert (D-004, R-F13-01). */
export interface WeekTemplate {
  planner_version: string;
  mode: PlannerMode;
  /** ok; needs_input = Pflicht fehlt (kein Gerüst); conflict = jedes Gerüst verletzt eine harte Regel (G-6). */
  status: "ok" | "needs_input" | "conflict";
  /** Fehlende Pflichtfelder (Feldpfade wie requiredFieldsFor). */
  missing: string[];
  /** Nur bei conflict. code = verletzter Prüfcode; options und options_de gleich lang. */
  conflicts: Array<{
    code: PlanRuleCode;
    detail_de: string;
    options: PlannerProfilePatch[];
    options_de: string[];
  }>;
  priority: Priority;
  /** z. B. "goal_strength_no_race" (R-F2-11, Auffangregel U-a-45). */
  priority_reason: PriorityReason;
  levels: { strength: Level | null; run: Level | null };
  /** Genau 7 Einträge, Montag bis Sonntag. */
  days: TemplateDay[];
  sessions: SessionTemplate[];
  runs: RunSlot[];
  /** Eigene Cardio-Einheiten (F94, K-H; AB-60); leer, wenn Läufe und Cardio-Abschluss das Ziel decken. */
  cardio: CardioSlot[];
  mobility: MobilitySlot[];
  /** Geteilte Beine (F106): legs_front/legs_back statt legs. */
  leg_split: boolean;
  /** Je Gruppe: geplantes T, erlaubte Toleranz [T−d, min(T+d, 20)], F19-Spanne. */
  weekly_sets: Partial<
    Record<
      VolumeGroup,
      {
        target: number;
        allowed_min: number;
        allowed_max: number;
        range_min: number;
        range_max: number;
      }
    >
  >;
  /** F21 (Summe beider Ketten bei leg_split), F55, F89. */
  leg_sets_per_week: number | null;
  calf_sets_per_week: number | null;
  core_sets_per_week: number | null;
  /** F44 (Rennen nicht gezählt), F83. */
  max_hard_runs: number;
  max_hard_units_week: number;
  /** HEAVY_DAYS_MAX_WITH_RUNS (2, running 1); null bei reiner Kraft (U-b-34). */
  heavy_days_max: number | null;
  /** F94: target; planned = Läufe + Abschluss + eigene Einheiten (harte Minuten × 2); gap = max(0, target − planned). null ohne Abnehmen. */
  cardio_minutes_week: { target: number; planned: number; gap: number } | null;
  assumptions: Array<{
    field: string;
    assumed: string | number | boolean;
    reason_code: AssumptionReason;
  }>;
  /** F99: reason_code aus geschlossener Liste, priority 1 höchstens 5, text_de ≤ 140 Zeichen. */
  decisions: Array<{
    reason_code: DecisionReason;
    priority: 1 | 2;
    text_de: string;
    data: Record<string, string | number | boolean | null>;
  }>;
  /** Planer-Ausgaben, keine Prüfcodes. */
  notices: Array<{
    code: PlannerNoticeCode;
    data: Record<string, string | number | boolean | null>;
  }>;
  feasibility: {
    level: "ok" | "tight" | "unrealistic";
    codes: FeasibilityCode[];
    options_de: string[];
  };
}

export interface TemplateDay {
  weekday: IsoWeekday;
  /** mobility_only zählt als Ruhetag (D-023); cardio = Tag mit eigener Cardio-Einheit (zählt als Trainingstag, G-3). */
  kind:
    "rest" | "strength" | "run" | "strength_run" | "cardio" | "mobility_only";
  /** Obergrenze für leg_load_above_skeleton. */
  leg_load: LegLoadLevel;
  /** Geplante ganze Beinsätze (G-2). */
  leg_sets: number;
  place: Place | null;
  session_key: string | null;
  run_slot_ids: string[];
  cardio_slot_ids: string[];
  mobility_slot_ids: string[];
  /** F52; balanced: Kraft zuerst (U-a-39). */
  order: "strength_first" | "run_first" | null;
}

export interface SessionTemplate {
  /** S1, S2 …; Bindung an session_id über StoredScaffold.bindings. */
  session_key: string;
  template: SessionTemplateKey;
  /** Nie nummeriert (session_names_numbered). */
  name_de: string;
  weekday: IsoWeekday | null;
  leg_load: LegLoadLevel;
  /** true bei runner_strength: zählt nicht als Krafttag (F15/F18) und nicht für die Wochenpflicht (G-12). */
  supplementary: boolean;
  /** Wellentag; top_backoff nur an A (U-a-26). */
  wave_day: "A" | "B" | null;
  /** In Reihenfolge; Platz 1 ist main. */
  slots: SessionSlot[];
  /** 5, gekürzt 2, runner_strength 0 (+2 bei high-Hauptübung und session_minutes > 60). */
  general_warmup_min: number;
  budget_min: number;
  planned_min: number | null;
  cardio_finisher_min: number | null;
  mobility_after_min: number | null;
  /** combine: clamp(25, 20, 30), Wunsch bis 45; zählt mit +5 min Wechsel. */
  combine_run_min: number | null;
  /** Nur bei session_minutes < 30 oder Zeitnot (U-a-25); nie mit der Hauptübung beim Kraftziel. */
  superset_pairs: Array<[string, string]>;
}

export interface SessionSlot {
  /** z. B. "S1-1", im Gerüst eindeutig. */
  slot_id: string;
  /** main/secondary, der nach der Zeitrechnung im Gerüst steht (U-a-4) → main_slot_unfilled. */
  required: boolean;
  /** Fällt bei Zeitnot von unten weg (F28). */
  optional: boolean;
  pattern: Pattern;
  role: SlotRole;
  sets_min: number;
  sets_max: number;
  sets_target: number;
  /** null bei Halteübung. */
  reps_min: number | null;
  reps_max: number | null;
  /** Haltezeit-Ziel; null bei reps (R-Z-01). */
  target_seconds: number | null;
  /** 0 … TARGET_RIR_MAX (4); null bei Halteübung (U-b-42). */
  target_rir: number | null;
  /** F36; Supersatz: SUPERSET_INTRA_REST_S. */
  rest_s: number;
  set_scheme: "straight" | "top_backoff";
  /** Aufwärmsätze (nur main), 2–3 nach F38; sonst 0. */
  warmup_sets: number;
  /** D-075, R-F111-03; light-Plätze höchstens medium. */
  leg_damage_max: LegDamage;
  runner_slot_type: StrengthRunnerSlotType | null;
  filter: {
    patterns: Pattern[];
    roles_ok: SlotRole[];
    core_types: CoreType[] | null;
    delt_heads: DeltHead[] | null;
    /** Push-Platz „anderer Winkel“: push_angle muss sich von diesem Platz unterscheiden. */
    push_angle_differs_from: string | null;
    measure: "reps" | "seconds" | null;
    /** Bereiche, in denen area_load high (geprüft oder ungeprüft) ausgeschlossen ist. */
    exclude_high_area: BodyArea[];
    /** F72-05: kind ≠ strength gesperrt (Schonbereich knee, hip, lower_back, ankle). */
    exclude_jumps_and_fast_lifts: boolean;
    place: Place | null;
    unilateral: boolean | null;
    main_ok: boolean | null;
    /** Höchste erlaubte Katalog-Stufe (level ≤ Erfahrung). */
    level_max: Level | null;
    /** OR-38 (VA-3), optional: `isolation_upper` only from these groups (4.2); null = any. */
    isolation_groups?: Array<"shoulder" | "arms" | "chest_back"> | null;
    /** OR-38: at least one of these muscles in `primary_muscles` (Trizeps, Bizeps). */
    primary_muscles_any?: string[] | null;
    /** OR-38: unilateral execution or a machine (fb_b slot 4). */
    unilateral_or_machine?: boolean;
    /** OR-38: squats must be unilateral; other patterns pass (lower_heavy 3). */
    squat_unilateral_only?: boolean;
    /** OR-38: allowed `leg_damage` values (lower_light 2: medium only). */
    leg_damage_in?: LegDamage[] | null;
    /** OR-38: exercises the template excludes (lower_light 3: no nordic-curl). */
    exclude_ids?: string[];
  };
  superset_with: string | null;
  /** W2-09c (OR-53 Nr. 1), optional: representative exercise of the slot when the template was built. */
  representative_id?: string | null;
  /** W2-09c (OR-53 Nr. 1), optional: fractional credit per set and group of the representative (F22); the week counts T with it. */
  group_credits?: Partial<Record<VolumeGroup, number>>;
}

export interface RunSlot {
  run_slot_id: string;
  weekday: IsoWeekday | null;
  /** RunType aus run-contract (append-only). */
  run_type: string;
  intensity_class: IntensityClass;
  counts_as_hard: boolean;
  /** Schlüsseleinheit: zählt für Abstände, nicht für harte Einheiten. */
  long: boolean;
  /** Rennen: fester Tag, für Abstände hart, nicht für hard_runs/hard_units (G-13). */
  is_race: boolean;
  /** hart, lang oder locker ≥ 75 min. */
  leg_demanding: boolean;
  minutes_min: number;
  minutes_max: number;
  /** Laufbudget (U-b-5): normale Läufe session_minutes, langer Lauf long_run_minutes_max bzw. max(session_minutes, 90). */
  budget_min: number;
  /** after_strength nur hinter K-0/K-l (combine). Der Planer erzeugt nie same_day_split. */
  placement: "own_day" | "after_strength";
  after_session_key: string | null;
}

/** Eigene Cardio-Einheit (AB-60); gespeichert in plan_cardio_sessions. */
export interface CardioSlot {
  cardio_slot_id: string;
  weekday: IsoWeekday | null;
  /** CARDIO_SESSION_MIN 30–45 (Speicher 10–90). */
  minutes: number;
  /** hard: höchstens 1 je Woche, nicht bei Anfängern/Inaktiven in den ersten 4 Wochen; zählt für hard_units und Abstände wie ein harter Lauf. */
  intensity: "easy" | "moderate" | "hard";
  counts_as_hard: boolean;
  /** frei wählbar; Planer-Standard nach Ort und Gelenkschonung (z. B. bike bei Schonbereich knee). */
  modality: "bike" | "cross_trainer" | "rowing" | "walking" | "other";
}

export interface MobilitySlot {
  mobility_slot_id: string;
  kind: "morning" | "session" | "after_strength" | "warmup";
  /** Bei warmup: wovor (F93). */
  before: "run" | "leg_day" | "strength" | "hard_run" | null;
  weekdays: IsoWeekday[];
  minutes: number;
  /** D-103, F111-02: je ≥ 1 Übung Wade/Sprunggelenk und Hüftbeuger/Hüfte (Art 7) bei Kraft plus Laufen. */
  require_runner_type_7: boolean;
  /** O3: ≥ 1 Übung aus Bereich feet (Morgenroutine, Einheit; ohne Mobility im Laufaufwärmen). */
  require_feet: boolean;
  /** Vor dem Training nur flow, reps oder hold ≤ 30 s je Seite (U-b-13). */
  pre_training: boolean;
  /** Bereiche nach Vorrang (stiff_areas inkl. feet, adductors). */
  areas: string[];
}

/** Ergebnis von planWeek: eine konkrete Woche (gespeichert nur die Standardwoche). */
export interface WeekScaffold {
  planner_version: string;
  week_start_local: string;
  modifiers: Array<
    | "partial_week"
    | "ramp"
    | "run_deload"
    | "lighter_strength"
    | "lighter_overload"
    | "taper"
    | "reentry_strength"
    | "reentry_run"
    | "post_race"
    | "run_walk"
    | "first_28_days"
    | "inactive_start"
    | "start_low_volume" // W2-09b (B-16): R-F7-02 physical job, R-F6-02 run beginner, first 4 weeks
  >;
  days: DayPlan[];
  /** Woche: 0 in den ersten 28 Tagen, Wiedereinstieg, Lauf-Geh, Inaktive (4 Wochen). */
  max_hard_runs: number;
  /** Woche: −1 bei Entlastung/Taper/Wiedereinstieg (≥ 1), 0 harte Läufe bei overload. */
  max_hard_units_week: number;
  /** Ohne Rennen. */
  hard_units_planned: number;
  /** Wochen-T je Gruppe (G-22). */
  weekly_sets_target: Partial<Record<VolumeGroup, number>>;
  /** Standard: min(max(x, min(6, caps)), caps); modifiziert: max(round_half_up(x·f), 3) bzw. 0 ohne Krafttag. */
  leg_sets_week: number | null;
  planned_load_au: number | null;
  /** W2-09b: what the week dropped or capped (race, X−1, X+1, taper, run-walk, run limits). */
  notices?: Array<{
    code: PlannerNoticeCode;
    data: Record<string, string | number | boolean | null>;
  }>;
}

export interface DayPlan {
  date_local: string;
  weekday: IsoWeekday;
  kind: TemplateDay["kind"];
  leg_load: LegLoadLevel;
  strength: {
    session_key: string;
    slots: Array<
      Pick<
        SessionSlot,
        | "slot_id"
        | "sets_target"
        | "target_rir"
        | "rest_s"
        | "target_seconds"
        | "set_scheme"
      >
    >;
    planned_min: number | null;
    /** W2-09c, optional: the combined run of this week (taper factor, dropped on X+1); absent = the session's combine_run_min. */
    combine_run_min?: number | null;
  } | null;
  runs: Array<{
    run_slot_id: string;
    run_type: string;
    minutes: number;
    counts_as_hard: boolean;
    long: boolean;
    is_race: boolean;
    downgraded: boolean;
  }>;
  cardio: Array<{
    cardio_slot_id: string;
    minutes: number;
    intensity: CardioSlot["intensity"];
    modality: CardioSlot["modality"];
    downgraded: boolean;
  }>;
  mobility_slot_ids: string[];
  /** vor plan_start_date oder vor today in der Teilwoche. */
  skipped: boolean;
}

/** Inhalt von plan_versions.week_scaffold (jsonb). */
export type StoredScaffold =
  | {
      format: 1;
      kind: "planned";
      planner_version: string;
      rules_version: string;
      session_time_version: string;
      /** sha256 über kanonisches JSON von profile (R-F77-01). */
      inputs_hash: string;
      profile: PlannerProfile;
      template: WeekTemplate;
      /** planWeek(template, standardStateFor(template, plan_start_local)): ohne Entlastung, Taper, Wiedereinstieg. */
      standard_week: WeekScaffold;
      /** = standard_week.planned_load_au. Unabhängig von Entlastung, Taper, Ausnahmen; Mobility 0 AU. */
      reference_load_au: number | null;
      /** Schlüssel mit Präfix, damit sich die Räume nicht berühren: "s:<session_key>", "r:<run_slot_id>", "c:<cardio_slot_id>", "m:<mobility_slot_id>" → session_id der Planversion. */
      bindings: Record<string, string>;
      /** Harte Befunde (`findingKey`), die Arnold oder das Modell gebaut hat, nicht der Nutzer; fehlt = keine. */
      built_in_findings?: string[];
      /** Neubau mit den Tagen, die der Nutzer im vorigen Plan gewählt hat; bis zur ersten Änderung. */
      kept_days?: {
        /** Mindestens ein Tag wurde übernommen: die Lage ist seine Wahl. */
        taken: boolean;
        /** Was ihm dazu gesagt wird. */
        notes: string[];
      };
      created_at_utc: string;
    }
  | {
      format: 1;
      kind: "analysis";
      reason: "own_plan" | "imported";
      planner_version: string;
      created_at_utc: string;
    };

export declare function planTemplate(
  profile: PlannerProfile,
  mode: PlannerMode,
  catalog: readonly PlannerExercise[],
): WeekTemplate;
/**
 * OR-47, VA-4 (W2-09a): the profile carries race distance, age, inactive_3m,
 * job and strength_last_training. B-08 (W2-09b): it is required; without it
 * planWeek throws (fail closed).
 */
export declare function planWeek(
  template: WeekTemplate,
  state: PlannerState,
  profile: PlannerProfile,
): WeekScaffold;
export declare function traitsOf(exercise: PlannerExercise): ExerciseTraits;
export declare function legLoadOfDay(
  items: readonly CountedItem[],
  traits: (id: string) => ExerciseTraits,
  muscles: (id: string) => { primary: string[] },
): LegLoad;
export declare function candidatesFor(
  slot: SessionSlot,
  profile: PlannerProfile,
  catalog: readonly PlannerExercise[],
  usedRunnerTypesThisWeek: readonly StrengthRunnerSlotType[],
): Candidate[];
export interface Candidate {
  exercise_id: string;
  name_de: string;
  why: string[];
}
/** Zustand der Standardwoche: rein, ohne Uhr. Liegt in planner/week.ts (W2-07). */
export declare function standardStateFor(
  template: WeekTemplate,
  plan_start_local: string,
): PlannerState;

/** Check codes of class hard (22): only Kevin's guard rails ("Leitplanken statt Rezept", 05.12.2026) and data rules. */
export const PLAN_RULE_CODES_HARD = [
  "missing_required_input",
  "age_below_minimum",
  "days_total_exceeded",
  "fixed_day_violated",
  "no_rest_day",
  "rep_range_missing",
  "avoided_exercise",
  "equipment_impossible",
  "unknown_exercise",
  "warning_sign_active",
  "race_beyond_half_marathon",
  "run_inside_heavy_leg_session",
  "strength_sessions_mismatch",
  "run_sessions_mismatch",
  "fewer_days_than_skeleton",
  "hard_run_after_heavy_legs",
  "hard_run_same_day_heavy_legs",
  "long_run_next_to_heavy_legs",
  "leg_load_above_skeleton",
  "time_budget_exceeded",
  "hard_run_before_heavy_legs",
  "long_run_before_heavy_legs",
] as const;

/** Check codes of class overridable (1): the user's own protected areas. */
export const PLAN_RULE_CODES_OVERRIDABLE = ["protect_area_high_load"] as const;

/** Check codes of class hint (70). */
export const PLAN_RULE_CODES_HINT = [
  "main_slot_unfilled",
  "main_not_first",
  "main_in_superset",
  "hard_run_forbidden",
  "session_names_numbered",
  "pattern_week_missing",
  "no_compound",
  "hard_runs_too_close",
  "hard_run_next_to_long_run",
  "hard_run_in_combine",
  "hard_runs_exceeded",
  "hard_units_exceeded",
  "weekly_sets_out_of_tolerance",
  "focus_not_emphasised",
  "rir_zero_main_lift",
  "top_backoff_beginner",
  "plyometric_beginner",
  "beginner_strength_sessions_exceeded",
  "beginner_days_exceeded",
  "beginner_group_frequency_low",
  "easy_run_same_day_heavy_legs",
  "easy_run_after_heavy_too_long",
  "heavy_legs_back_to_back",
  "plyo_before_hard_run",
  "race_after_heavy_legs",
  "strength_day_before_race",
  "max_days_in_row_exceeded",
  "beginner_days_capped",
  "runs_below_wish",
  "run_off_wished_day",
  "time_budget_long",
  "weekly_sets_below_minimum",
  "volume_below_range",
  "session_group_overload",
  "session_sets_max",
  "heavy_leg_sets_range",
  "split_low_frequency",
  "split_missing_group",
  "split_days_mismatch",
  "week_pattern_soft",
  "pattern_uncovered",
  "compound_lt_isolation",
  "wide_rep_range",
  "rep_range_extreme",
  "rest_below_60",
  "preferred_not_placed",
  "secondary_goal_dropped_time",
  "feasibility",
  "hard_share_high",
  "easy_share_min",
  "single_run_growth",
  "strength_priority_run_volume_high",
  "runner_no_leg_or_calf",
  "runner_slot_unfilled",
  "runner_foot_missing",
  "stretch_before_training_long",
  "stretch_time_low",
  "low_time_slow_progress",
  "warmup_sets_skipped_heavy_main",
  "cardio_gap",
  "week_load_above_reference",
  "short_rests",
  "long_rests",
  "protect_area_high_load_unreviewed",
  "protect_area_medium_intensity",
  "unknown_sets",
  "unknown_muscle",
  "equipment_missing",
  "leg_day_accessory",
  "override_unused",
] as const;

/** All 93 check codes in register order: hard, overridable, hint (OR-08). */
export const PLAN_RULE_CODES = [
  ...PLAN_RULE_CODES_HARD,
  ...PLAN_RULE_CODES_OVERRIDABLE,
  ...PLAN_RULE_CODES_HINT,
] as const;

/** Every check code (22 hard, 1 overridable, 70 hint). Derived from the runtime list. */
export type PlanRuleCode = (typeof PLAN_RULE_CODES)[number];

export type OverrideErrorCode =
  | "OVERRIDE_NOT_ALLOWED"
  | "OVERRIDE_REASON_MISSING"
  | "OVERRIDE_LIMIT_EXCEEDED";

/** Eintrag im Regelregister plan-rules/codes.ts (einzige Liste). */
export interface PlanRuleSpec {
  code: PlanRuleCode;
  class: RuleClass;
  /** R-IDs aus E2 und E6-IDs (z. B. "R-F75-18", "U-a-13"). */
  rule_ids: string[];
  /** Kurztext aus E6 3 (ohne Zahlen außer value). */
  text_de: string;
  /** Pflicht bei hard und overridable: welche Eingabe man ändern kann. */
  fix_hint_de: string | null;
  /** Nur overridable: erlaubte Felder des Gültigkeitsbereichs. */
  overridable_scope: Array<keyof OverrideScope> | null;
  /** plan_check = evaluatePlan; runtime = Rückblick, Übersicht, Uhr. */
  source: "plan_check" | "runtime";
  /** Analysemodus: keep_hard nur für die 5 Datenregeln (U-b-30). */
  analysis: "keep_hard" | "hint";
  /** Sortiergewicht im Analysemodus (U-b-31); null = nicht ausgeben. */
  analysis_weight: 1 | 2 | 3 | 4 | null;
  evidence: Evidence;
}

export interface OverrideScope {
  session_id?: string;
  run_session_id?: string;
  weekday?: IsoWeekday;
  muscle_group?: VolumeGroup;
}

/** Ein Prüfbefund (R-F79-03). */
export interface Finding {
  code: PlanRuleCode;
  class: RuleClass;
  rule_id: string;
  source: "plan_check";
  /** Ein deutscher Satz ohne Heilversprechen (D-008). */
  message_de: string;
  /** hard/overridable: Pflicht; hint: optional. */
  fix_hint_de: string | null;
  /** Nur overridable: Nachteil-Satz des Servers (drawbackOf). */
  drawback_de: string | null;
  scope: OverrideScope;
  /** overridden_pending = durch mitgeschickte, noch unbestätigte Ausnahme aufgehoben (U-b-32). */
  status: "open" | "overridden_pending" | "overridden" | "analysis";
  data: Record<string, string | number | boolean | null>;
}

/** Eine gespeicherte Ausnahme (F76, D-006); höchstens OVERRIDES_MAX_PER_VERSION = 5. */
export interface Override {
  /** Nur overridable-Codes, sonst OVERRIDE_NOT_ALLOWED. */
  code: PlanRuleCode;
  /** {} = ganze Version. */
  scope: OverrideScope;
  /** Wortlaut des Nutzers, 5–200 Zeichen; nie in Audit oder Log. */
  user_wording: string;
  /** z. B. erlaubte Wochensätze bei weekly_sets_out_of_tolerance. */
  value?: number;
  /** Vom Server (drawbackOf), nie vom Modell. */
  drawback_de: string;
  created_at: string;
  /** plan_version_id der Aufnahme; bleibt beim Kopieren erhalten. */
  plan_version: string;
}

/** Was evaluatePlan außer dem Plan braucht (keine Uhr im Modul). */
export interface CheckContext {
  /** Zustand der geprüften Woche (G-22: Wochen-T, Sperren); null = Standardwoche. */
  week_state: PlannerState | null;
  /** draft: mitgeschickte Ausnahmen gelten als pending; active: als bestätigt. */
  version_state: "draft" | "active";
  /** Bereits gemeldete Hinweise (R-F79-05). Der Server speichert dazu nichts und übergibt immer []; die Prüfung ist bei jedem Lesen gleich. „Einmal nennen“ ist Sache des Gesprächs (Skill, W4-05). */
  hints_already_reported: PlanRuleCode[];
  /** Der Nutzer hat diesen Plan geändert: `USER_CHANGE_HINTS` sperren nicht, sie weisen hin. */
  user_changed?: boolean;
  /** `findingKey` der Befunde, die schon im Bau steckten: sie bleiben hart, bis sie behoben sind. */
  built_in_findings?: readonly string[];
  /** plan_item_id der Übungen, die schon im aktiven Plan stehen: belasten sie einen Schonbereich, ist das ein Hinweis, keine Sperre. */
  trained_item_ids?: readonly string[];
}

export interface EvaluationResult {
  mode: "planned" | "analysis";
  findings: Finding[];
  /** Kein hard und kein offenes overridable (overridden_pending zählt als aufgehoben). */
  passes: boolean;
  /** Indizes der Ausnahmen ohne Wirkung (override_unused). */
  unused_overrides: number[];
  /** Gewichtete Wochensätze nach F22. */
  weekly_sets: Partial<Record<VolumeGroup, number | null>>;
  leg_load_by_weekday: Partial<Record<IsoWeekday, LegLoad>>;
  /** Harte Einheiten des Plans ohne Rennen. */
  hard_units: number;
}

export declare function evaluatePlan(
  plan: PlanUnderCheck,
  scaffold: StoredScaffold | null,
  profile: PlannerProfile | null,
  overrides: readonly Override[],
  context: CheckContext,
): EvaluationResult;

/** Eingang jeder Regel. Abgeleitete Größen rechnet allein evaluate.ts, nie eine Regeldatei selbst. */
export interface RuleInput {
  plan: PlanUnderCheck;
  /** null im Analysemodus. */
  scaffold: Extract<StoredScaffold, { kind: "planned" }> | null;
  profile: PlannerProfile | null;
  context: CheckContext;
  /** Woche der Prüfung: planWeek(template, context.week_state) bzw. standard_week; null im Analysemodus. */
  week: WeekScaffold | null;
  /** Ergebnis von matching.ts je Position. */
  matches: Array<{
    plan_item_id: string;
    slot_id: string | null;
    via: "slot_id" | "pattern_role" | "none";
  }>;
  leg_load_by_weekday: Partial<Record<IsoWeekday, LegLoad>>;
  weekly_sets: Partial<Record<VolumeGroup, number | null>>;
  /** Schlüssel session_id. */
  session_minutes: Record<string, SessionTimeEstimate>;
  hard_units: number;
}
/** Eine Regel prüft einen oder mehrere Codes. Klasse, rule_id, Status und Quelle setzt evaluate.ts aus dem Register. */
export interface PlanRule {
  codes: readonly PlanRuleCode[];
  check(
    input: RuleInput,
  ): Array<Omit<Finding, "class" | "rule_id" | "status" | "source">>;
}

export declare function validateOverride(
  input: {
    code: string;
    scope?: OverrideScope;
    user_wording: string;
    value?: number;
  },
  existing: readonly Override[],
  path: PlannerProfile["path"],
): { ok: true } | { ok: false; error: OverrideErrorCode; fix_hint_de: string };
export declare function drawbackOf(
  code: PlanRuleCode,
  scope: OverrideScope,
): string;

/** Was evaluatePlan vom Plan sieht (aus TrainingPlanVersion projiziert). */
export interface PlanUnderCheck {
  plan_version_id: string;
  days_per_week: number | null;
  sessions: Array<{
    session_id: string;
    session_name: string;
    weekday: IsoWeekday | null;
    cardio_finisher_min: number | null;
    items: Array<{
      plan_item_id: string;
      /** plan_items.slot_id (AB-61); null bei Altplänen und Nutzer-Edits → matching.ts. */
      slot_id: string | null;
      exercise_id: string;
      /** null genau dann, wenn catalog.known = false (für eine unbekannte Kennung gibt es keine Merkmale). */
      traits: ExerciseTraits | null;
      /** known = im Katalog oder eigene Übung des Kontos; sonst unknown_exercise. */
      catalog: {
        known: boolean;
        kind: string | null;
        level: string | null;
        needs: string[];
        execution_mode: string | null;
      };
      primary_muscles: string[];
      secondary_muscles: string[];
      role: SlotRole | null;
      sets: number | null;
      reps_min: number | null;
      reps_max: number | null;
      target_seconds: number | null;
      target_rir: number | null;
      rest_seconds: number | null;
      set_scheme: "top_backoff" | null;
      superset_group: number | null;
      exercise_order: number;
      /** OR-65 W2-09e (g), additive: warm-up sets of the position before its working sets; absent or null = the bound slot's `warmup_sets` (R-F93-08). */
      warmup_sets?: number | null;
    }>;
  }>;
  runs: Array<{
    session_id: string;
    run_type: string;
    weekday: IsoWeekday | null;
    /** Obergrenze der gespeicherten Spanne: template.minutes?.[1] ?? null (konservativ für Zeit und Beinlast). */
    minutes: number | null;
    /** Nettozeit der Belastungsteile aus der Vorschrift; null → RUN_WORK_SHARE (U-a-30). */
    work_s: number | null;
    /** Gespeichert in plan_run_sessions.placement (016); null = own_day. */
    placement: "own_day" | "after_strength" | null;
    after_session_id: string | null;
    /** Abgeleitet: own_day und am selben Wochentag eine Krafteinheit (O1). */
    same_day_split: boolean;
    /** Gespeichert in plan_run_sessions.is_race (016); null in Altplänen gilt als false. Nie aus run_type abgeleitet ("test" steht in HARD_RUN_TYPES, G-13). */
    is_race: boolean;
  }>;
  /** Eigene Cardio-Einheiten (plan_cardio_sessions, AB-60). */
  cardio: Array<{
    session_id: string;
    weekday: IsoWeekday | null;
    minutes: number | null;
    intensity: "easy" | "moderate" | "hard" | null;
    modality: string | null;
  }>;
  mobility: Array<{
    session_id: string;
    kind: string;
    weekdays: IsoWeekday[];
    minutes: number;
    after_session_id: string | null;
    /** Abgeleitet, nicht gespeichert: eigene Mobility-Einheit (own_day) am selben Wochentag wie eine Kraft- oder Laufeinheit gilt als „davor“ und nennt deren session_id; sonst null (U-b-12). */
    before_session_id: string | null;
    exercises: Array<{
      exercise_id: string;
      areas: string[];
      mode: "hold" | "flow" | "reps";
      seconds: number | null;
      timing_use: "pre" | "post" | "both";
    }>;
  }>;
}

/** Eingang des einzigen Zeitmodells (F63). */
export interface SessionTimeInput {
  items: Array<{
    plan_item_id: string;
    /** null bei unbekannter Übung: Die Position landet in unknown_items, minutes wird null (I-18). */
    traits: ExerciseTraits | null;
    role: SlotRole | null;
    /** null → Einheit unbekannt. */
    sets: number | null;
    reps_min: number | null;
    reps_max: number | null;
    /** Halteübung: work_s = target_seconds + 10 (× 2 einseitig). */
    target_seconds: number | null;
    /** null → ganze Satzdauer 3 min (Grund) bzw. 2 min (Isolation) (U-b-24). */
    rest_seconds: number | null;
    superset_group: number | null;
    exercise_order: number;
  }>;
  /** Aufwärmsätze der Hauptübung (2 oder 3); null = nach F38. */
  warmup_sets_main: number | null;
  /** 5, gekürzt 2, runner_strength 0; +2 bei high-Hauptübung und Budget > 60. */
  general_warmup_min: number;
  cardio_finisher_min: number | null;
  mobility_after_min: number | null;
  /** +5 min Wechsel (R-F63-07). */
  combine_run_min: number | null;
  budget_min: number | null;
}

export interface SessionTimeEstimate {
  /** Aufgerundet auf ganze Minuten; null, wenn Sätze unbekannt. */
  minutes: number | null;
  /** OR-108: Kraftblock (Aufwärmen, Arbeit, Pausen, Wechsel), aufgerundet; zählt gegen das Budget. */
  strength_minutes: number | null;
  /** OR-108: freiwillige Extras (Mobility, Cardio-Ausklang, Lauf samt Übergang), aufgerundet; zählen nie gegen das Budget. */
  extra_minutes: number;
  parts: {
    warmup: number;
    work: number | null;
    rest: number | null;
    changeover: number;
    cardio: number;
    mobility_after: number;
    combine_run: number;
  };
  unknown_items: string[];
  /** Kraftblock durch Budget (OR-108), ohne Extras. */
  budget_ratio: number | null;
  /** within ≤ 1,20; long 1,20–1,35 (Hinweis); exceeded > 1,35 (overridable). */
  band: "within" | "long" | "exceeded" | null;
  model_version: string;
}

export declare function estimateSessionTime(
  input: SessionTimeInput,
): SessionTimeEstimate;

/** Eingang von shorten (F64, F65; nur bestehende Einheiten, U-b-3). */
export interface ShortenRequest {
  /** "range" (bestehender Wert in plan-adjustment-contract.ts) wird wie "week" je betroffener Einheit behandelt. */
  scope: "today" | "week" | "month" | "range";
  available_min: number;
  /** Der Nutzer hat die Minuten selbst genannt: dann gewinnt die Zeit auch über mehrere Tage. */
  time_is_firm?: boolean;
  session: SessionTimeInput;
  goal: PrimaryGoal;
  priority: Priority;
  focus_muscle_groups: string[];
  preferred_exercise_ids: string[];
  supersets_allowed: boolean;
  /** Wochensätze der übrigen Einheiten (nie unter 4/Woche durch Kürzen). */
  week_sets_other: Partial<Record<VolumeGroup, number | null>>;
  /** Geteilte Beine der Vorlage; fractionalSets braucht es. */
  leg_split: boolean;
  muscles: Record<string, { primary: string[]; secondary: string[] }>;
}

export interface ShortenResult {
  /** no_strength_session bei available_min < 15 (G-18). */
  status: "shortened" | "unchanged" | "no_strength_session";
  items: Array<{
    plan_item_id: string;
    sets: number | null;
    rest_seconds: number | null;
    superset_group: number | null;
  }>;
  dropped: string[];
  steps: Array<{
    step: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
    plan_item_ids: string[];
  }>;
  general_warmup_min: number;
  /** Bei 30 min höchstens 10. */
  cardio_finisher_min: number | null;
  mobility_moved: boolean;
  estimate: SessionTimeEstimate;
  fits: boolean;
  offer: "mobility" | "easy_run" | "postpone" | null;
}

export declare function shorten(request: ShortenRequest): ShortenResult;

/** Eine Einheit für die Wochenlast (F82). */
export interface SessionLoadInput {
  date_local: string;
  kind: "strength" | "run" | "mobility" | "cardio";
  status: "planned" | "done";
  /** Kraft: Arbeit + ½ Pause + Wechsel, ohne Aufwärmen (aus Satzzeiten, Dauer oder Plan). */
  minutes: number | null;
  minutes_source: "set_times" | "duration" | "planned" | null;
  session_rpe: number | null;
  run_rpe: number | null;
  median_rir: number | null;
  planned_rpe: number | null;
}

export interface SessionLoad {
  date_local: string;
  kind: SessionLoadInput["kind"];
  status: "planned" | "done";
  minutes: number | null;
  minutes_source: SessionLoadInput["minutes_source"];
  rpe: number | null;
  /** none = Mobility (0 AU, O5). */
  rpe_source: "session_rpe" | "run_rpe" | "rir" | "planned" | "none" | null;
  /** rpe × minutes; Mobility 0; null, wenn eines fehlt (nie 0 für Unbekanntes). */
  load_au: number | null;
}

export interface WeekLoad {
  /** Kalenderwoche Mo–So nach workout_date_local (U-b-39). */
  week_start_local: string;
  sessions: SessionLoad[];
  week_load_au: number | null;
  known_share: number;
  reference_load_au: number | null;
  ratio: number | null;
  /** > 1,2 (D-145); höchstens 1× je Kalenderwoche; nie Block. */
  finding: "week_load_above_reference" | null;
  low_weeks_in_row: number;
}

export declare function weekLoad(input: {
  week_start_local: string;
  sessions: SessionLoadInput[];
  reference_load_au: number | null;
  previous_weeks_au: Array<number | null>;
  already_hinted_this_week: boolean;
}): WeekLoad;

/** Eingang von restAdherence (F110). */
export interface RestAdherenceInput {
  sessions: Array<{
    workout_id: string;
    date_local: string;
    exercises: Array<{
      exercise_id: string;
      role: SlotRole | null;
      compound: boolean;
      planned_rest_s: number | null;
      sets: Array<{
        set_number: number;
        side: string | null;
        started_at_utc: string | null;
        ended_at_utc: string | null;
      }>;
    }>;
  }>;
  short_rests_by_choice: boolean;
  /** Übungen mit Hinweis in den letzten 28 Tagen. */
  recently_hinted: string[];
}

export interface RestAdherence {
  per_exercise: Array<{
    exercise_id: string;
    sessions_measured: number;
    ratios: Array<number | null>;
    mean_ratio_last3: number | null;
    /** short < 0,6 (3 Einheiten, je ≥ 2 Messungen), long > 1,5. */
    finding: "short_rests" | "long_rests" | null;
  }>;
  /** < 10 s oder > 900 s → null; Wechsel zwischen Übungen nie. */
  rests: Array<{
    workout_id: string;
    exercise_id: string;
    set_number: number;
    rest_actual_s: number | null;
  }>;
}

export declare function restAdherence(input: RestAdherenceInput): RestAdherence;

/** Ein Tag Uhrwerte (Stufe A). */
export interface ReadinessDay {
  local_date: string;
  hrv_status: "balanced" | "unbalanced" | "low" | "poor" | null;
  hrv_last_night_ms: number | null;
  resting_hr_bpm: number | null;
  sleep_seconds: number | null;
}

export interface ReadinessInput {
  today_local: string;
  /** Mindestens 35 Tage; fehlende Tage fehlen. Band = Tage 8–35 vor heute (U-b-9). */
  days: ReadinessDay[];
  /** Selbstauskunft heute; allein nie ein Uhrangebot (O6). */
  self_report: "tired" | "slept_badly" | "unwell" | "stressed" | null;
  /** Einwilligung garmin_health aktiv (aktuelle Textversion) und readiness_hints an. */
  enabled: boolean;
  /** Heute aus planWeek: harte Einheit (heavy, harter oder langer Lauf)? */
  today_unit: {
    kind: "strength" | "run" | "cardio";
    session_id: string;
    hard: boolean;
    long: boolean;
  } | null;
  week: WeekScaffold;
  /** Ohne eigenen Speicher: Der Server rechnet readinessOffers für die früheren Tage dieser Kalenderwoche mit denselben Daten nach und zählt die Tage mit Angebot (4.10 Nr. 8). */
  offers_this_week: number;
  /** Aus den Quittungen von decline_training_offer. */
  declined_offer_ids: string[];
}

export interface ReadinessOffer {
  /** `${today_local}:${session_id}:${kind}`. */
  offer_id: string;
  kind: "swap" | "lighter" | "move";
  /** Immer "heart" plus "sleep" und/oder "self" (O6). */
  groups: Array<"heart" | "sleep" | "self">;
  message_de: string;
  /** swap = heute eine andere Einheit des Plans (session_id), lighter = heutige Einheit leichter. Bei move ist apply null: Verschieben bietet Arnold im Gespräch über die Plan-Edits an. */
  apply: {
    tool: "create_plan_adjustment";
    /** lighter beim langen Lauf: base mit 75 % der Dauer (U-b-11). */
    input: { kind: "today"; lighter?: true; session_id?: string };
  } | null;
}

export interface ReadinessResult {
  /** ≥ 14 Nächte mit Wert in Tagen 8–35 ∧ ≥ 4 der letzten 7. */
  baseline_ready: boolean;
  groups: { heart: boolean | null; sleep: boolean | null; self: boolean };
  /** höchstens 1 je Tag, 2 je Woche. */
  offers: ReadinessOffer[];
}

export declare function readinessSignals(
  days: readonly ReadinessDay[],
  today_local: string,
  self_report: ReadinessInput["self_report"],
): ReadinessResult["groups"] & { baseline_ready: boolean };
/** Lastminuten einer Krafteinheit (Arbeit + ½ Pause + Wechsel) und geplante RPE: rein, in week-load.ts, damit kein Aufrufer Kennzahlen selbst rechnet. */
export declare function strengthLoadMinutes(
  estimate: SessionTimeEstimate,
  session_minutes: number | null,
): number | null;
export declare function plannedRpeOf(
  kind: "strength" | "run" | "cardio" | "mobility",
  detail: {
    leg_load?: LegLoadLevel;
    run_type?: string;
    intensity?: "easy" | "moderate" | "hard";
  },
): number;
export declare function readinessOffers(input: ReadinessInput): ReadinessResult;

export interface BriefWeek {
  /** The plan in two sentences, from Arnold's own figures (05.12.2026). */
  why_de?: string[];
  /** Weitere passende Übungen je Muster als [exercise_id, name_de] (05.12.2026). */
  more_exercises?: Array<{
    pattern: Pattern;
    exercises: Array<[string, string]>;
  }>;
  priority: Priority;
  days: Array<{
    weekday: IsoWeekday;
    kind: TemplateDay["kind"];
    leg_load: LegLoadLevel;
    session_key: string | null;
    runs: string[];
  }>;
  sessions: Array<{
    session_key: string;
    name_de: string;
    weekday: IsoWeekday | null;
    planned_min: number | null;
    supplementary: boolean;
    slots: Array<{
      slot_id: string;
      required: boolean;
      pattern: Pattern;
      role: SlotRole;
      sets: number;
      /** Good range of sets; the model may choose within it (05.12.2026). */
      sets_range?: [number, number];
      reps: [number, number] | null;
      target_seconds: number | null;
      /** Höchstens 8, bester zuerst; bevorzugte Übungen immer dabei, wenn sie passen. */
      candidates: Candidate[];
    }>;
  }>;
  runs: Array<{
    run_slot_id: string;
    weekday: IsoWeekday | null;
    run_type: string;
    minutes: [number, number];
    placement: RunSlot["placement"];
  }>;
  /** Der Server legt Cardio aus dem Gerüst an; das Modell wählt nur die Modalität auf Nutzerwunsch. */
  cardio: Array<{
    cardio_slot_id: string;
    weekday: IsoWeekday | null;
    minutes: number;
    intensity: CardioSlot["intensity"];
    modality: CardioSlot["modality"];
  }>;
  assumptions: WeekTemplate["assumptions"];
  notices: WeekTemplate["notices"];
  feasibility: WeekTemplate["feasibility"];
  /** Nur bei status conflict: das Modell fragt nach einer der Optionen. */
  conflicts: WeekTemplate["conflicts"];
}

export interface SlotPick {
  slot_id: string;
  exercise_id: string;
  /** Nur auf Nutzerwunsch; sonst Werte des Platzes. */
  target_sets?: number;
  rep_min?: number;
  rep_max?: number;
  target_seconds?: number;
}
