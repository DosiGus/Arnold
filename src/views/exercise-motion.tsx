import { Dumbbell, Pause, Play } from "@openai/apps-sdk-ui/components/Icon";
import { useRef, useState } from "react";
import { EXERCISE_CUES } from "../shared/exercise-cues.js";
import { EXERCISE_MEDIA } from "../shared/exercise-media.js";
import {
  MUSCLE_LABEL,
  starterExercise,
} from "../shared/exercise-starter-catalog.js";

/**
 * Arnold's address, written into the card by the server (`ui-resource.ts`).
 * Without it (the local test host, a test without a page) the address is
 * relative to the page.
 */
export const arnoldOrigin =
  globalThis.document?.querySelector<HTMLMetaElement>(
    'meta[name="arnold-media"]',
  )?.content ?? "";

/** The still picture and the loop of an exercise; null when it has none. */
export function motionOf(exerciseId: string | null | undefined) {
  if (!exerciseId || !Object.hasOwn(EXERCISE_MEDIA, exerciseId)) return null;
  const at = (kind: string) =>
    `${arnoldOrigin}/exercises/${exerciseId}.${kind}?v=${EXERCISE_MEDIA[exerciseId]}`;
  return { still: at("webp"), video: at("mp4") };
}

/**
 * The small still picture of an exercise, or a neutral sign in its place so
 * that the names stay in line. Decorative: the name stands beside it.
 */
export function MotionStill({
  exerciseId,
}: {
  exerciseId: string | null | undefined;
}) {
  const [gone, setGone] = useState(false);
  const motion = motionOf(exerciseId);
  return (
    <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-secondary-soft text-tertiary">
      {motion && !gone ? (
        <img
          src={motion.still}
          alt=""
          width={48}
          height={48}
          loading="lazy"
          decoding="async"
          onError={() => setGone(true)}
          className="size-full object-cover"
        />
      ) : (
        <Dumbbell aria-hidden="true" className="size-5" />
      )}
    </span>
  );
}

/**
 * The still picture at the start of a row: a button that opens the exercise's
 * animation below, or only the neutral sign when there is none.
 */
export function MotionButton({
  exerciseId,
  name,
  open,
  onToggle,
}: {
  exerciseId: string | null | undefined;
  name: string;
  open: boolean;
  onToggle: () => void;
}) {
  if (!motionOf(exerciseId))
    return (
      <span className="shrink-0">
        <MotionStill exerciseId={exerciseId} />
      </span>
    );
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={`So geht ${name}`}
      onClick={onToggle}
      className="shrink-0 cursor-pointer rounded-xl focus-visible:outline-2"
    >
      <MotionStill exerciseId={exerciseId} />
    </button>
  );
}

/** "Brust, dazu Schultern und Trizeps" */
function Muscles({ exerciseId }: { exerciseId: string }) {
  const exercise = starterExercise(exerciseId);
  if (!exercise) return null;
  const names = (list: readonly (keyof typeof MUSCLE_LABEL)[]) =>
    list
      .map((m) => MUSCLE_LABEL[m])
      .join(", ")
      .replace(/, ([^,]*)$/, " und $1");
  return (
    <p className="m-0 text-sm">
      <span className="font-medium">{names(exercise.primary_muscles)}</span>
      {exercise.secondary_muscles.length > 0 && (
        <span className="text-secondary">
          , dazu {names(exercise.secondary_muscles)}
        </span>
      )}
    </p>
  );
}

const calm = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * How the exercise goes: the loop, the muscles it trains and the short cues.
 * The file loads only now. A tap stops and starts it; who asked their device
 * for less motion starts it themselves.
 */
export function ExerciseMotion({
  exerciseId,
  name,
}: {
  exerciseId: string;
  name: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [still] = useState(calm);
  const [playing, setPlaying] = useState(!still);
  const [failed, setFailed] = useState(false);
  const motion = motionOf(exerciseId);
  const cues = EXERCISE_CUES[exerciseId];
  if (!motion) return null;
  return (
    <div className="flex flex-col gap-2">
      {failed ? (
        <p className="m-0 rounded-xl bg-secondary-soft p-3 text-sm text-secondary">
          Die Animation lässt sich gerade nicht laden.
        </p>
      ) : (
        <button
          type="button"
          aria-label={`Animation ${playing ? "anhalten" : "abspielen"}: ${name}`}
          onClick={() => {
            const v = video.current!;
            if (v.paused) void v.play().catch(() => setPlaying(false));
            else v.pause();
          }}
          className="relative mx-auto block aspect-square w-full max-w-80 cursor-pointer overflow-hidden rounded-xl bg-secondary-soft focus-visible:outline-2"
        >
          <video
            ref={video}
            src={motion.video}
            poster={motion.still}
            autoPlay={!still}
            loop
            muted
            playsInline
            disablePictureInPicture
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onError={() => setFailed(true)}
            className="size-full object-cover"
          />
          <span
            aria-hidden="true"
            className="absolute right-2 bottom-2 flex size-8 items-center justify-center rounded-full bg-surface text-default"
          >
            {playing ? (
              <Pause className="size-4" />
            ) : (
              <Play className="size-4" />
            )}
          </span>
        </button>
      )}
      <Muscles exerciseId={exerciseId} />
      {cues && (
        <ol className="m-0 flex list-decimal flex-col gap-0.5 pl-5 text-sm">
          {cues.map((cue) => (
            <li key={cue}>{cue}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
