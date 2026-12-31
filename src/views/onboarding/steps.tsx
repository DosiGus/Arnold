import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { localToday } from "./local-today.js";
import { Badge } from "@openai/apps-sdk-ui/components/Badge";
import { Checkbox } from "@openai/apps-sdk-ui/components/Checkbox";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Peek } from "./dashboard.js";
import {
  ArrowRotateCcw,
  CheckCircleFilled,
  Chart,
  ChevronDown,
  Dumbbell,
  Flag,
  Flask,
  Heart,
  Mic,
  Pulse,
  SettingsSlider,
  ShieldCheck,
  Trending,
} from "@openai/apps-sdk-ui/components/Icon";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import { SegmentedControl } from "@openai/apps-sdk-ui/components/SegmentedControl";
import { ShimmerText } from "@openai/apps-sdk-ui/components/ShimmerText";
import {
  Animate,
  AnimateLayout,
} from "@openai/apps-sdk-ui/components/Transition";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  EditError,
  MissingLoads,
  ProposalExercises,
  type OpenPanel,
  type ProposalEditor,
} from "./proposal-exercises.js";
import { RunRoutineFolds } from "./run-routine.js";
import { usePlanEdit } from "./use-plan-edit.js";
import {
  GOAL_LABEL,
  GOALS,
  JOB_LABEL,
  JOBS,
  MOB_FOCUS,
  MOB_FOCUS_LABEL,
  MORNING_MINUTES,
  PLACE_LABEL,
  PLACES,
  STAND_NEVER,
  STAND_PAUSE,
  STAND_RECENT,
  STAND_RECENT_RUN,
  STAND_YEARS,
  standNever,
  type Stand as StandValue,
  RUN_GOAL_LABEL,
  RUN_GOALS,
  CARD_LIFTS,
  LIFT_REPS_MAX,
  PULL_UP_REPS_MAX,
  RUN_REF_DISTANCES,
  RUN_REF_WHEN,
  type CardGoal,
  type LiftFigure,
  type RunRefWhen,
  PLACEMENTS,
  type OnboardingView,
  type Plan,
  type PlanDay,
  type Profile,
} from "../demo/model.js";
import {
  AREA_IDS,
  areaComplete,
  areaQuestions,
  editorProgress,
  formatRunTime,
  nextArea,
  parseRunTime,
  personNumber,
  DAY_PRIORITIES,
  DAY_PRIORITY_LABEL,
  dayNoteOf,
  minutesNoteOf,
  extraAreasOf,
  hasArea,
  type PersonNumberKey,
  runPacesText,
  withRunPaces,
  runRefDate,
  runRefWhenOf,
  type AreaId,
  type CardProfile,
  type BuildHint,
  missingLoadsOf,
  proposalSessionsOf,
  type ProposalSession,
  weekStripOf,
  weekUnitsOf,
  WEEKDAY_NAMES,
  WEEKDAY_SHORT,
  doubleRunDaysOf,
  doubleStrengthDaysOf,
  addedGoalLine,
  addedGoalText,
  editedSinceProposal,
  estimableLoadsOf,
  firstUnitNameOf,
  goalsWithoutExerciseOf,
  noGoalsReasonOf,
  headCountsOf,
  sessionMinutesOf,
} from "../model/onboarding.js";
import { WEEKDAYS } from "../../shared/weekdays.js";
import {
  EQUIPMENT,
  EQUIPMENT_LABEL,
  type Equipment,
} from "../../shared/exercise-starter-catalog.js";
import {
  ADDED_GOALS_MAX,
  type AddedGoal,
  BODY_AREA_LABEL,
  BODY_AREAS,
  FOCUS_AREA_LABEL,
  FOCUS_AREAS_MAX,
  FOCUS_AREAS_OF,
  KNOWN_LOAD_INPUT_MAX_KG,
  type OnboardingState,
} from "../../shared/onboarding-contract.js";
import {
  HEALTH_NOTICE_ADULT_DE,
  HEALTH_NOTICE_TEXT_DE,
  TERMS_ACCEPTED_DE,
} from "../../shared/health-notice.js";
import { MIN_AGE_YEARS } from "../../shared/min-age.js";
import {
  BodyConsent,
  LegalLinks,
  type BodyConsentAction,
} from "./body-consent.js";
import {
  morningTextOf,
  useCardioFinisher,
  ConfirmBlockers,
  DayPicker,
  PlanV2Details,
  PlanV2Week,
  ProposalWeek,
  WeekGrid,
} from "./proposal-week.js";
import {
  cardioLine,
  confirmBlockersOf,
  planExtrasOf,
  type CardioUnit,
  type FindingRow,
  type PlanExtras,
} from "../model/plan-v2.js";
import { Wheel, WheelGroup, WheelUnit } from "./wheel.js";
import {
  Choice,
  MultiChoice,
  MultiSegmented,
  OptionalBadge,
  Section,
} from "./parts.js";
import { ExerciseQuestion } from "./exercise-picker.js";
import { GoalForm } from "./goal-form.js";
import { goalExercises, withAddedGoal } from "../model/setup-goal-form.js";
import { addedGoalKey } from "../../shared/setup-goals.js";
import { QuestionFlow, swallowSecondTap } from "./question-flow.js";

type Props = {
  view: OnboardingView;
  busy: string | null;
  update: (p: Partial<Profile>) => void;
};

function Area({
  label,
  checked,
  open,
  done,
  onChange,
  onToggle,
  children,
}: {
  label: string;
  checked: boolean;
  open: boolean;
  done: boolean;
  onChange: (v: boolean) => void;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-subtle bg-surface p-4">
      {/* The whole row answers a tap, not only the box and the arrow: the gap
          between them felt like a lost tap on the phone. Keyboard and screen
          reader keep the box and the arrow. */}
      <div
        className="-m-4 flex cursor-pointer items-center justify-between gap-3 p-4"
        data-area-row={label}
        onClick={(e) => {
          if (
            (e.target as HTMLElement).closest(
              "button, input, label, [role=checkbox]",
            )
          )
            return;
          if (checked) onToggle();
          else onChange(true);
        }}
      >
        <Checkbox checked={checked} onCheckedChange={onChange} label={label} />
        {checked && (
          <div className="flex items-center gap-2">
            {/* Beside the button, so its name hides nothing that is shown. */}
            {done ? (
              <CheckCircleFilled
                className="size-4 text-success"
                role="img"
                aria-label="fertig"
              />
            ) : (
              !open && (
                <Badge color="secondary" variant="soft" size="sm">
                  unvollständig
                </Badge>
              )
            )}
            <button
              type="button"
              aria-expanded={open}
              aria-label={open ? `${label} zuklappen` : `${label} aufklappen`}
              onClick={onToggle}
              className="-m-1.5 rounded-full p-2.5 text-secondary focus-visible:outline-2"
            >
              <ChevronDown
                className={`size-4 transition-transform duration-300 motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
              />
            </button>
          </div>
        )}
      </div>
      {checked && open && (
        <div className="mt-4 border-t border-subtle pt-4">{children}</div>
      )}
    </div>
  );
}

/* ------------------------------------------------- Aktuelle Leistung */

const kgShown = (kg: number) => String(kg).replace(".", ",");

const KG_STEP = 2.5;
const PULL_UP_KG_MAX = 150;

/** The wheel's numbers; a stored figure off the grid keeps its own place. */
const wheelValues = (from: number, to: number, step: number, own?: number) => {
  const values = Array.from(
    { length: Math.floor((to - from) / step) + 1 },
    (_, i) => from + i * step,
  );
  return own === undefined || values.includes(own)
    ? values
    : [...values, own].sort((a, b) => a - b);
};

/**
 * One lift: closed it shows its figure, open two wheels for weight and
 * repetitions. No text field, so no keyboard moves the chat.
 */
function LiftRow({
  label,
  value,
  start,
  kgMax,
  repsMax,
  pullUp = false,
  open,
  onToggle,
  onChange,
}: {
  label: string;
  value: LiftFigure | undefined;
  /** Where the wheels stand before anything is stored. */
  start: LiftFigure;
  kgMax: number;
  repsMax: number;
  pullUp?: boolean;
  open: boolean;
  onToggle: () => void;
  onChange: (v: LiftFigure | null) => void;
}) {
  const shown = !value
    ? "Eintragen"
    : pullUp
      ? `${value.kg ? `+${kgShown(value.kg)} kg` : "ohne Zusatz"} × ${value.reps}`
      : `${kgShown(value.kg)} kg × ${value.reps}`;
  return (
    <div className="border-t border-subtle first:border-t-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg text-left text-sm focus-visible:outline-2"
      >
        <span className="min-w-0 truncate">{label}</span>
        <span className={`shrink-0 ${value ? "" : "text-secondary"}`}>
          {shown}
        </span>
      </button>
      {open && (
        <LiftPicker
          label={label}
          initial={value ?? start}
          kgMax={kgMax}
          repsMax={repsMax}
          pullUp={pullUp}
          onSave={onChange}
          onRemove={value ? () => onChange(null) : undefined}
        />
      )}
    </div>
  );
}

function LiftPicker({
  label,
  initial,
  kgMax,
  repsMax,
  pullUp,
  onSave,
  onRemove,
}: {
  label: string;
  initial: LiftFigure;
  kgMax: number;
  repsMax: number;
  pullUp: boolean;
  onSave: (v: LiftFigure) => void;
  onRemove?: () => void;
}) {
  const [kg, setKg] = useState(initial.kg);
  const [reps, setReps] = useState(initial.reps);
  return (
    <div className="flex flex-col gap-2 pb-3">
      <WheelGroup>
        <Wheel
          label={`${label}: ${pullUp ? "Zusatzgewicht" : "Gewicht"}`}
          values={wheelValues(pullUp ? 0 : KG_STEP, kgMax, KG_STEP, initial.kg)}
          value={kg}
          format={kgShown}
          valueText={(v) => `${kgShown(v)} Kilogramm`}
          onChange={setKg}
        />
        <WheelUnit>{pullUp ? "+kg ×" : "kg ×"}</WheelUnit>
        <Wheel
          label={`${label}: Wiederholungen`}
          values={wheelValues(1, repsMax, 1)}
          value={reps}
          onChange={setReps}
        />
        <WheelUnit>Wdh.</WheelUnit>
      </WheelGroup>
      <Button color="primary" block onClick={() => onSave({ kg, reps })}>
        Übernehmen
      </Button>
      {onRemove && (
        <Button
          color="secondary"
          variant="ghost"
          size="sm"
          pill
          className="self-center"
          onClick={onRemove}
        >
          Entfernen
        </Button>
      )}
    </div>
  );
}

/** Where each lift's weight wheel stands before the user has said anything. */
const LIFT_START_KG: Record<(typeof CARD_LIFTS)[number][0], number> = {
  squat: 60,
  deadlift: 80,
  "bench-press": 40,
  "overhead-press": 30,
};
const START_REPS = 5;

function StrengthPerformance({
  p,
  update,
}: Pick<Props, "update"> & { p: Profile }) {
  const [open, setOpen] = useState<string | null>(null);
  const order = [...CARD_LIFTS.map(([id]) => id), "pull-up" as const];
  const has = (id: (typeof order)[number]) =>
    id === "pull-up" ? !!p.pullUp : !!p.lifts?.[id];
  const toggle = (id: string) => setOpen((o) => (o === id ? null : id));
  /** After a figure the next empty lift opens; after a removal none. */
  const advance = (id: (typeof order)[number], figure: LiftFigure | null) =>
    setOpen(
      figure
        ? (order.slice(order.indexOf(id) + 1).find((x) => !has(x)) ?? null)
        : null,
    );
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-xs text-secondary">
        Ein schwerer Satz reicht. Ohne Angabe schätze ich vorsichtig.
      </p>
      <div className="flex flex-col">
        {CARD_LIFTS.map(([id, label]) => (
          <LiftRow
            key={id}
            label={label}
            start={{ kg: LIFT_START_KG[id], reps: START_REPS }}
            kgMax={KNOWN_LOAD_INPUT_MAX_KG[id]}
            repsMax={LIFT_REPS_MAX}
            value={p.lifts?.[id]}
            open={open === id}
            onToggle={() => toggle(id)}
            onChange={(figure) => {
              const lifts = { ...(p.lifts ?? {}) };
              if (figure) lifts[id] = figure;
              else delete lifts[id];
              update({ lifts });
              advance(id, figure);
            }}
          />
        ))}
        <LiftRow
          label="Klimmzug"
          pullUp
          start={{ kg: 0, reps: START_REPS }}
          kgMax={PULL_UP_KG_MAX}
          repsMax={PULL_UP_REPS_MAX}
          value={p.pullUp}
          open={open === "pull-up"}
          onToggle={() => toggle("pull-up")}
          onChange={(pullUp) => {
            update({ pullUp: pullUp ?? undefined });
            advance("pull-up", pullUp);
          }}
        />
      </div>
    </div>
  );
}

function RunPerformance({ p, update }: Pick<Props, "update"> & { p: Profile }) {
  const today = localToday();
  const ref = p.runRef;
  const [dist, setDist] = useState<string | undefined>(
    ref ? String(ref.distance_m) : undefined,
  );
  const [time, setTime] = useState(ref ? formatRunTime(ref.time_s) : "");
  const [when, setWhen] = useState<RunRefWhen | undefined>(
    ref ? runRefWhenOf(ref.date, today) : undefined,
  );
  const [hint, setHint] = useState<string | null>(null);
  const save = (d = dist, t = time, w = when) => {
    if (!d || !w || t.trim() === "") return;
    const s = parseRunTime(t);
    if (s === null) {
      setHint("Zeit als mm:ss oder h:mm:ss, zum Beispiel 52:30");
      return;
    }
    setHint(null);
    update({
      runRef: { distance_m: Number(d), time_s: s, date: runRefDate(w, today) },
    });
  };
  const paces = ref ? runPacesText(ref, today) : null;
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-xs text-secondary">
        Deine letzte gute Zeit. Daraus rechne ich dein Tempo.
      </p>
      <Choice
        label="Distanz"
        value={dist}
        onChange={(d) => {
          setDist(d);
          save(d);
        }}
        options={RUN_REF_DISTANCES}
      />
      {dist && (
        <>
          <label className="flex items-center justify-between gap-3 text-sm">
            Zeit
            <div className="w-28">
              <Input
                placeholder={
                  dist === "21097"
                    ? "1:55:00"
                    : dist === "5000"
                      ? "27:30"
                      : "52:30"
                }
                value={time}
                onChange={(e) => setTime(e.target.value)}
                onBlur={() => save()}
              />
            </div>
          </label>
          {hint && <p className="m-0 text-xs text-danger">{hint}</p>}
          <Ask title="Wann ungefähr?">
            <Choice
              label="Wann gelaufen"
              value={when}
              onChange={(w) => {
                setWhen(w);
                save(dist, time, w);
              }}
              options={RUN_REF_WHEN}
            />
          </Ask>
        </>
      )}
      {ref && (
        <div className="rounded-xl bg-surface-secondary p-3 text-sm">
          {paces ? (
            <>
              <p className="m-0 mb-1 text-xs text-secondary">
                Deine Pace-Bereiche
              </p>
              <p className="m-0">{paces}</p>
            </>
          ) : (
            <p className="m-0 text-secondary">
              Älter als zwölf Wochen: daraus rechne ich keine Paces, ich fange
              vorsichtig an.
            </p>
          )}
        </div>
      )}
      {ref && (
        <Button
          color="secondary"
          variant="ghost"
          size="sm"
          onClick={() => {
            setDist(undefined);
            setTime("");
            setWhen(undefined);
            update({ runRef: undefined });
          }}
        >
          Zeit entfernen
        </Button>
      )}
    </div>
  );
}

function Ask({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-sm text-secondary">{title}</p>
      {children}
    </div>
  );
}

/** Counts the days questions offer: one to six, a rest day always stays. */
const DAY_COUNTS = [1, 2, 3, 4, 5, 6] as const;

/**
 * "x von y Tagen vergeben" under the day questions, the whole week once it
 * is settled, and why the answers do not fit (words and count from `day-budget.ts`, nothing counted here).
 */
function DayNote({ p, shown = true }: { p: CardProfile; shown?: boolean }) {
  const note = dayNoteOf(p);
  // Nothing is counted before the question it stands under has an answer.
  if (!shown || !note.label) return null;
  return (
    <div className="flex flex-col gap-2">
      <div role="status" className="flex flex-col gap-1">
        <p className="m-0 text-sm font-medium">{note.label}</p>
        {note.extra && (
          <p className="m-0 text-xs text-secondary">{note.extra}</p>
        )}
      </div>
      {note.message && (
        <p className="m-0 rounded-xl bg-secondary-soft p-3 text-sm">
          {note.message}
        </p>
      )}
      {note.advice && (
        <p className="m-0 text-xs text-secondary">{note.advice}</p>
      )}
    </div>
  );
}

/** "Meine Tage wechseln": the weeks have no fixed weekdays, only counts. */
function DaysChangeToggle({
  p,
  update,
}: {
  p: CardProfile;
  update: (change: Partial<CardProfile>) => void;
}) {
  const on = p.daysChange === true;
  return (
    <Button
      aria-pressed={on}
      pill
      size="md"
      color={on ? "primary" : "secondary"}
      variant={on ? "solid" : "outline"}
      className="self-start"
      onClick={() => update({ daysChange: !on })}
    >
      Meine Tage wechseln
    </Button>
  );
}

const numbers = (list: readonly number[], unit = "") =>
  list.map((n) => ({ value: String(n), label: `${n}${unit}` }));

/**
 * The focus muscles: up to two, they get more sets. A third tap changes
 * nothing and says why, instead of dropping an earlier choice in silence.
 */
function FocusAreas({
  p,
  update,
}: {
  p: CardProfile;
  update: (change: Partial<CardProfile>) => void;
}) {
  const [full, setFull] = useState(false);
  return (
    <>
      <p className="m-0 text-xs text-secondary">
        Bis zu zwei. Sie bekommen mehr Sätze im Plan.
      </p>
      <MultiChoice
        label="Fokus-Muskeln"
        value={p.focusAreas}
        onChange={(next) => {
          if (next.length > FOCUS_AREAS_MAX) return setFull(true);
          setFull(false);
          update({
            focusAreas: next,
            // The choice is no longer narrowed to a body half.
            ...(p.focusRegion && p.focusRegion !== "balanced"
              ? { focusRegion: "balanced" as const }
              : {}),
          });
        }}
        options={FOCUS_AREAS_OF.balanced.map((a) => ({
          value: a,
          label: FOCUS_AREA_LABEL[a],
        }))}
      />
      {full && (
        <p role="status" className="m-0 text-sm">
          Höchstens zwei. Tippe eine an, um sie abzuwählen.
        </p>
      )}
    </>
  );
}

/** The input of one question. A single choice saves and moves on. */
function AnswerInput({
  area,
  id,
  p,
  update,
  next,
}: {
  area: AreaId;
  id: string;
  p: CardProfile;
  update: (change: Partial<CardProfile>) => void;
  next: () => void;
}) {
  const stand = area === "run" ? p.runStand : p.strengthStand;
  const standName =
    area === "run" ? "Trainingsstand Laufen" : "Trainingsstand Kraft";
  const pick = (change: Partial<CardProfile>) => {
    update(change);
    next();
  };
  const pickStand = (value: StandValue) =>
    pick(area === "run" ? { runStand: value } : { strengthStand: value });
  switch (id) {
    case "goals":
      return (
        <MultiChoice
          label="Hauptziel"
          value={p.goals}
          onChange={(goals) => update({ goals })}
          options={GOALS.map((g) => ({ value: g, label: GOAL_LABEL[g] }))}
        />
      );
    case "recent":
      return (
        <Choice
          label={`${standName}: letzte 3 Monate`}
          value={stand?.recent}
          onChange={(recent) =>
            pickStand({
              ...stand,
              recent,
              // Three months without training are a pause of three months.
              ...(recent === "none" &&
              (stand?.pause === "none" || stand?.pause === "lt3m")
                ? { pause: undefined }
                : {}),
              // "Noch nie" no longer holds: both its answers are open again.
              ...(recent !== "none" && standNever(stand)
                ? { years: undefined, pause: undefined }
                : {}),
            })
          }
          options={area === "run" ? STAND_RECENT_RUN : STAND_RECENT}
        />
      );
    case "years":
      return (
        <Choice
          label={`${standName}: Dauer`}
          value={standNever(stand) ? STAND_NEVER.value : stand?.years}
          onChange={(years) =>
            pickStand(
              years === STAND_NEVER.value
                ? { ...stand, years: "lt1", pause: STAND_NEVER.value }
                : {
                    ...stand,
                    years,
                    ...(standNever(stand) ? { pause: undefined } : {}),
                  },
            )
          }
          options={
            stand?.recent === "none"
              ? [STAND_NEVER, ...STAND_YEARS]
              : STAND_YEARS
          }
        />
      );
    case "pause":
      return (
        <Choice
          label={`${standName}: Pause`}
          value={stand?.pause}
          onChange={(pause) => pickStand({ ...stand, pause })}
          options={
            stand?.recent === "none"
              ? STAND_PAUSE.filter(
                  (o) => o.value !== "none" && o.value !== "lt3m",
                )
              : STAND_PAUSE
          }
        />
      );
    case "focusAreas":
      return <FocusAreas p={p} update={update} />;
    case "days": {
      const changing = p.daysChange === true;
      return (
        <div className="flex flex-col gap-3">
          <MultiSegmented
            label="Krafttage"
            value={changing ? [] : p.trainingDays}
            onChange={(trainingDays) => {
              // At least one day stays: an empty list would not be stored.
              if (trainingDays.length)
                update({
                  trainingDays,
                  ...(changing ? { daysChange: false } : {}),
                });
            }}
            options={WEEKDAYS.map((d, i) => ({
              value: d,
              label: WEEKDAY_SHORT[i],
            }))}
          />
          <DaysChangeToggle p={p} update={update} />
          {changing && (
            <Ask title="Wie viele Tage pro Woche insgesamt?">
              <Choice
                label="Tage pro Woche insgesamt"
                value={p.days ? String(p.days) : undefined}
                onChange={(d) =>
                  update({
                    days: Number(d),
                    // More strength days or runs than days cannot stand.
                    ...(p.strengthDays !== undefined &&
                    p.strengthDays > Number(d)
                      ? { strengthDays: Number(d) }
                      : {}),
                    ...(p.run &&
                    p.runsPerWeek !== undefined &&
                    p.runsPerWeek > Number(d)
                      ? { runsPerWeek: Number(d) }
                      : {}),
                  })
                }
                options={numbers(DAY_COUNTS)}
              />
            </Ask>
          )}
          {changing && p.run && p.days !== undefined && (
            <Ask title="Wie viele davon Krafttraining?">
              <Choice
                label="Krafttage pro Woche"
                value={p.strengthDays ? String(p.strengthDays) : undefined}
                onChange={(n) => update({ strengthDays: Number(n) })}
                options={numbers(DAY_COUNTS.filter((n) => n <= p.days!))}
              />
            </Ask>
          )}
          <DayNote
            p={p}
            shown={
              changing
                ? p.days !== undefined &&
                  (!p.run || p.strengthDays !== undefined)
                : !!p.trainingDays?.length
            }
          />
        </div>
      );
    }
    case "minutes":
      return (
        <>
          <Choice
            label="Minuten pro Training"
            value={p.minutes ? String(p.minutes) : undefined}
            onChange={(m) => pick({ minutes: Number(m) })}
            options={numbers([30, 45, 60, 75, 90, 120], " Min.")}
          />
          {minutesNoteOf(p) && (
            <p className="m-0 text-xs text-secondary">{minutesNoteOf(p)}</p>
          )}
        </>
      );
    case "equipment": {
      // "Keine Geräte" is an answer of its own (an empty list) and excludes
      // the others; nothing is chosen before the user taps.
      const NONE = "none" as const;
      const chosen: (Equipment | typeof NONE)[] | undefined =
        p.equipment === undefined
          ? undefined
          : p.equipment.length
            ? p.equipment
            : [NONE];
      return (
        <MultiChoice
          label="Geräte zuhause"
          value={chosen}
          onChange={(next) => {
            const none = next.includes(NONE) && !chosen?.includes(NONE);
            update({
              equipment: none
                ? []
                : next.filter((e): e is Equipment => e !== NONE),
            });
          }}
          options={[
            ...EQUIPMENT.map((e) => ({ value: e, label: EQUIPMENT_LABEL[e] })),
            { value: NONE, label: "Keine Geräte" },
          ]}
        />
      );
    }
    case "placeByDay":
      return (
        <div className="flex flex-col gap-3">
          {(p.trainingDays ?? []).map((d) => (
            <div key={d} className="flex flex-col gap-1.5">
              <span className="text-sm">
                {WEEKDAY_NAMES[WEEKDAYS.indexOf(d)]}
              </span>
              <Choice
                label={WEEKDAY_NAMES[WEEKDAYS.indexOf(d)]!}
                value={p.placeByDay?.[d]}
                onChange={(place) =>
                  update({ placeByDay: { ...p.placeByDay, [d]: place } })
                }
                options={(p.places ?? []).map((pl) => ({
                  value: pl,
                  label: PLACE_LABEL[pl],
                }))}
              />
            </div>
          ))}
        </div>
      );
    case "protect":
      return (
        <div
          role="group"
          aria-label="Schonbereiche"
          className="flex flex-wrap gap-2"
        >
          {BODY_AREAS.map((a) => {
            const on = p.protectAreas?.includes(a) === true;
            return (
              <Button
                key={a}
                aria-pressed={on}
                pill
                size="md"
                color={on ? "primary" : "secondary"}
                variant={on ? "solid" : "outline"}
                onClick={() =>
                  update({
                    protectAreas: on
                      ? (p.protectAreas ?? []).filter((x) => x !== a)
                      : [...(p.protectAreas ?? []), a],
                  })
                }
              >
                {BODY_AREA_LABEL[a]}
              </Button>
            );
          })}
        </div>
      );
    case "longestRun":
      return (
        <>
          <Choice
            label="Längster Lauf in Minuten"
            value={
              p.longestRun === undefined ? undefined : String(p.longestRun)
            }
            onChange={(m) => pick({ longestRun: Number(m) })}
            options={numbers([20, 30, 45, 60, 75, 90, 120], " Min.")}
          />
        </>
      );
    case "longRun":
      return (
        <div className="flex flex-col gap-3">
          <Choice
            label="Langer Lauf in Minuten"
            value={
              p.longRunMax === undefined ? undefined : String(p.longRunMax)
            }
            onChange={(m) =>
              update({ longRunMax: Number(m), longRunFirm: p.longRunFirm })
            }
            options={numbers([45, 60, 90, 120, 150, 180], " Min.")}
          />
          <Checkbox
            checked={p.longRunFirm === true}
            onCheckedChange={(longRunFirm) => update({ longRunFirm })}
            label="Nie länger als das"
            disabled={p.longRunMax === undefined}
          />
        </div>
      );
    case "places":
      return (
        <MultiSegmented
          label="Ort"
          value={p.places}
          onChange={(places) => update({ places })}
          options={PLACES.map((pl) => ({ value: pl, label: PLACE_LABEL[pl] }))}
        />
      );
    case "runGoals":
      return (
        <MultiChoice
          label="Hauptziel Laufen"
          value={p.runGoals}
          onChange={(runGoals) => update({ runGoals })}
          options={RUN_GOALS.map((g) => ({
            value: g,
            label: RUN_GOAL_LABEL[g],
          }))}
        />
      );
    case "runDays":
      return (
        <div className="flex flex-col gap-3">
          {p.daysChange === true ? (
            <Choice
              label="Läufe pro Woche"
              value={p.runsPerWeek ? String(p.runsPerWeek) : undefined}
              onChange={(n) => update({ runsPerWeek: Number(n) })}
              // With strength a run needs a day of the total or a strength
              // day to follow: never more runs than days.
              options={numbers(
                p.strength && p.days
                  ? DAY_COUNTS.filter((n) => n <= p.days!)
                  : DAY_COUNTS,
              )}
            />
          ) : (
            <>
              {p.strength && (
                <p className="m-0 text-xs text-secondary">
                  An einem Krafttag läufst du nach dem Krafttraining.
                </p>
              )}
              <MultiSegmented
                label="Lauftage"
                value={p.runDays}
                onChange={(runDays) => {
                  // At least one day stays: a run answer needs one.
                  if (runDays.length) update({ runDays });
                }}
                options={WEEKDAYS.map((d, i) => ({
                  value: d,
                  label: WEEKDAY_SHORT[i],
                  ...(p.strength && p.trainingDays?.includes(d)
                    ? { hint: "Kraft" }
                    : {}),
                }))}
              />
            </>
          )}
          {/* With strength the question of changing days is asked there. */}
          {!p.strength && <DaysChangeToggle p={p} update={update} />}
          <DayNote
            p={p}
            shown={
              p.daysChange === true
                ? p.runsPerWeek !== undefined
                : !!p.runDays?.length
            }
          />
        </div>
      );

    case "priority":
      return (
        <Choice
          label="Schwerpunkt"
          value={p.priority}
          onChange={(priority) => pick({ priority })}
          options={DAY_PRIORITIES.map((v) => ({
            value: v,
            label: DAY_PRIORITY_LABEL[v],
          }))}
        />
      );
    case "performance":
      return area === "run" ? (
        <RunPerformance p={p} update={update} />
      ) : (
        <StrengthPerformance p={p} update={update} />
      );
    case "exercises":
      return <ExerciseQuestion p={p} update={update} />;
    case "mobilityFocus":
      return (
        <MultiChoice
          label="Hauptziel Mobility"
          value={p.mobilityFocus}
          onChange={(mobilityFocus) => update({ mobilityFocus })}
          options={MOB_FOCUS.map((f) => ({
            value: f,
            label: MOB_FOCUS_LABEL[f],
          }))}
        />
      );
    case "placement":
      return (
        <Choice
          label="Mobility: wann"
          value={p.placement}
          onChange={(placement) => pick({ placement })}
          options={PLACEMENTS}
        />
      );
    case "job":
      return (
        <Choice
          label="Alltag"
          value={p.job}
          onChange={(job) => pick({ job })}
          options={JOBS.map((j) => ({ value: j, label: JOB_LABEL[j] }))}
        />
      );
    case "morningMinutes":
      return (
        <Choice
          label="Dauer"
          value={p.morningMinutes ? String(p.morningMinutes) : undefined}
          onChange={(m) => pick({ morningMinutes: Number(m) })}
          options={numbers(MORNING_MINUTES, " Min.")}
        />
      );
    default:
      return null;
  }
}

const AREA_LABEL: Record<AreaId, string> = {
  strength: "Krafttraining",
  run: "Laufen",
  mobility: "Mobility",
  morning: "Morgenroutine",
};

/* ------------------------------------------------------------------ Start */

export function Welcome({ update }: Pick<Props, "update">) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-secondary-soft">
          <Dumbbell className="size-6" />
        </span>
        <h2 className="heading-xl m-0">Willkommen bei Arnold</h2>
        <p className="m-0 text-secondary">
          Ich bin dein Trainingspartner. Ich baue dir einen Plan, der zu deinem
          Alltag passt, und halte ihn aktuell.
        </p>
      </div>
      <div className="flex flex-col gap-2.5">
        {[
          {
            path: "arnold_plan" as const,
            title: "Plan mit Arnold erstellen",
            text: "Ein paar Fragen, dann steht dein Plan.",
          },
          {
            path: "own_plan" as const,
            title: "Eigenen Plan übernehmen",
            text: "Schick mir deinen Plan als Text oder Foto.",
          },
        ].map((o) => (
          <button
            key={o.path}
            type="button"
            onClick={() => update({ path: o.path })}
            className="flex items-center gap-3 rounded-2xl border border-default bg-surface p-4 text-left transition-colors hover:bg-secondary-soft active:bg-secondary-soft focus-visible:outline-2"
          >
            <span className="flex flex-col">
              <span className="font-medium">{o.title}</span>
              <span className="text-sm text-secondary">{o.text}</span>
            </span>
          </button>
        ))}
      </div>
      <Tip>Oder erzähl es mir einfach im Chat.</Tip>
    </div>
  );
}

export function Tip({ children }: { children: React.ReactNode }) {
  return (
    <p className="m-0 flex items-start gap-2 text-sm text-secondary">
      <Mic className="mt-0.5 size-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

export function OwnPlan({
  confirmed,
  update,
}: Pick<Props, "update"> & {
  /** Health notice, minimum age and terms are confirmed. */
  confirmed: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      <h2 className="heading-lg m-0">Dein eigener Plan</h2>
      <HealthNotice confirmed={confirmed} update={update} />
      <Alert
        color="info"
        variant="soft"
        title="Schick mir deinen Plan im Chat"
        description="Als Text, Foto oder Sprachnotiz. Ich übertrage ihn und zeige ihn dir."
      />
      <Button
        color="secondary"
        variant="ghost"
        onClick={() => update({ path: "arnold_plan" })}
      >
        Doch lieber mit Arnold
      </Button>
    </div>
  );
}

/* ----------------------------------------------------------------- Profil */

export function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-xl bg-secondary-soft px-2.5 py-2">
      <span className="text-xs leading-tight text-secondary">{label}</span>
      <span className="text-sm leading-tight font-semibold break-words hyphens-auto">
        {value}
      </span>
    </div>
  );
}

/**
 * The health notice, the minimum age and the terms come first and are
 * required. Three ticks send one confirmation (the server sets the time and
 * keeps the text version); it is not taken back here.
 */
function HealthNotice({
  confirmed,
  update,
}: {
  confirmed: boolean;
  update: (change: Partial<CardProfile>) => void;
}) {
  const [read, setRead] = useState(false);
  const [adult, setAdult] = useState(false);
  const [terms, setTerms] = useState(false);
  const tick = (which: "read" | "adult" | "terms", on: boolean) => {
    const next = { read, adult, terms, [which]: on };
    setRead(next.read);
    setAdult(next.adult);
    setTerms(next.terms);
    if (next.read && next.adult && next.terms) update({ healthNotice: true });
  };
  return (
    <Section
      title="Bevor wir anfangen"
      aside={
        confirmed ? (
          <CheckCircleFilled
            className="size-4 text-success"
            role="img"
            aria-label="bestätigt"
          />
        ) : (
          <Badge color="secondary" variant="soft" size="sm">
            Pflicht
          </Badge>
        )
      }
    >
      <p className="m-0 text-sm text-secondary">{HEALTH_NOTICE_TEXT_DE}</p>
      <div className="flex flex-col gap-2.5">
        <Checkbox
          checked={confirmed || read}
          disabled={confirmed}
          onCheckedChange={(on) => tick("read", on)}
          label="Ich habe das gelesen"
        />
        <Checkbox
          checked={confirmed || adult}
          disabled={confirmed}
          onCheckedChange={(on) => tick("adult", on)}
          label={HEALTH_NOTICE_ADULT_DE.replace(/\.$/, "")}
        />
        <Checkbox
          checked={confirmed || terms}
          disabled={confirmed}
          onCheckedChange={(on) => tick("terms", on)}
          label={TERMS_ACCEPTED_DE.replace(/\.$/, "")}
        />
      </div>
      <LegalLinks />
      {!confirmed && read && terms && !adult && (
        <Alert
          color="info"
          variant="soft"
          title={`Arnold erstellt Pläne erst ab ${MIN_AGE_YEARS}.`}
          description="Ohne diese Bestätigung kann ich keinen Plan bauen."
        />
      )}
    </Section>
  );
}

function EditsLostWarning() {
  return (
    <Alert
      color="warning"
      variant="soft"
      title="Deine Änderungen gehen verloren"
      description="Ein neuer Plan ersetzt diesen Vorschlag samt dem, was du daran geändert hast. Nur verschobene Krafttage bleiben, wenn sie noch passen."
    />
  );
}

/**
 * Where the user is in the editor: the open area and whether it opened by
 * itself. Kept by the card, not by the
 * editor: while the plan is asked for, the editor is replaced by the wait, and
 * a refusal brings the user back to the same place with the same answers.
 */
export function useEditorUi() {
  const [openArea, setOpenArea] = useState<AreaId | null>(null);
  // Whether the open area opened by itself, after the one before was done.
  const [followed, setFollowed] = useState(false);
  return {
    openArea,
    followed,
    show: (area: AreaId | null, byItself = false) => {
      setFollowed(byItself);
      setOpenArea(area);
    },
  };
}
export type EditorUi = ReturnType<typeof useEditorUi>;

export function ProfileStep({
  view,
  busy,
  update,
  onCreate,
  losesEdits = false,
  buildError = null,
  finished = false,
  ui: kept,
  bodyConsent,
}: Props & {
  onCreate: () => void;
  /** Gives the consent to body data; its fields open only with it. */
  bodyConsent: BodyConsentAction;
  /** A changed draft is waiting: a new plan would replace it. */
  losesEdits?: boolean;
  /** Why the server refused the plan, shown at the button. */
  buildError?: string | null;
  /**
   * Set up already ("Angaben ändern"): the card around has the title, and
   * the button builds a new draft next to the active plan.
   */
  finished?: boolean;
  /** The editor's place, when the card keeps it across the wait. */
  ui?: EditorUi;
}) {
  const [asked, setAsked] = useState(false);
  const p: CardProfile = view.profile;
  const own = useEditorUi();
  const { openArea, followed, show } = kept ?? own;
  const skipped = p.skipped ?? [];
  const missing = view.required
    .filter((r) => r.value === null)
    .map((r) => r.label);
  // Typed numbers outside the bounds are not sent; the field says why.
  const [invalid, setInvalid] = useState<
    Partial<Record<PersonNumberKey, string>>
  >({});
  const typed = (key: PersonNumberKey, text: string) => {
    const read = personNumber(key, text);
    const error = "error" in read ? read.error : undefined;
    setInvalid((i) => ({ ...i, [key]: error }));
    if ("value" in read) update({ [key]: read.value } as Partial<Profile>);
  };
  const errors = Object.values(invalid).filter(Boolean);
  // The days must fit the total (and leave a rest day) before a plan is asked.
  const dayNote = dayNoteOf(p);
  const noRestDay = dayNote.blocked;
  // The badge: the answers the plan needs, over all chosen areas.
  const overall = editorProgress(p);
  const skippedOf = (area: AreaId) =>
    new Set(
      skipped.flatMap((key) =>
        key.startsWith(`${area}:`) ? [key.slice(area.length + 1)] : [],
      ),
    );
  const flowOf = (area: AreaId, part: "main" | "extra") => (
    <QuestionFlow
      questions={areaQuestions(area, p, part)}
      skipped={skippedOf(area)}
      onSkip={(id) =>
        update({ skipped: [...new Set([...skipped, `${area}:${id}`])] })
      }
      onDone={() => {
        if (part === "main") show(nextArea(area, p), true);
      }}
      focusOnOpen={part === "main" && followed}
      render={(q, { next }) =>
        q.id === "protect" && !p.bodyConsent ? (
          <BodyConsent {...bodyConsent} />
        ) : (
          <AnswerInput
            area={area}
            id={q.id}
            p={p}
            update={update}
            next={next}
          />
        )
      }
    />
  );
  const extraAreas = extraAreasOf(p);
  const [more, setMore] = useState(false);

  return (
    <div className="flex flex-col gap-6" onClickCapture={swallowSecondTap}>
      {!finished && (
        <div className="flex items-center justify-between gap-3">
          <h2 className="heading-lg m-0">Dein Training</h2>
          {overall.total > 0 && (
            <Badge
              color={view.canCreatePlan ? "success" : "secondary"}
              variant="soft"
              pill
            >
              {overall.done} von {overall.total}
            </Badge>
          )}
        </div>
      )}

      <AnimateLayout
        hideOverflow
        initial={{ opacity: 0 }}
        enter={{ opacity: 1, duration: 250 }}
        exit={{ opacity: 0, duration: 150 }}
      >
        {
          <div key="form" className="flex flex-col gap-6">
            <HealthNotice confirmed={p.healthNotice === true} update={update} />

            <Section title="Was möchtest du machen?">
              <div className="flex flex-col gap-2.5">
                {AREA_IDS.map((area) => (
                  <Area
                    key={area}
                    label={AREA_LABEL[area]}
                    checked={p[area]}
                    open={openArea === area}
                    done={areaComplete(area, p)}
                    onChange={(checked) => {
                      update({ [area]: checked });
                      // Running joins changing strength days: how many of
                      // the days are strength comes first, where it is asked.
                      const strengthFirst =
                        area === "run" &&
                        checked &&
                        p.strength &&
                        p.daysChange === true &&
                        p.strengthDays === undefined;
                      if (checked) show(strengthFirst ? "strength" : area);
                      else if (openArea === area) show(null);
                    }}
                    onToggle={() => show(openArea === area ? null : area)}
                  >
                    {flowOf(area, "main")}
                  </Area>
                ))}
              </div>
            </Section>

            {hasArea(p) && (
              <div className="rounded-2xl border border-subtle bg-surface p-4">
                <button
                  type="button"
                  aria-expanded={more}
                  onClick={() => setMore((m) => !m)}
                  className="-m-4 flex w-[calc(100%+2rem)] items-center justify-between gap-3 p-4 text-left focus-visible:outline-2"
                >
                  <span className="flex flex-col">
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      Genauer machen
                      <OptionalBadge />
                    </span>
                    <span className="text-sm text-secondary">
                      Für passende Startgewichte und dein Tempo.
                    </span>
                  </span>
                  <ChevronDown
                    className={`size-4 shrink-0 text-secondary transition-transform duration-300 motion-reduce:transition-none ${more ? "rotate-180" : ""}`}
                  />
                </button>
                {more && (
                  <div className="mt-4 flex flex-col gap-6 border-t border-subtle pt-4">
                    <Section title="Über dich">
                      {p.bodyConsent ? (
                        <>
                          <SegmentedControl
                            aria-label="Geschlecht (optional)"
                            pill
                            block
                            value={p.sex ?? ""}
                            onChange={(sex) =>
                              update({ sex: sex as Profile["sex"] })
                            }
                          >
                            <SegmentedControl.Option value="female">
                              Weiblich
                            </SegmentedControl.Option>
                            <SegmentedControl.Option value="male">
                              Männlich
                            </SegmentedControl.Option>
                            <SegmentedControl.Option value="diverse">
                              Divers
                            </SegmentedControl.Option>
                          </SegmentedControl>
                          <div className="grid grid-cols-2 gap-3">
                            {(
                              [
                                ["Alter", "age", "Jahre", "numeric"],
                                ["Gewicht", "weight", "kg", "decimal"],
                              ] as const
                            ).map(([label, key, unit, mode]) => (
                              <label
                                key={key}
                                className="flex flex-col gap-1 text-sm"
                              >
                                {label}
                                <Input
                                  inputMode={mode}
                                  defaultValue={p[key] ?? ""}
                                  endAdornment={unit}
                                  invalid={invalid[key] !== undefined}
                                  onBlur={(e) => typed(key, e.target.value)}
                                />
                              </label>
                            ))}
                          </div>
                          {errors.length > 0 && (
                            <div role="alert" className="flex flex-col gap-1">
                              {errors.map((error) => (
                                <p
                                  key={error}
                                  className="m-0 text-sm text-danger"
                                >
                                  {error}
                                </p>
                              ))}
                            </div>
                          )}
                        </>
                      ) : (
                        <BodyConsent {...bodyConsent} />
                      )}
                    </Section>
                    {extraAreas.map((area) => (
                      <Section key={area} title={AREA_LABEL[area]}>
                        {flowOf(area, "extra")}
                      </Section>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-col gap-2">
              {asked && <EditsLostWarning />}
              <Button
                color="primary"
                size="lg"
                block
                loading={finished && busy !== null}
                disabled={!view.canCreatePlan || errors.length > 0 || noRestDay}
                onClick={() => {
                  if (losesEdits && !asked) setAsked(true);
                  else onCreate();
                }}
              >
                {asked
                  ? "Trotzdem neu erstellen"
                  : finished
                    ? "Neuen Entwurf erstellen"
                    : view.plan
                      ? "Plan neu erstellen"
                      : "Trainingsplan erstellen"}
              </Button>
              {asked && (
                <Button
                  color="secondary"
                  variant="outline"
                  block
                  onClick={() => setAsked(false)}
                >
                  Abbrechen
                </Button>
              )}
              {missing.length > 0 && (
                <p className="m-0 text-center text-sm text-secondary">
                  Es fehlt noch: {missing.join(", ")}
                </p>
              )}
              {errors.length > 0 && (
                <p className="m-0 text-center text-sm text-secondary">
                  Bitte prüfe erst deine Angaben unter „Über dich“.
                </p>
              )}
              {noRestDay && dayNote.message && (
                <p role="status" className="m-0 text-center text-sm">
                  {dayNote.message}
                </p>
              )}
              {/* Arnold's refusal, at the button that asked for the plan. */}
              {buildError && !noRestDay && (
                <Alert color="danger" variant="soft" title={buildError} />
              )}
            </div>
          </div>
        }
      </AnimateLayout>
    </div>
  );
}

type BuildFact = {
  icon: typeof Flask;
  title: string;
  text: string;
};

const FACT_SCIENCE: BuildFact = {
  icon: Flask,
  title: "Wissenschaftlich fundiert",
  text: "Dein Plan folgt aktuellen Erkenntnissen der Trainingswissenschaft. Wie viel du trainierst, wie schwer und wie viel Erholung du bekommst, richtet sich nach deinem Ziel und deiner Erfahrung.",
};
const FACT_INDIVIDUAL: BuildFact = {
  icon: SettingsSlider,
  title: "Individuell berechnet",
  text: "Trainingstage, Dauer, Ort und Equipment bestimmen den Aufbau deiner Woche. Kein Standardplan, sondern deiner.",
};
const FACT_EXERCISES: BuildFact = {
  icon: Dumbbell,
  title: "Gezielte Übungsauswahl",
  text: "Aus über 300 Übungen wählt Arnold die, die zu deinem Ziel, deinem Equipment und deinen Vorlieben passen.",
};
const FACT_LOADS: BuildFact = {
  icon: Chart,
  title: "Präzise Startgewichte",
  text: "Arnold schätzt deine Ausgangslast aus deinen Angaben und startet kontrolliert. So sitzt die Technik, und die Steigerung bleibt planbar.",
};
const FACT_PROGRESSION: BuildFact = {
  icon: Trending,
  title: "Einlaufphase, dann Progression",
  text: "Die ersten Wochen legen die Basis. Danach übernimmt Arnold die progressive Überlastung und passt Gewicht und Wiederholungen an deine Fortschritte an.",
};
const FACT_RUN: BuildFact = {
  icon: Pulse,
  title: "Laufen mit System",
  text: "Umfang und Intensität steigen schrittweise, harte Einheiten sind gezielt verteilt. So wirst du schneller, ohne dich zu überlasten.",
};
const FACT_BOTH: BuildFact = {
  icon: ShieldCheck,
  title: "Kraft und Laufen im Einklang",
  text: "Harte Läufe und Beintraining liegen nie am selben Tag. Belastung und Erholung sind aufeinander abgestimmt.",
};
const FACT_MOBILITY: BuildFact = {
  icon: Heart,
  title: "Beweglichkeit mit Plan",
  text: "Mobility und Morgenroutine fügen sich in deine Woche ein, ohne dein Training zu stören.",
};

/** What Arnold takes into account, for the areas the user chose. */
export function buildFactsOf(
  p: Pick<Profile, "strength" | "run" | "mobility" | "morning">,
): BuildFact[] {
  return [
    FACT_SCIENCE,
    FACT_INDIVIDUAL,
    ...(p.strength ? [FACT_EXERCISES, FACT_LOADS, FACT_PROGRESSION] : []),
    ...(p.run ? [FACT_RUN] : []),
    ...(p.strength && p.run ? [FACT_BOTH] : []),
    ...(p.mobility || p.morning ? [FACT_MOBILITY] : []),
  ];
}

const FACT_MS = 5500;

/** Rotating facts while the plan is built: what Arnold does, no fake progress. */
function BuildFacts({ facts }: { facts: BuildFact[] }) {
  const [at, setAt] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setAt((i) => (i + 1) % facts.length), FACT_MS);
    return () => clearInterval(id);
  }, [facts.length, at]);
  const fact = facts[at % facts.length]!;
  const Icon = fact.icon;
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-xs text-secondary">Worauf Arnold achtet</p>
      <Animate
        as="div"
        initial={{ opacity: 0 }}
        enter={{ opacity: 1, duration: 300 }}
        exit={{ opacity: 0, duration: 0 }}
        className="motion-reduce:*:!transition-none"
      >
        <div
          key={at}
          className="flex min-h-36 flex-col gap-2 rounded-2xl border border-subtle bg-surface p-4"
        >
          <div className="flex items-center gap-2.5">
            <Icon className="size-5 text-secondary" aria-hidden="true" />
            <h3 className="heading-xs m-0">{fact.title}</h3>
          </div>
          <p className="m-0 text-sm text-secondary">{fact.text}</p>
        </div>
      </Animate>
      <div className="flex justify-center gap-1.5">
        {facts.map((f, i) => (
          <button
            key={f.title}
            type="button"
            aria-label={f.title}
            aria-current={i === at % facts.length}
            onClick={() => setAt(i)}
            className={`size-1.5 rounded-full transition-colors focus-visible:outline-2 ${i === at % facts.length ? "bg-primary-solid" : "bg-[var(--color-border-strong)]"}`}
          />
        ))}
      </div>
    </div>
  );
}

/** The wait for ChatGPT's proposal: what is known, and no invented progress. */
export function Building({
  started,
  hint,
  facts,
  onAskAgain,
}: {
  /** ChatGPT has read the answers and is writing the plan. */
  started: boolean;
  hint: BuildHint;
  facts: BuildFact[];
  onAskAgain: () => void;
}) {
  return (
    <div className="flex flex-col gap-4 py-6">
      <ShimmerText
        as="h2"
        className="heading-lg m-0 motion-reduce:animate-none motion-reduce:bg-none motion-reduce:[-webkit-text-fill-color:currentColor]"
      >
        Deine Angaben werden ausgewertet …
      </ShimmerText>
      <div className="flex flex-col gap-4" aria-live="polite">
        <p className="m-0 text-secondary">
          {started
            ? "Dein Plan nimmt Form an: Übungen und Startgewichte werden zugeordnet"
            : "Unser Algorithmus berechnet den auf dich zugeschnittenen Trainingsplan"}
        </p>
      </div>
      <BuildFacts facts={facts} />
      {hint && (
        <div className="flex flex-col gap-3">
          <p className="m-0" aria-live="polite">
            {hint === "slow"
              ? "Das dauert länger als sonst."
              : "Die Planerstellung hat noch nicht begonnen."}
          </p>
          <Button color="secondary" variant="soft" block onClick={onAskAgain}>
            Noch einmal anfragen
          </Button>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- Plan */

const KIND_LABEL = {
  strength: "Krafttraining",
  run: "Laufen",
  mobility: "Mobility",
  morning: "Morgenroutine",
} as const;

/** Arnold's weekly sets per muscle group; none without its figures. */
const setsOf = (plan: Plan): [string, number][] =>
  (plan.weeklySets ?? []).map((r) => [r.muscle, r.sets]);

/** Weekly sets from which a group below its range still counts as solid. */
const SOLID_SETS_FROM = 5;

function VolumeChart({ plan }: { plan: Plan }) {
  const rows = setsOf(plan);
  const ranges = new Map(
    (plan.weeklySets ?? []).map((r) => [r.muscle, [r.min, r.max] as const]),
  );
  const stateOf = (muscle: string, n: number) => {
    const [min, max] = ranges.get(muscle) ?? [null, null];
    // Three stages (Kevin 23.12.2026): under the range is no failure. From
    // five weekly sets on a group is trained on a solid base.
    if (min !== null && n < min)
      return n >= SOLID_SETS_FROM ? ("solid" as const) : ("low" as const);
    if (max !== null && n > max) return "high" as const;
    return min !== null || max !== null ? ("ok" as const) : ("none" as const);
  };
  // One neutral colour: white in dark mode, black in light mode.
  const BAR = "bg-[var(--color-text-primary)]";
  const STATE_TEXT = {
    ok: "im Bereich",
    solid: "solide Basis",
    low: "wenig",
    high: "über dem Bereich",
    none: "",
  } as const;
  const [open, setOpen] = useState(false);
  // One muscle group at a time shows the exercises behind its figure.
  const [shown, setShown] = useState<string | null>(null);
  const exercisesOf = new Map(
    (plan.weeklySets ?? []).map((r) => [r.muscle, r.exercises ?? []]),
  );
  const judged = rows.filter(([m, n]) => stateOf(m, n) !== "none");
  const outside = judged.filter(([m, n]) => stateOf(m, n) !== "ok");
  // Groups without a range have their row too: the count says which it means.
  const unjudged = rows.length - judged.length;
  const countOf = (state: "solid" | "low" | "high") =>
    judged.filter(([m, n]) => stateOf(m, n) === state).length;
  const summary = judged.length
    ? [
        `${judged.length - outside.length} von ${judged.length}${unjudged ? " mit Ziel" : ""} im Zielbereich`,
        countOf("solid") > 0 && `${countOf("solid")} solide Basis`,
        countOf("low") > 0 && `${countOf("low")} wenig`,
        countOf("high") > 0 && `${countOf("high")} darüber`,
        unjudged > 0 && `${unjudged} ohne Ziel`,
      ]
        .filter(Boolean)
        .join(" · ")
    : "Direkte Arbeitssätze pro Muskelgruppe";
  const outsideText = outside
    .map(([m, n]) => `${m}: ${STATE_TEXT[stateOf(m, n)]}`)
    .join(" · ");
  // Without strength sessions there are no sets to count.
  if (!rows.length || !plan.days.some((d) => d.kind === "strength"))
    return null;
  // The bar is scaled to 20 sets: the upper end of the usual weekly range.
  const scale = Math.max(20, ...rows.map(([, n]) => n));
  // Rows are 20px high with a 10px gap. Closed: two rows in full and the
  // third fading out; the rest is not visible at all.
  const ROW = 30;
  const collapsible = rows.length > 2;
  const closedHeight = Math.min(rows.length, 3) * ROW - 10;
  const fade = collapsible && !open;
  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-subtle bg-surface p-4">
      <div className="flex flex-col">
        <h3 className="heading-xs m-0">Sätze pro Woche</h3>
        <span className="text-sm text-secondary">{summary}</span>
      </div>
      <div
        className="overflow-hidden transition-[max-height] duration-500 ease-out"
        style={{
          // Open: as high as its rows and the opened group need.
          maxHeight: collapsible
            ? open
              ? rows.length * ROW + (shown ? 400 : 0)
              : closedHeight
            : undefined,
          maskImage: fade
            ? "linear-gradient(to bottom, black 55%, transparent 100%)"
            : undefined,
          WebkitMaskImage: fade
            ? "linear-gradient(to bottom, black 55%, transparent 100%)"
            : undefined,
        }}
      >
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {rows.map(([muscle, n]) => {
            const list = exercisesOf.get(muscle) ?? [];
            const isShown = shown === muscle && list.length > 0;
            return (
              <li key={muscle} className="flex flex-col">
                <button
                  type="button"
                  disabled={list.length === 0}
                  aria-expanded={list.length > 0 ? isShown : undefined}
                  onClick={() => {
                    setShown(isShown ? null : muscle);
                    if (!isShown) setOpen(true);
                  }}
                  className="grid w-full grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)_1.75rem] items-center gap-3 rounded-md text-left focus-visible:outline-2 enabled:cursor-pointer enabled:hover:bg-secondary-soft"
                >
                  <span className="flex min-w-0 items-center gap-1 text-sm">
                    <span className="truncate">{muscle}</span>
                    {list.length > 0 && (
                      <ChevronDown
                        aria-hidden="true"
                        className={`size-3 shrink-0 text-secondary transition-transform duration-300 ${isShown ? "rotate-180" : ""}`}
                      />
                    )}
                  </span>
                  <span
                    className="relative h-2 rounded-full bg-secondary-soft"
                    role="img"
                    aria-label={`${muscle}: ${n} Sätze pro Woche${stateOf(muscle, n) !== "none" ? `, ${STATE_TEXT[stateOf(muscle, n)]}` : ""}`}
                  >
                    {(() => {
                      const [min, max] = ranges.get(muscle) ?? [null, null];
                      if (min === null || max === null) return null;
                      return (
                        <span
                          aria-hidden="true"
                          className="absolute -top-[3px] h-3.5 rounded border-2 border-success-outline"
                          style={{
                            left: `${Math.min(100, (min / scale) * 100)}%`,
                            width: `${Math.max(2, ((Math.min(max, scale) - min) / scale) * 100)}%`,
                          }}
                        />
                      );
                    })()}
                    <span
                      className={`block h-full rounded-full transition-all duration-700 ${BAR}`}
                      style={{ width: `${Math.min(100, (n / scale) * 100)}%` }}
                    />
                  </span>
                  <span className="text-right text-sm font-medium tabular-nums">
                    {n}
                  </span>
                  {/* The row names itself by what it shows; this adds what
                      the tap does. */}
                  {list.length > 0 && (
                    <span className="sr-only">
                      Übungen {isShown ? "ausblenden" : "zeigen"}
                    </span>
                  )}
                </button>
                {isShown && (
                  <ul
                    aria-label={`Übungen für ${muscle}`}
                    className="m-0 mt-2 flex list-none flex-col gap-1 rounded-lg bg-secondary-soft p-3"
                  >
                    {list.map((x) => (
                      <li
                        key={x.id}
                        className="grid grid-cols-[minmax(1.75rem,auto)_minmax(0,1fr)_auto] items-baseline gap-2 text-sm"
                      >
                        <span className="max-w-20 truncate text-xs text-secondary">
                          {x.day}
                        </span>
                        <span lang="de" className="hyphens-auto break-words">
                          {x.name}
                        </span>
                        <span className="tabular-nums text-secondary">
                          {x.sets} {x.sets === 1 ? "Satz" : "Sätze"}
                          {x.full ? "" : " · hilft mit"}
                        </span>
                      </li>
                    ))}
                    {list.some((x) => !x.full) && (
                      <li className="pt-1 text-xs text-secondary">
                        „Hilft mit“: Der Muskel arbeitet mit, die Sätze zählen
                        anteilig.
                      </li>
                    )}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      {judged.length > 0 && (
        <p className="m-0 flex items-center gap-2 text-xs text-secondary">
          <span
            aria-hidden="true"
            className="inline-block h-3.5 w-6 rounded border-2 border-success-outline"
          />
          Rahmen = Zielbereich pro Woche
        </p>
      )}
      {outsideText && (
        <p className="m-0 text-xs text-secondary">{outsideText}</p>
      )}
      {collapsible && (
        <Button
          color="secondary"
          variant="ghost"
          size="sm"
          pill
          className="self-center"
          aria-expanded={open}
          aria-label={
            open ? "Weniger Muskelgruppen zeigen" : "Alle Muskelgruppen zeigen"
          }
          onClick={() => {
            // Closing the list closes the opened group with it.
            if (open) setShown(null);
            setOpen((o) => !o);
          }}
        >
          <ChevronDown
            className={`size-4 transition-transform duration-300 ${open ? "rotate-180" : ""}`}
          />
        </Button>
      )}
    </section>
  );
}

function SampleWeek({ plan }: { plan: Plan }) {
  // Arnold's example week; without it nothing is arranged by the card.
  const days = plan.week;
  if (!days?.some((d) => d.length)) return null;
  const morningText = morningTextOf(plan);
  return (
    <section className="flex flex-col gap-2 rounded-2xl border border-subtle bg-surface p-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="heading-xs m-0">Beispielwoche</h3>
        {morningText && (
          <span className="text-xs text-secondary">{morningText}</span>
        )}
      </div>
      <WeekGrid days={weekStripOf(days)} />
    </section>
  );
}

/** Plain-language verdict for one muscle group. No red: a plan is never "bad". */
function volumeStatus(
  n: number,
  min: number,
  max: number,
  covered: boolean,
): { label: string; color: "success" | "warning" | "info"; bar: string } {
  if (n > max)
    return { label: "Mehr als nötig", color: "info", bar: "bg-info-solid" };
  if (n >= min)
    return {
      label: "Im Zielbereich",
      color: "success",
      bar: "bg-success-solid",
    };
  if (covered)
    return {
      label: "Wird mittrainiert",
      color: "success",
      bar: "bg-success-solid",
    };
  return {
    label: "Unter dem Zielbereich",
    color: "warning",
    bar: "bg-warning-solid",
  };
}

/** Facts taken straight from the saved answers, no model involved. */
function considered(p: Profile): string[] {
  const out: string[] = [];
  if (p.goals?.length) out.push(...p.goals.map((g) => GOAL_LABEL[g]));
  if (standNever(p.strengthStand)) out.push("Noch keine Erfahrung");
  else if (p.strengthStand?.years)
    out.push(
      {
        lt1: "Unter 1 Jahr Erfahrung",
        "1to3": "1 bis 3 Jahre Erfahrung",
        gt3: "Über 3 Jahre Erfahrung",
      }[p.strengthStand.years],
    );
  if (p.days) out.push(`${p.days} Trainingstage`);
  if (p.minutes) out.push(`${p.minutes} Min. pro Einheit`);
  if (p.places?.length) out.push(...p.places.map((x) => PLACE_LABEL[x]));
  if (p.run && p.runGoals?.length)
    out.push(...p.runGoals.map((g) => `Laufen: ${RUN_GOAL_LABEL[g]}`));
  if (p.mobility && p.job) out.push(JOB_LABEL[p.job]);
  return out;
}

function ReportSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5 border-t border-subtle pt-3 first:border-t-0 first:pt-0">
      <h4 className="m-0 text-sm font-medium">{title}</h4>
      {children}
    </div>
  );
}

/** Collapsed row; the report comes from the plan, written by the model. */
function PlanExplanationRow({
  plan,
  profile,
  onAsk,
  findings = [],
  inCard = false,
}: {
  plan: Plan;
  profile?: Profile;
  onAsk?: (sentence: string) => void;
  /** The check's remarks, already merged; shown inside the report. */
  findings?: FindingRow[];
  /** Quiet full-width row inside the header card instead of a pill. */
  inCard?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLElement>(null);
  // A tap anywhere outside the report closes it again.
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const x = plan.explanation;
  const why = plan.why?.join(" ") ?? "";
  if (!x && !why && !findings.length) return null;
  const sets = new Map(setsOf(plan));
  const facts = profile ? considered(profile) : [];
  const scale = Math.max(
    20,
    ...(x?.volume ?? []).map((v) => Math.max(v.max, sets.get(v.muscle) ?? 0)),
  );
  return (
    <section
      ref={root}
      className={`flex flex-col ${inCard ? "gap-0" : "gap-3"}`}
    >
      {inCard ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex w-full cursor-pointer items-center justify-between border-0 bg-transparent p-0 text-left text-md"
        >
          Erklärung zum Plan
          <ChevronDown
            className={`size-4 text-secondary transition-transform duration-300 ${open ? "rotate-180" : ""}`}
          />
        </button>
      ) : (
        <Button
          color="secondary"
          variant="outline"
          size="sm"
          pill
          className="self-start"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          Erklärung zum Plan
          <ChevronDown
            className={`size-4 transition-transform duration-300 ${open ? "rotate-180" : ""}`}
          />
        </Button>
      )}
      <AnimateLayout
        hideOverflow
        initial={{ opacity: 0 }}
        enter={{ opacity: 1, duration: 200 }}
        exit={{ opacity: 0, duration: 100 }}
      >
        {open && (
          <div
            key="body"
            className={
              inCard
                ? "flex flex-col gap-3 pt-1"
                : "flex flex-col gap-3 rounded-2xl border border-subtle bg-surface p-4"
            }
          >
            {why && (
              <div className="flex flex-col gap-2" data-testid="plan-why">
                {(plan.why ?? []).map((line) => (
                  <p key={line} className="m-0 text-sm">
                    {line}
                  </p>
                ))}
              </div>
            )}
            {findings.length > 0 && (
              <ReportSection title="Worauf du achten kannst">
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {findings.map((f) => (
                    <li key={f.key} className="flex flex-col gap-0.5 text-sm">
                      <span>{f.message}</span>
                      {f.hint && (
                        <span className="text-secondary">{f.hint}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </ReportSection>
            )}
            {x && (
              <ReportSection title="Dein Plan in einem Satz">
                <p className="m-0 text-sm text-secondary">{x.summary}</p>
              </ReportSection>
            )}

            {facts.length > 0 && (
              <ReportSection title="Das habe ich berücksichtigt">
                <div className="flex flex-wrap gap-1.5">
                  {facts.map((f) => (
                    <Badge
                      key={f}
                      color="secondary"
                      variant="soft"
                      size="sm"
                      pill
                    >
                      {f}
                    </Badge>
                  ))}
                </div>
              </ReportSection>
            )}

            {x && (
              <>
                <ReportSection title="Warum dieser Aufbau">
                  <p className="m-0 text-sm text-secondary">{x.split}</p>
                </ReportSection>

                {x.volume.length > 0 && (
                  <ReportSection title="Wie viel du pro Muskel trainierst">
                    <p className="m-0 text-sm text-secondary">
                      Ein Satz ist ein Block Wiederholungen, zum Beispiel 8 Mal
                      Bankdrücken. Der grüne Streifen zeigt, wie viele Sätze pro
                      Woche für dein Ziel passen. Bei jedem Muskel steht, ob
                      dein Plan darin, darunter oder darüber liegt.
                    </p>
                    <ul className="m-0 mt-1 flex list-none flex-col gap-3.5 p-0">
                      {x.volume.map((v) => {
                        const n = sets.get(v.muscle) ?? 0;
                        const st = volumeStatus(n, v.min, v.max, !!v.note);
                        return (
                          <li key={v.muscle} className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-sm">{v.muscle}</span>
                              <Badge
                                color={st.color}
                                variant="soft"
                                size="sm"
                                pill
                              >
                                {st.label}
                              </Badge>
                            </div>
                            <div
                              className="relative h-2 w-full overflow-hidden rounded-full bg-secondary-soft"
                              role="img"
                              aria-label={`${v.muscle}: ${n} Sätze, empfohlen ${v.min} bis ${v.max}: ${st.label}`}
                            >
                              <span
                                className="absolute top-0 h-full bg-success-soft"
                                style={{
                                  left: `${(v.min / scale) * 100}%`,
                                  width: `${((v.max - v.min) / scale) * 100}%`,
                                }}
                              />
                              <span
                                className={`absolute top-0 left-0 h-full rounded-full ${st.bar}`}
                                style={{
                                  width: `${Math.min(100, (n / scale) * 100)}%`,
                                }}
                              />
                            </div>
                            <span className="text-xs text-secondary">
                              {n} {n === 1 ? "Satz" : "Sätze"} pro Woche,
                              passend wären {v.min} bis {v.max}.
                              {v.note ? ` ${v.note}` : ""}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                    <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-secondary">
                      <span className="flex items-center gap-1">
                        <span className="size-2 rounded-full bg-success-solid" />
                        im Zielbereich
                      </span>
                      <span className="flex items-center gap-1">
                        <span className="size-2 rounded-full bg-warning-solid" />
                        darunter
                      </span>
                      <span className="flex items-center gap-1">
                        <span className="size-2 rounded-full bg-success-soft" />
                        grüner Streifen = passender Bereich
                      </span>
                    </p>
                  </ReportSection>
                )}

                {x.exercises.length > 0 && (
                  <ReportSection title="Die wichtigsten Übungen und warum">
                    <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                      {x.exercises.map((e) => (
                        <li key={e.name} className="flex flex-col text-sm">
                          <span>{e.name}</span>
                          <span className="text-secondary">{e.reason}</span>
                        </li>
                      ))}
                    </ul>
                  </ReportSection>
                )}

                <ReportSection title="So steigerst du dich">
                  <p className="m-0 text-sm text-secondary">{x.progression}</p>
                </ReportSection>

                {x.adjust.length > 0 && onAsk && (
                  <ReportSection title="So passt du den Plan an">
                    <div className="flex flex-wrap gap-1.5">
                      {x.adjust.map((a) => (
                        <Button
                          key={a}
                          color="secondary"
                          variant="outline"
                          size="sm"
                          pill
                          onClick={() => onAsk(a)}
                        >
                          {a}
                        </Button>
                      ))}
                    </div>
                    <p className="m-0 text-xs text-secondary">
                      Tippe einen Vorschlag an oder sag es im Chat in eigenen
                      Worten.
                    </p>
                  </ReportSection>
                )}

                {x.unknowns.length > 0 && (
                  <ReportSection title="Was ich nicht wusste">
                    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-secondary">
                      {x.unknowns.map((u) => (
                        <li key={u}>{u}</li>
                      ))}
                    </ul>
                  </ReportSection>
                )}
              </>
            )}

            <Button
              color="secondary"
              variant="ghost"
              size="sm"
              pill
              className="self-center"
              onClick={() => {
                setOpen(false);
                root.current?.scrollIntoView({
                  block: "nearest",
                  behavior: "smooth",
                });
              }}
            >
              <ChevronDown className="size-4 rotate-180" /> Schließen
            </Button>
          </div>
        )}
      </AnimateLayout>
    </section>
  );
}

/**
 * The goals Arnold suggests, in the dashboard's goals card (same `Peek`); the
 * kept ones are created on finishing.
 */
function GoalsProposal({
  goals,
  added,
  chosen,
  onToggle,
  onRemove,
  onAdd,
  exercises,
  missing = [],
  noneReason = null,
}: {
  goals: CardGoal[];
  /** Goals the user named, here or in the chat, created with the others. */
  added: readonly AddedGoal[];
  chosen: (key: string) => boolean;
  onToggle: (key: string) => void;
  onRemove: (goal: AddedGoal) => void;
  onAdd: (goal: AddedGoal) => void;
  /** What a new goal can be about. */
  exercises: ReturnType<typeof goalExercises>;
  /** Lifts with a stated figure whose exercise is not in the plan. */
  missing?: string[];
  /** Why there is no goal at all (`noGoalsReasonOf`); null: nothing to say. */
  noneReason?: string | null;
}) {
  const [adding, setAdding] = useState(false);
  const note = missing.length > 0 && (
    <p className="m-0 text-sm text-secondary" data-testid="goals-missing">
      Ohne Ziel, weil die Übung nicht im Plan steht: {missing.join(", ")}.
    </p>
  );
  const named = added.length > 0 && (
    <ul
      aria-label="Vorgemerkte Ziele"
      className="m-0 flex list-none flex-col p-0"
    >
      {added.map((goal) => (
        <li
          key={addedGoalText(goal)}
          className="flex min-h-11 items-center justify-between gap-3 text-sm"
        >
          <span className="min-w-0">{addedGoalText(goal)}</span>
          <Button
            color="secondary"
            variant="ghost"
            size="sm"
            pill
            aria-label={`${addedGoalText(goal)} entfernen`}
            onClick={() => onRemove(goal)}
          >
            Entfernen
          </Button>
        </li>
      ))}
    </ul>
  );
  const add = adding ? (
    <GoalForm
      exercises={exercises}
      onCancel={() => setAdding(false)}
      onSave={(goal) => {
        setAdding(false);
        onAdd(goal);
      }}
    />
  ) : added.length < ADDED_GOALS_MAX ? (
    <Button
      color="secondary"
      variant="soft"
      block
      onClick={() => setAdding(true)}
    >
      Ziel hinzufügen
    </Button>
  ) : (
    <p className="m-0 text-sm text-secondary">
      Mehr als {ADDED_GOALS_MAX} eigene Ziele gehen nicht. Entferne erst eines.
    </p>
  );
  if (!goals.length)
    return noneReason || named ? (
      <div
        className="flex flex-col gap-3 rounded-2xl border border-subtle bg-surface p-4"
        data-testid="goals-missing"
      >
        <div className="flex flex-col gap-0.5">
          <h3 className="heading-xs m-0">Deine Ziele</h3>
          {noneReason && !named && (
            <p className="m-0 text-sm text-secondary">{noneReason}</p>
          )}
        </div>
        {named}
        {add}
      </div>
    ) : (
      note || null
    );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h3 className="heading-xs m-0">Deine Ziele</h3>
        <p className="m-0 text-sm text-secondary">
          Aus deinen Angaben. Abwählen mit einem Tipp.
        </p>
      </div>
      <Peek
        title=""
        showAll
        summary=""
        empty="Noch keine Ziele."
        rows={goals.map((g) => (
          <div
            key={g.key}
            className="grid grid-cols-[minmax(0,1fr)_4.75rem_1rem_4.75rem] items-center gap-x-1 text-sm tabular-nums"
          >
            <Checkbox
              checked={chosen(g.key)}
              onCheckedChange={() => onToggle(g.key)}
              label={g.label}
            />
            <span className="text-right text-secondary">{g.from}</span>
            <span className="text-center text-secondary">
              {g.from ? "→" : ""}
            </span>
            <span className="font-medium">{g.to}</span>
          </div>
        ))}
        footer={
          <div className="flex flex-col gap-2">
            {named}
            {add}
          </div>
        }
      />
      {note}
    </div>
  );
}

/* ----------------------------------------------------------- week timeline */

/**
 * The plan's sessions by weekday, Monday first: the weekday the plan stores,
 * else Arnold's example week (kinds per day, in order). Null when a session
 * finds no day: the card then keeps the list by kind.
 */
export function weekTimelineOf(plan: Plan): PlanDay[][] | null {
  const sessions = plan.days.filter((d) => d.kind !== "morning");
  if (sessions.length === 0) return null;
  const rows: PlanDay[][] = Array.from({ length: 7 }, () => []);
  const left: PlanDay[] = [];
  for (const d of sessions) {
    const day = d.weekday ?? d.weekdays?.[0] ?? null;
    if (day !== null && day >= 1 && day <= 7) rows[day - 1]!.push(d);
    else left.push(d);
  }
  if (left.length > 0) {
    const week = plan.week;
    if (!week) return null;
    week.forEach((kinds, i) => {
      for (const kind of kinds) {
        const at = left.findIndex((d) => d.kind === kind);
        if (at >= 0) rows[i]!.push(left.splice(at, 1)[0]!);
      }
    });
    if (left.length > 0) return null;
  }
  return rows;
}

const DOT = {
  strength: "border-2 border-info-outline bg-surface",
  run: "border-2 border-[var(--pink-300)] bg-surface",
  mobility: "border-2 border-success-outline bg-surface",
  morning: "border-2 border-[var(--color-text-primary)] bg-surface",
} as const;

/** The card's outline in the color of its kind, as in the week strip. */
const CARD_BORDER: Partial<Record<PlanDay["kind"], string>> = {
  strength: "border-info-outline",
  run: "border-[var(--pink-300)]",
  mobility: "border-success-outline",
  morning: "border-[var(--color-text-primary)]",
};

/** One line of the week timeline: weekday, rail, card. */
function TimelineRow({
  label,
  busy = true,
  dot,
  wide = false,
  children,
}: {
  label?: string;
  /** False on a rest day: a small dot and a quiet label. */
  busy?: boolean;
  dot: string;
  /** The card is open: it takes the full width, weekday and rail give way. */
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex">
      {!wide && (
        <div className="mr-3 flex shrink-0 gap-2">
          <span
            className={`w-12 pt-4 text-right text-sm ${busy ? "font-medium" : "text-secondary"}`}
          >
            {label}
          </span>
          <span className="relative w-4">
            <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-secondary-soft" />
            <span
              className={`absolute left-1/2 -translate-x-1/2 rounded-full ${busy ? "top-4 size-3" : "top-[1.15rem] size-2"} ${dot}`}
              aria-hidden="true"
            />
          </span>
        </div>
      )}
      <div className={`min-w-0 flex-1 ${busy ? "pb-2.5" : ""}`}>{children}</div>
    </div>
  );
}

/**
 * Weekdays on the left, the sessions in week order on a rail (Kevin, 06.12.).
 * An open card takes the full width and names its day itself (27.12.).
 */
function WeekTimeline({
  rows,
  routines,
  openId,
  card,
  cardio = [],
}: {
  rows: PlanDay[][];
  /** Own cardio units; their day is no rest day. */
  cardio?: CardioUnit[];
  /** Routines that belong to the week, not to a day: label ("Täglich") and card. */
  routines: { label: string; day: PlanDay }[];
  /** The session whose card is open. */
  openId: string | null;
  /** The card of a session; `when` is the day an open card has to name. */
  card: (d: PlanDay, when: string) => React.ReactNode;
}) {
  return (
    <ol aria-label="Wochenplan" className="m-0 flex list-none flex-col p-0">
      {rows.map((entries, i) => {
        const day = i + 1;
        const units = cardio.filter((c) => c.weekday === day);
        // The weekday stands once, at the first card that is not open.
        const labelled = entries.find((d) => d.id !== openId);
        return (
          <li key={day}>
            {entries.length + units.length === 0 && (
              <TimelineRow
                label={WEEKDAY_SHORT[i]}
                busy={false}
                dot="border border-strong bg-surface"
              >
                <span className="block py-3 text-sm text-secondary">
                  Ruhetag
                </span>
              </TimelineRow>
            )}
            {entries.map((d) => (
              <TimelineRow
                key={d.id}
                label={d === labelled ? WEEKDAY_SHORT[i] : undefined}
                dot={DOT[d.kind]}
                wide={d.id === openId}
              >
                {card(d, WEEKDAY_NAMES[i]!)}
              </TimelineRow>
            ))}
            {units.map((c, n) => (
              <TimelineRow
                key={c.sessionId}
                label={!labelled && n === 0 ? WEEKDAY_SHORT[i] : undefined}
                dot="border-2 border-strong bg-surface"
              >
                <div className="flex flex-col rounded-2xl border border-strong bg-surface p-4">
                  <span className="heading-xs m-0">{c.name}</span>
                  <span className="text-sm text-secondary">
                    {cardioLine(c)}
                  </span>
                </div>
              </TimelineRow>
            ))}
          </li>
        );
      })}
      {routines.map(({ label, day }) => (
        <li key={day.id}>
          <TimelineRow label={label} dot={DOT.morning} wide={day.id === openId}>
            {card(day, label)}
          </TimelineRow>
        </li>
      ))}
    </ol>
  );
}

export function PlanOverview({
  plan: storedPlan,
  profile,
  onAsk,
  goals,
  editing,
  week,
  extras,
  dayPicker,
  finisher,
  explanationAbove,
}: {
  plan: Plan;
  profile?: Profile;
  onAsk?: (sentence: string) => void;
  /** Exercise id → goal line ("Ziel 110 kg × 5"). */
  goals?: Map<string, string>;
  /** The setup's proposal: strength sessions get editable rows (OBP-006). */
  editing?: {
    sessions: Map<string, ProposalSession>;
    editor: ProposalEditor;
    /** The plan screen: the exercise of a goal keeps its mark and line. */
    markGoals?: boolean;
  };
  /** Replaces the example week (the proposal lets the days be chosen). */
  week?: React.ReactNode;
  /** Route v2: leg load, hold time, supersets, cardio, findings (W7-02). */
  extras?: PlanExtras | null;
  /** The proposal: the weekday chooser inside a session's card. */
  dayPicker?: (d: PlanDay) => React.ReactNode;
  /** The explanation sits above the card already (the proposal). */
  explanationAbove?: boolean;
  /** The proposal: optional light cardio after each strength session. */
  finisher?: {
    checked: boolean;
    disabled: boolean;
    onChange: (on: boolean) => void;
  };
}) {
  const plan = useMemo(
    () => withRunPaces(storedPlan, profile?.runRef, localToday()),
    [storedPlan, profile?.runRef],
  );
  const [openId, setOpenId] = useState<string | null>(null);
  const [panel, setPanel] = useState<OpenPanel>(null);
  const missing = editing ? missingLoadsOf(editing.sessions) : 0;
  const goalOf = (exerciseId?: string) =>
    exerciseId ? goals?.get(exerciseId) : undefined;
  const dayCard = (
    d: PlanDay,
    n: number | null,
    morning: string | null,
    /** In the timeline: the day an open card names, its rail being gone. */
    when?: string,
  ) => {
    const open = openId === d.id;
    const editable = editing?.sessions.get(d.id);
    // A few minutes over are inside the estimate: said from five on.
    const over = extras?.strengthOverBudget?.get(d.id);
    const duration = over && over.minutes - over.budget >= 5 ? over : null;
    return (
      <div
        className={`overflow-hidden rounded-2xl border bg-surface ${CARD_BORDER[d.kind] ?? "border-subtle"}`}
      >
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpenId(open ? null : d.id)}
          className="flex w-full items-center gap-3 p-4 text-left transition-colors hover:bg-secondary-soft focus-visible:outline-2"
        >
          {n !== null && (
            <span
              className={`flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-medium transition-colors duration-300 ${open ? "bg-primary-solid text-white" : "bg-secondary-soft"}`}
            >
              {n}
            </span>
          )}
          <span className="flex min-w-0 flex-1 flex-col">
            {open && when && (
              <span className="text-sm font-medium">{when}</span>
            )}
            <span lang="de" className="heading-xs m-0 hyphens-auto break-words">
              {d.name}
            </span>
            <span
              lang="de"
              className="line-clamp-2 hyphens-auto break-words text-sm text-secondary"
            >
              {d.focus}
            </span>
          </span>
          <span className="shrink-0">
            <Badge color="secondary" variant="soft" pill>
              {d.summary ??
                `${d.exercises.length} ${d.exercises.length === 1 ? "Übung" : "Übungen"}`}
            </Badge>
          </span>
          <ChevronDown
            className={`size-4 shrink-0 text-secondary transition-transform duration-300 ${open ? "rotate-180" : ""}`}
          />
        </button>
        {duration && (
          <p className="m-0 px-4 pb-3 text-sm text-secondary">
            Geschätzt {duration.minutes} statt {duration.budget} Min. für Kraft.
          </p>
        )}
        <AnimateLayout
          hideOverflow
          initial={{ opacity: 0 }}
          enter={{ opacity: 1, duration: 200 }}
          exit={{ opacity: 0, duration: 100 }}
        >
          {open && editable && editing && (
            <div key="edit" className="border-t border-subtle px-4 pb-1">
              <ProposalExercises
                session={editable}
                goals={editing.markGoals ? goals : undefined}
                editor={editing.editor}
                panel={panel}
                setPanel={setPanel}
              />
            </div>
          )}
          {open && !editable && (
            <ul
              key="list"
              className="m-0 flex list-none flex-col border-t border-subtle px-4 pb-2"
            >
              {d.exercises.map((e, n) => (
                <li
                  key={e.id}
                  className="flex items-center gap-3 border-b border-subtle py-3 last:border-b-0"
                >
                  <span className="w-4 shrink-0 text-sm text-secondary tabular-nums">
                    {n + 1}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex items-center gap-1.5">
                      {goalOf(e.exerciseId) && (
                        <Flag
                          className="size-4 shrink-0 text-success"
                          aria-label="Zielübung"
                        />
                      )}
                      {e.name}
                    </span>
                    {goalOf(e.exerciseId) && (
                      <span className="text-xs text-success">
                        {goalOf(e.exerciseId)}
                      </span>
                    )}
                    {e.note && (
                      <span className="text-xs text-secondary">{e.note}</span>
                    )}
                    {e.steps?.map((step, i) => (
                      <span
                        key={`${i}-${step}`}
                        className="text-sm text-secondary"
                      >
                        {step}
                      </span>
                    ))}
                    {!e.steps && (
                      <span className="flex flex-wrap items-center gap-1.5">
                        {extras?.items.get(e.id)?.superset && (
                          <Badge color="info" variant="soft" size="sm">
                            Supersatz {extras.items.get(e.id)!.superset}
                          </Badge>
                        )}
                        <Badge color="secondary" variant="outline" size="sm">
                          {extras?.items.get(e.id)?.hold ??
                            e.detail ??
                            `${e.sets ?? "?"} × ${e.reps}`}
                        </Badge>
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-right tabular-nums">
                    {e.steps ||
                    e.detail ||
                    extras?.items.get(e.id)?.hold ? null : e.kg === null ? (
                      <span className="text-sm text-secondary">
                        {e.noWeight ?? "Gewicht offen"}
                      </span>
                    ) : (
                      <>
                        {e.estimated && (
                          <span className="text-secondary">≈ </span>
                        )}
                        <span className="font-medium">
                          {String(e.kg).replace(".", ",")}
                        </span>
                        <span className="text-sm text-secondary"> kg</span>
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </AnimateLayout>
        {open && d.routine && (
          <div className="border-t border-subtle px-4 py-3">
            <RunRoutineFolds routine={d.routine} />
          </div>
        )}
        {open && dayPicker?.(d)}
        {finisher && d.kind === "strength" && (
          <div className="px-4 pb-3">
            <Checkbox
              checked={finisher.checked}
              disabled={finisher.disabled}
              onCheckedChange={(on) => finisher.onChange(on === true)}
              label="Optional: 10 bis 15 Min. lockeres Cardio danach"
            />
          </div>
        )}
        {morning && (
          <p className="m-0 px-4 pb-3 text-sm text-secondary">{morning}</p>
        )}
      </div>
    );
  };
  const timeline = weekTimelineOf(plan);
  // Head tiles: goal, days of strength and runs, minutes of one session.
  // Mobility and morning routine never count.
  const sum = plan.summary;
  const goalText =
    [
      ...(profile?.race ? [profile.race] : []),
      ...(profile?.goals ?? []).map((g) => GOAL_LABEL[g]),
    ].join(", ") || null;
  // Units, so two sessions on one day stay two.
  const counts = headCountsOf(plan);
  const both = !!counts && counts.runs > 0 && counts.strength > 0;
  const minutes = sessionMinutesOf(plan);
  const tiles = [
    goalText && { label: "Dein Ziel", value: goalText, wide: true },
    counts && {
      label: both
        ? "Kraft + Läufe"
        : counts.unitsDiffer
          ? "Einheiten"
          : "Trainingstage",
      value: both
        ? `${counts.strength} + ${counts.runs} pro Woche`
        : `${counts.strength + counts.runs} pro Woche`,
    },
    minutes && {
      label: "Im Schnitt pro Einheit",
      value: minutes.value,
      wide: minutes.value.includes("·"),
    },
  ].filter(Boolean) as { label: string; value: string; wide?: boolean }[];

  // What happens next: first unit, rest days, estimated start weights.
  const facts: [string, string][] = [];
  if (sum?.firstWeekday && sum.firstKind) {
    facts.push([
      "Erste Einheit",
      [
        WEEKDAY_NAMES[sum.firstWeekday - 1],
        firstUnitNameOf(plan),
        sum.firstMinutes ? `ca. ${sum.firstMinutes} Min.` : null,
      ]
        .filter(Boolean)
        .join(" · "),
    ]);
  }
  if (sum && sum.restWeekdays.length > 0 && sum.restWeekdays.length < 7)
    facts.push([
      "Ruhetage",
      sum.restWeekdays
        .map(
          (d) =>
            WEEKDAY_NAMES[d - 1] +
            // Mobility never counts as a training day; said where it lies.
            (plan.days.some(
              (x) =>
                x.kind === "mobility" &&
                (x.weekdays?.includes(d) || x.weekday === d),
            )
              ? " (nur Mobility)"
              : ""),
        )
        .join(", "),
    ]);
  if (
    plan.days.some(
      (d) => d.kind === "strength" && d.exercises.some((e) => e.estimated),
    )
  )
    facts.push(["Startgewichte", "geschätzt, du passt sie an"]);

  return (
    <div className="flex flex-col gap-5">
      {tiles.length > 0 && (
        <div className="flex flex-col gap-2">
          <div
            className="grid gap-2"
            style={{
              gridTemplateColumns: tiles
                .map((t) => (t.wide ? "minmax(0,1.5fr)" : "minmax(0,1fr)"))
                .join(" "),
            }}
          >
            {tiles.map((t) => (
              <Tile key={t.label} label={t.label} value={t.value} />
            ))}
          </div>
          {minutes?.note && (
            <p className="m-0 text-sm text-secondary">{minutes.note}</p>
          )}
          {facts.length > 0 && (
            <dl className="m-0 flex flex-col text-sm">
              {facts.map(([k, v]) => (
                <div
                  key={k}
                  className="flex justify-between gap-3 border-t border-subtle py-2"
                >
                  <dt className="text-secondary">{k}</dt>
                  <dd className="m-0 text-right font-medium">{v}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}

      <VolumeChart plan={plan} />
      {week ??
        (extras?.days ? (
          <PlanV2Week plan={plan} extras={extras} />
        ) : (
          <SampleWeek plan={plan} />
        ))}
      {extras && <PlanV2Details extras={extras} editor={editing?.editor} />}

      {!explanationAbove && (
        <PlanExplanationRow
          plan={plan}
          profile={profile}
          onAsk={onAsk}
          findings={extras?.findings}
        />
      )}

      {editing && (
        <>
          <EditError editor={editing.editor} />
          <MissingLoads
            count={missing}
            estimable={estimableLoadsOf(editing.sessions)}
            editor={editing.editor}
          />
        </>
      )}

      {doubleStrengthDaysOf(plan).map((day) => (
        <Alert
          key={day}
          color="warning"
          variant="soft"
          title={`${WEEKDAY_NAMES[day - 1]}: zwei Krafteinheiten`}
          description="Beide liegen am selben Tag. Besser bekommt jede ihren eigenen Tag."
        />
      ))}
      {doubleRunDaysOf(plan).map((day) => (
        <Alert
          key={`run-${day}`}
          color="warning"
          variant="soft"
          title={`${WEEKDAY_NAMES[day - 1]}: zwei Läufe`}
          description="Beide liegen am selben Tag. Wenn das nicht gewollt ist, verschiebe einen davon."
        />
      ))}

      {timeline ? (
        <WeekTimeline
          rows={timeline}
          cardio={extras?.cardio}
          routines={plan.days
            .filter((d) => d.kind === "morning")
            .map((d) => ({
              label:
                !plan.morningDays || plan.morningDays.length === 7
                  ? "Täglich"
                  : plan.morningDays.map((n) => WEEKDAY_SHORT[n - 1]).join(" "),
              day: d,
            }))}
          openId={openId}
          card={(d, when) => dayCard(d, null, null, when)}
        />
      ) : (
        <div className="flex flex-col gap-2.5">
          {plan.days.map((d, i) => {
            const first = i === 0 || plan.days[i - 1].kind !== d.kind;
            const n =
              plan.days.slice(0, i).filter((x) => x.kind === d.kind).length + 1;
            return (
              <Fragment key={d.id}>
                {first && (
                  <h3 className="heading-xs m-0 mt-3 first:mt-0">
                    {KIND_LABEL[d.kind]}
                  </h3>
                )}
                {dayCard(d, n, null)}
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The draft was built from other answers: said above and beside the button. */
function OutdatedNotice() {
  return (
    <Alert
      color="warning"
      variant="soft"
      title="Deine Angaben haben sich geändert"
      description="Dieser Vorschlag passt nicht mehr dazu. Erstelle den Plan neu, dann kannst du ihn ändern und bestätigen."
    />
  );
}

export function PlanStep({
  view,
  state,
  reload,
  busy,
  error = null,
  update,
  onConfirm,
  onRebuild,
  onBack,
  onAsk,
}: {
  view: OnboardingView;
  /** The stored setup state: the proposal the rows edit (OBP-006). */
  state: OnboardingState;
  /** Reads the stored state again after an edit. */
  reload: () => Promise<void>;
  busy: string | null;
  /** Why the last confirmation or rebuild was refused, said at the button. */
  error?: string | null;
  /** Stores a goal (de)selection with the other answers. */
  update: (p: Partial<Profile>) => void;
  onConfirm: () => void;
  onRebuild: () => void;
  onBack: () => void;
  onAsk?: (sentence: string) => void;
}) {
  const plan = view.plan!;
  const editor = usePlanEdit({ state, reload });
  // Built from other answers than the current ones: only a rebuild counts.
  const outdated = state.plan_outdated === true;
  // Changes since the proposal (own edits, chat) are lost by a rebuild.
  const edited = editedSinceProposal(state);
  const [askRebuild, setAskRebuild] = useState(false);
  const rebuild = () => {
    if (edited && !askRebuild) setAskRebuild(true);
    else onRebuild();
  };
  // An outdated draft is only read: edits to it would be thrown away.
  const finisher = useCardioFinisher(state, editor);
  const sessions = useMemo(() => proposalSessionsOf(state), [state]);
  const exercises = useMemo(() => goalExercises(sessions.values()), [sessions]);
  // Arnold's own proposal as built: only hints that follow from the answers.
  const untouched =
    view.profile.path === "arnold_plan" && !editedSinceProposal(state);
  // What the proposal already had stays out after an edit as well: the
  // card then shows only what the change brought.
  const builtIn = useMemo(
    () => new Set(state.session.plan_draft_reference?.built_in_hints ?? []),
    [state.session.plan_draft_reference],
  );
  const planExtras = planExtrasOf(
    state.plan,
    state.plan_insights,
    state.plan_validation,
    { ownChoicesOnly: untouched, hidden: builtIn },
  );
  const strength = view.profile.strength;
  const blockers = confirmBlockersOf(state.plan_validation);
  const optOut = view.profile.goalOptOut ?? [];
  const chosen = (key: string) => !optOut.includes(key);
  const added = view.profile.addedGoals ?? [];
  // The user's own figure stands for the suggested one, as at the finish.
  const named = new Set(added.map(addedGoalKey));
  const suggested = view.goals.filter((g) => !named.has(g.key));
  const goalLines = new Map([
    ...suggested
      .filter((g) => g.exerciseId && chosen(g.key))
      .map((g) => [g.exerciseId!, `Ziel ${g.to}`] as const),
    ...added.flatMap((g) =>
      g.exercise_id ? [[g.exercise_id, addedGoalLine(g)] as const] : [],
    ),
  ]);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 rounded-2xl border border-subtle bg-surface p-4">
        <div className="flex flex-col gap-1">
          <h2 className="heading-lg m-0">Dein Planvorschlag</h2>
          <p className="m-0 text-sm text-secondary">
            Passe ihn an oder bestätige ihn. Gespeichert wird erst dann.
          </p>
        </div>
        <div className="border-t border-subtle pt-3 empty:hidden">
          <PlanExplanationRow
            plan={plan}
            profile={view.profile}
            onAsk={onAsk}
            findings={planExtras?.findings}
            inCard
          />
        </div>
      </div>

      {outdated && <OutdatedNotice />}

      {plan.limits && (
        <Alert
          color="info"
          variant="soft"
          title="Gut zu wissen"
          description={
            <ul
              className="m-0 flex list-disc flex-col gap-1 pl-4"
              data-testid="plan-limits"
            >
              {plan.limits.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          }
        />
      )}

      {plan.days.length ? (
        <PlanOverview
          plan={plan}
          profile={view.profile}
          onAsk={onAsk}
          goals={goalLines}
          editing={outdated ? undefined : { sessions, editor }}
          extras={planExtras}
          week={
            state.plan && weekUnitsOf(state.plan).length ? (
              <ProposalWeek state={state} plan={plan} editor={editor} />
            ) : undefined
          }
          explanationAbove
          finisher={
            finisher && { ...finisher, disabled: outdated || finisher.disabled }
          }
          dayPicker={
            outdated
              ? undefined
              : (d) => (
                  <DayPicker state={state} sessionId={d.id} editor={editor} />
                )
          }
        />
      ) : (
        <Alert
          color="info"
          variant="soft"
          title="Dein Plan wird noch ergänzt"
          description="Die Einheiten erscheinen hier, sobald dein Plan fertig ist."
        />
      )}

      {/* Without strength the proposal starts empty; ChatGPT fills it. */}
      <GoalsProposal
        exercises={exercises}
        added={added}
        onAdd={(goal) => update({ addedGoals: withAddedGoal(added, goal) })}
        onRemove={(goal) =>
          update({ addedGoals: added.filter((g) => g !== goal) })
        }
        goals={suggested}
        missing={goalsWithoutExerciseOf(state, plan, localToday())}
        noneReason={noGoalsReasonOf(state, plan, localToday())}
        chosen={chosen}
        onToggle={(key) =>
          update({
            goalOptOut: chosen(key)
              ? [...optOut, key]
              : optOut.filter((k) => k !== key),
          })
        }
      />

      <div className="flex flex-col gap-2">
        <ConfirmBlockers lines={outdated ? [] : blockers} />
        {outdated && <OutdatedNotice />}
        {askRebuild && <EditsLostWarning />}
        {error && (
          <div role="alert">
            <Alert color="danger" variant="soft" title={error} />
          </div>
        )}
        {outdated ? (
          <Button
            color="primary"
            size="lg"
            block
            loading={busy === "plan"}
            onClick={rebuild}
          >
            <ArrowRotateCcw className="size-4" />{" "}
            {askRebuild ? "Trotzdem neu erstellen" : "Plan neu erstellen"}
          </Button>
        ) : (
          <Button
            color="primary"
            size="lg"
            block
            // An edit in flight changes the revision the confirmation needs.
            disabled={
              !plan.days.length || editor.pending || blockers.length > 0
            }
            loading={busy === "confirm"}
            onClick={onConfirm}
          >
            Plan bestätigen
          </Button>
        )}
        <div
          className={
            outdated && !askRebuild ? "flex flex-col" : "grid grid-cols-2 gap-2"
          }
        >
          {!outdated && (
            <Button
              color="secondary"
              variant="soft"
              block
              loading={busy === "plan"}
              onClick={rebuild}
            >
              <ArrowRotateCcw className="size-4" />{" "}
              {askRebuild ? "Trotzdem neu" : "Neu erstellen"}
            </Button>
          )}
          {askRebuild ? (
            <Button
              color="secondary"
              variant="outline"
              block
              onClick={() => setAskRebuild(false)}
            >
              Abbrechen
            </Button>
          ) : (
            <Button color="secondary" variant="outline" block onClick={onBack}>
              Angaben ändern
            </Button>
          )}
        </div>
        {/* With editable rows the legend above says it. */}
        {strength && sessions.size === 0 && (
          <p className="m-0 text-center text-sm text-secondary">
            Gewichte mit ≈ sind vorsichtige Schätzungen. Nach dem ersten
            Training zählen deine echten Werte.
          </p>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------- Uhr */

/**
 * Where users get the Arnold watch app: null while it is not published, then
 * the card says so instead of linking into the void. After publishing, set the
 * app's own page `https://apps.garmin.com/apps/<app-id>`: on a phone it opens
 * straight in the Connect IQ Store app when that is installed.
 */
export const GARMIN_STORE_URL: string | null = null;

/** The one sentence while the watch app cannot be installed from the store. */
export const WATCH_APP_UNAVAILABLE =
  "Die Arnold-App für die Uhr ist noch nicht im Connect IQ Store verfügbar.";

const WATCH_STEPS: { title: string; text: string }[] = [
  {
    title: "Connect IQ Store installieren",
    text: "Die kostenlose Garmin-App für dein Handy. Deine Uhr muss dort bereits mit dem Handy gekoppelt sein.",
  },
  {
    title: "Arnold auf die Uhr laden",
    text: "Suche im Store nach „Arnold“ und tippe auf Installieren. Die Uhr lädt die App beim nächsten Abgleich.",
  },
  {
    title: "Arnold auf der Uhr öffnen",
    text: "Die Uhr zeigt einen Kopplungscode mit acht Zeichen, z. B. ABCD-2345.",
  },
  {
    title: "Code hier bestätigen",
    text: "So verbindest du deine Uhr mit deinem Arnold-Konto.",
  },
];

export function WearableStep({
  view,
  busy,
  onChoose,
  onFinish,
  onOpenStore,
  pairing,
  storeUrl = GARMIN_STORE_URL,
}: {
  view: OnboardingView;
  busy: string | null;
  onChoose: (c: "connect" | "later") => void;
  onFinish: () => void;
  onOpenStore: () => void;
  /** The pairing (code from the watch, then confirm). */
  pairing: React.ReactNode;
  /** The store page of the watch app; null while it is not published. */
  storeUrl?: string | null;
}) {
  const connecting = view.wearable === "connect";
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h2 className="heading-lg m-0">Mit der Garmin-Uhr trainieren</h2>
        <p className="m-0 text-secondary">
          Arnold läuft als App auf deiner Garmin-Uhr. Dein Plan liegt am
          Handgelenk, du trainierst ohne Handy, und Sätze und Puls kommen
          automatisch zurück.
        </p>
        <p className="m-0 text-xs text-secondary">
          Für Forerunner 255, 265, 955, 965 und Fenix 7.
        </p>
      </div>
      <Animate
        initial={{ opacity: 0, y: 8 }}
        enter={{ opacity: 1, y: 0, duration: 250 }}
        exit={{ opacity: 0, duration: 100 }}
      >
        {connecting ? (
          <div key="code" className="flex flex-col gap-3">
            {pairing}
            <Button
              color="primary"
              size="lg"
              block
              loading={busy === "finish"}
              onClick={onFinish}
            >
              Fertig
            </Button>
          </div>
        ) : storeUrl === null ? (
          <div key="unavailable" className="flex flex-col gap-3">
            <Alert
              color="info"
              variant="soft"
              title={WATCH_APP_UNAVAILABLE}
              description="Du kannst ohne Uhr trainieren und sie später in den Einstellungen verbinden."
            />
            <Button
              color="primary"
              size="lg"
              block
              loading={busy === "finish"}
              onClick={() => onChoose("later")}
            >
              Ohne Uhr weiter
            </Button>
            <Button
              color="secondary"
              variant="ghost"
              block
              onClick={() => onChoose("connect")}
            >
              Ich habe die App schon, Uhr koppeln
            </Button>
          </div>
        ) : (
          <div key="choice" className="flex flex-col gap-5">
            <div className="flex flex-col gap-3">
              <h3 className="heading-xs m-0">So richtest du es ein</h3>
              <ol className="m-0 flex list-none flex-col p-0">
                {WATCH_STEPS.map((st, i) => {
                  const last = i === WATCH_STEPS.length - 1;
                  return (
                    <li key={st.title} className="flex gap-3">
                      <span className="flex flex-col items-center">
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-strong text-xs text-secondary">
                          {i + 1}
                        </span>
                        {!last && (
                          <span className="my-1 w-px flex-1 bg-secondary-soft" />
                        )}
                      </span>
                      <span
                        className={`flex min-w-0 flex-1 flex-col gap-1 ${last ? "" : "pb-4"}`}
                      >
                        <span className="font-medium">{st.title}</span>
                        <span className="text-sm text-secondary">
                          {st.text}
                        </span>
                        {i === 1 && (
                          <Button
                            color="secondary"
                            variant="outline"
                            size="sm"
                            pill
                            className="mt-1 self-start"
                            onClick={onOpenStore}
                          >
                            Connect IQ Store öffnen
                          </Button>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </div>
            <div className="flex flex-col gap-2">
              <Button
                color="primary"
                size="lg"
                block
                loading={busy === "finish"}
                onClick={() => onChoose("connect")}
              >
                Arnold ist installiert, Uhr koppeln
              </Button>
              <Button
                color="secondary"
                variant="soft"
                size="lg"
                block
                onClick={() => onChoose("later")}
              >
                Später einrichten
              </Button>
            </div>
          </div>
        )}
      </Animate>
    </div>
  );
}

/* --------------------------------------------------------------- Fertig */

export function Done({
  view,
  onNext,
  onDashboard,
  onSettings,
}: {
  view: OnboardingView;
  onNext: () => void;
  onDashboard: () => void;
  onSettings: () => void;
}) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h2 className="heading-xl m-0">Du bist startklar</h2>
        <p className="m-0 text-secondary">
          Dein Plan ist aktiv
          {view.wearable === "paired" ? " und deine Uhr ist verbunden." : "."}
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <Button color="primary" size="lg" block onClick={onNext}>
          Nächstes Training ansehen
        </Button>
        <Button
          color="secondary"
          variant="soft"
          size="lg"
          block
          onClick={onDashboard}
        >
          Dashboard
        </Button>
        <Button
          color="secondary"
          variant="soft"
          size="lg"
          block
          onClick={onSettings}
        >
          Einstellungen
        </Button>
      </div>
    </div>
  );
}
