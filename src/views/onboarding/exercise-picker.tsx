import { Button } from "@openai/apps-sdk-ui/components/Button";
import { CheckMd } from "@openai/apps-sdk-ui/components/Icon";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import { useState } from "react";
import type { MuscleGroup } from "../../shared/exercise-starter-catalog.js";
import {
  EXERCISE_CHOICES_MAX,
  exerciseGroups,
  toggleExercise,
  type CardProfile,
  type ExerciseList,
} from "../model/onboarding.js";

type Props = {
  p: CardProfile;
  update: (change: Partial<CardProfile>) => void;
};

/**
 * The voluntary question about liked and avoided exercises. The list opens in
 * the card on a tap, and right away once something is chosen.
 */
export function ExerciseQuestion({ p, update }: Props) {
  const [open, setOpen] = useState(
    () => !!(p.likedExercises?.length || p.avoidedExercises?.length),
  );
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-sm text-secondary">Arnold plant danach.</p>
      {open ? (
        <ExercisePicker p={p} update={update} />
      ) : (
        <Button
          color="secondary"
          variant="outline"
          block
          onClick={() => setOpen(true)}
        >
          Übungen auswählen
        </Button>
      )}
    </div>
  );
}

/**
 * Strength exercises by muscle group, each with "Mag ich" and "Meide ich".
 * The list grows with the card; it never scrolls on its own.
 */
function ExercisePicker({ p, update }: Props) {
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<MuscleGroup>>(new Set());
  // A row stays where it is when its choice is taken back.
  const [kept, setKept] = useState<ReadonlySet<string>>(
    () => new Set([...(p.likedExercises ?? []), ...(p.avoidedExercises ?? [])]),
  );
  // The row whose list was full at the last tap.
  const [full, setFull] = useState<string | null>(null);
  const groups = exerciseGroups(p, { search, expanded, kept });

  const tap = (id: string, list: ExerciseList) => {
    const change = toggleExercise(p, id, list);
    setFull(change ? null : id);
    if (!change) return;
    setKept((k) => new Set(k).add(id));
    update(change);
  };
  const flip = (group: MuscleGroup) =>
    setExpanded((all) => {
      const next = new Set(all);
      if (!next.delete(group)) next.add(group);
      return next;
    });

  return (
    <div className="flex flex-col gap-3">
      <Input
        type="search"
        aria-label="Übung suchen"
        placeholder="Übung suchen"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {groups.length === 0 && (
        <p role="status" className="m-0 text-sm text-secondary">
          Keine Übung gefunden.
        </p>
      )}
      {groups.map((g) => (
        <section key={g.group} aria-label={g.label} className="flex flex-col">
          <h5 className="m-0 text-xs font-medium text-secondary">{g.label}</h5>
          <ul className="m-0 flex list-none flex-col p-0">
            {g.options.map((o) => (
              <li key={o.id} className="border-b border-subtle py-1">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="m-0 text-sm break-words hyphens-auto">
                      {o.name}
                    </p>
                    <p className="m-0 text-xs text-secondary">{o.equipment}</p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <Toggle
                      label="Mag ich"
                      name={o.name}
                      on={!!p.likedExercises?.includes(o.id)}
                      onClick={() => tap(o.id, "liked")}
                    />
                    <Toggle
                      label="Meide ich"
                      name={o.name}
                      on={!!p.avoidedExercises?.includes(o.id)}
                      onClick={() => tap(o.id, "avoided")}
                    />
                  </div>
                </div>
                {full === o.id && (
                  <p role="status" className="m-0 text-xs text-secondary">
                    Höchstens {EXERCISE_CHOICES_MAX} Übungen je Liste. Nimm erst
                    eine heraus.
                  </p>
                )}
              </li>
            ))}
          </ul>
          {g.expandable && (
            <Button
              color="secondary"
              variant="ghost"
              size="lg"
              block
              aria-expanded={expanded.has(g.group)}
              aria-label={`${expanded.has(g.group) ? "Weniger" : "Mehr"} anzeigen: ${g.label}`}
              onClick={() => flip(g.group)}
            >
              {expanded.has(g.group) ? "Weniger anzeigen" : "Mehr anzeigen"}
            </Button>
          )}
        </section>
      ))}
    </div>
  );
}

/** A small pill with a 44 px tap area. */
function Toggle({
  label,
  name,
  on,
  onClick,
}: {
  label: string;
  name: string;
  on: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`${label}: ${name}`}
      onClick={onClick}
      className="group flex min-h-11 min-w-11 items-center rounded-full focus-visible:outline-2"
    >
      <span
        className={`flex items-center gap-1 rounded-full border px-2 py-1 text-xs font-medium whitespace-nowrap transition-colors motion-reduce:transition-none ${on ? "border-transparent bg-primary-solid text-primary-solid" : "border-default text-secondary group-hover:bg-secondary-soft"}`}
      >
        {on && <CheckMd aria-hidden className="size-3" />}
        {label}
      </span>
    </button>
  );
}
