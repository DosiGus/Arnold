/**
 * Watch offers on the server (ARN-WP, W6-04b; Handbuch 4.5, 4.10 Nr. 7 and 8,
 * 4.14, OR-68, OR-83). Only gathers and maps: the decision is
 * `readinessOffers` (src/analytics/planner), no figure is computed here.
 *
 * Nothing is stored for an offer (Nr. 8). Every read recomputes it from the
 * stored daily values, today's unit of the week and the receipts of "no":
 * - `offers_this_week` is recomputed from the earlier days of the calendar
 *   week with the same data (what was offered counts, also when it was
 *   declined; the self report of a past day is unknown, so `null`);
 * - `declined_offer_ids` come from the receipts `offer-declined:<offer_id>`
 *   that `decline_training_offer` writes (also for "plan-rules-offer").
 *
 * Read paths never write and fail quiet: a source that cannot answer, a
 * receipt query that throws (OR-68), a plan without a stored scaffold or a
 * week that cannot be computed give no offer, never a guessed one. The route
 * v1 never gets here (the callers check the route).
 */
import { addDays } from "../../analytics/period.js";
import {
  BACKFILL_DAYS,
  READINESS_OFFERS_PER_WEEK_MAX,
} from "../../analytics/planner/constants.js";
import { readinessOffers } from "../../analytics/planner/readiness.js";
import { planWeek } from "../../analytics/planner/week.js";
import type {
  DayPlan,
  ReadinessDay,
  ReadinessInput,
  StoredScaffold,
} from "../../analytics/planner/types.js";
import type { ArnoldDataset } from "../../shared/arnold-schema-v1.js";
import {
  DeclineTrainingOfferInputSchema,
  WriteResultSchema,
  type WriteResult,
} from "../../shared/workout-contract.js";
import { HEALTH_CONSENT_TEXT_VERSION } from "../../shared/health-consent.js";
import type { ReadinessOfferView } from "../../shared/recap-contract.js";
import type { ArnoldDataSource } from "../arnold-source.js";
import type { Database } from "../db/database.js";
import { runningAdjustment } from "../plan/adjustment-rules.js";
import { commitWrite } from "../plan/commit.js";
import { asStored, checkTimezone } from "../plan/plan-under-check.js";
import { plannerStateFor } from "../plan/planner-profile.js";
import { localDayOf } from "../reference-day.js";
import { selectDailyHealth } from "../health/sync.js";
import { z } from "zod";
import { WriteError, fingerprint, type ArnoldStore } from "./infrastructure.js";
import type { WorkoutLoggingService } from "./service.js";

/** The one-time offer to rebuild an old plan (W3-08); declined the same way. */
export const PLAN_RULES_OFFER_ID = "plan-rules-offer";

/** Receipt key of a "no" (Handbuch 4.14): one per offer, the same on every device. */
export const offerDeclinedRequestId = (offerId: string) =>
  `offer-declined:${offerId}`;

/** An offer id of the watch offers: `${date}:${session key}:${kind}`. */
const READINESS_OFFER_ID = /^\d{4}-\d{2}-\d{2}:.+:(swap|lighter|move)$/;

/* ----------------------------------------------------------------- data */

/**
 * The daily values the offers may read. `enabled` is true only with an
 * active consent to the current text version AND `readiness_hints` on
 * (R-F66-04); the source decides, the offers never see anything else.
 */
export interface ReadinessData {
  enabled: boolean;
  days: readonly ReadinessDay[];
}

/** A source that knows the watch values and receipts (a database source). */
export type OfferSource = ArnoldDataSource & {
  offerDeclined?(offerId: string): Promise<boolean>;
  readinessData?(from: string, to: string): Promise<ReadinessData>;
};

/**
 * Consent and daily values in one transaction, so a revocation in between
 * cannot leak values. Only tier A columns reach the offers.
 */
export async function readReadinessData(
  db: Database,
  userId: string,
  from: string,
  to: string,
): Promise<ReadinessData> {
  return db.asUser(userId, async (c) => {
    const consent = await c.query<{
      text_version: string;
      readiness_hints: boolean | null;
    }>(
      `select text_version, readiness_hints from arnold.health_consents
        where user_id = $1 and scope = 'garmin_health' and revoked_at is null`,
      [userId],
    );
    const row = consent.rows[0];
    if (
      !row ||
      row.text_version !== HEALTH_CONSENT_TEXT_VERSION ||
      row.readiness_hints !== true
    )
      return { enabled: false, days: [] };
    const days = await selectDailyHealth(c, userId, from, to);
    return {
      enabled: true,
      days: days.map((d) => ({
        local_date: d.local_date,
        hrv_status:
          (["balanced", "unbalanced", "low", "poor"] as const).find(
            (s) => s === d.hrv_status,
          ) ?? null,
        hrv_last_night_ms: d.hrv_last_night_ms ?? null,
        resting_hr_bpm: d.resting_hr_bpm ?? null,
        sleep_seconds: d.sleep_seconds ?? null,
      })),
    };
  });
}

/* -------------------------------------------------------------- receipts */

/**
 * The store behind the logging service, for receipts only. The service keeps
 * it private and offers no accessor for receipts (service.ts is not part of
 * this package), so it is read here, in one place.
 */
function storeOf(logging: WorkoutLoggingService | undefined) {
  const options = (
    logging as unknown as {
      options?: {
        store?: ArnoldStore;
        trackerId?: string;
        clock?: () => Date;
      };
    }
  )?.options;
  return options?.store && options.trackerId
    ? {
        store: options.store,
        trackerId: options.trackerId,
        clock: options.clock ?? (() => new Date()),
      }
    : null;
}

/**
 * Has the user said no to this offer? Null when nothing can answer (a source
 * without receipts has no "no"); a failing answer throws, and the caller
 * makes no offer then (OR-68).
 */
export function declinedChecker(
  source: ArnoldDataSource,
  logging: WorkoutLoggingService | undefined,
): ((offerId: string) => Promise<boolean>) | null {
  const own = (source as OfferSource).offerDeclined;
  if (own) return (id) => own.call(source, id);
  const held = storeOf(logging);
  return held
    ? (id) => held.store.hasOperation(offerDeclinedRequestId(id))
    : null;
}

export const DeclineTrainingOfferOutputSchema = z.strictObject({
  ok: z.boolean(),
  offer_id: z.string(),
  /** True when the "no" was stored before; nothing was written again. */
  replayed: z.boolean(),
  error: z
    .strictObject({
      code: z.string(),
      message: z.string(),
      retryable: z.boolean(),
    })
    .nullable(),
});
export type DeclineTrainingOfferOutput = z.infer<
  typeof DeclineTrainingOfferOutputSchema
>;

/**
 * `decline_training_offer`: stores the "no" as the receipt
 * `offer-declined:<offer_id>` with the audit `TRAINING_OFFER_DECLINED`, in
 * one transaction (`commitWrite`), no training data changes. The key follows
 * the offer, not the `request_id`, so a repeat on any device changes nothing.
 */
export async function declineTrainingOffer(
  logging: WorkoutLoggingService,
  raw: unknown,
  context?: unknown,
): Promise<DeclineTrainingOfferOutput> {
  const offerId =
    raw &&
    typeof raw === "object" &&
    "offer_id" in raw &&
    typeof raw.offer_id === "string"
      ? raw.offer_id
      : "";
  try {
    const actor = await logging.actor(context);
    const parsed = DeclineTrainingOfferInputSchema.safeParse(raw);
    if (
      !parsed.success ||
      (parsed.data.offer_id !== PLAN_RULES_OFFER_ID &&
        !READINESS_OFFER_ID.test(parsed.data.offer_id))
    )
      throw new WriteError(
        "VALIDATION_ERROR",
        "Eingaben sind nicht eindeutig oder ungültig.",
      );
    const input = parsed.data;
    const held = storeOf(logging);
    if (!held)
      throw new WriteError("PERMISSION_DENIED", "Kein Speicher für Angebote.");
    const requestId = offerDeclinedRequestId(input.offer_id);
    const outcome = await commitWrite<WriteResult>({
      trackerId: held.trackerId,
      store: held.store,
      requestId,
      fingerprint: fingerprint({
        operation: "decline_training_offer",
        offer_id: input.offer_id,
      }),
      actorSubject: actor.subject,
      clock: held.clock,
      build: (_dataset, now) => ({
        changes: [],
        result: WriteResultSchema.parse({
          workout: null,
          sets: [],
          exercise: null,
          warnings: [],
        }),
        audit: [
          {
            operation_id: requestId,
            event_type: "TRAINING_OFFER_DECLINED",
            entity_id: input.offer_id,
            at: now,
            actor: actor.subject,
            previous_revision: null,
            new_revision: 0,
            result: "verified",
            changed_fields: [],
            correction_reason: null,
            changes: {},
          },
        ],
      }),
    });
    return {
      ok: true,
      offer_id: input.offer_id,
      replayed: outcome.replayed,
      error: null,
    };
  } catch (error) {
    const failure =
      error instanceof WriteError
        ? error
        : new WriteError(
            "STORAGE_UNAVAILABLE",
            "Die Ablehnung konnte gerade nicht gespeichert werden. Bitte gleich noch einmal versuchen.",
            true,
          );
    return {
      ok: false,
      offer_id: offerId,
      replayed: false,
      error: {
        code: failure.code,
        message: failure.message,
        retryable: failure.retryable,
      },
    };
  }
}

/* ---------------------------------------------------------------- offers */

type Planned = Extract<StoredScaffold, { kind: "planned" }>;
type Unit = NonNullable<ReadinessInput["today_unit"]>;

/**
 * The hard unit of a day, with its key in the key space of the bindings
 * (`s:`, `r:`, `c:`): heavy strength, a hard, long or race run, hard cardio.
 */
function hardUnitOf(day: DayPlan): Unit | null {
  if (day.skipped) return null;
  if (day.strength && day.leg_load === "heavy")
    return {
      kind: "strength",
      session_id: `s:${day.strength.session_key}`,
      hard: true,
      long: false,
    };
  const run = day.runs.find((r) => r.counts_as_hard || r.long || r.is_race);
  if (run)
    return {
      kind: "run",
      session_id: `r:${run.run_slot_id}`,
      hard: run.counts_as_hard || run.is_race,
      long: run.long,
    };
  const cardio = day.cardio.find((c) => c.intensity === "hard");
  if (cardio)
    return {
      kind: "cardio",
      session_id: `c:${cardio.cardio_slot_id}`,
      hard: true,
      long: false,
    };
  return null;
}

/** The unit of a day that offers look at: a hard one, else any unit (for the swap/lighter checks). */
const unitOf = (day: DayPlan | undefined): Unit | null =>
  day ? hardUnitOf(day) : null;

/** Maps the offer to its view; `apply.input.session_id` leaves the key space of the bindings. */
function viewOf(
  offer: ReturnType<typeof readinessOffers>["offers"][number],
  bindings: Record<string, string>,
): ReadinessOfferView | null {
  let apply: ReadinessOfferView["apply"] = null;
  if (offer.apply) {
    const key = offer.apply.input.session_id;
    const real = key === undefined ? undefined : bindings[key];
    if (key !== undefined && !real) return null;
    apply = {
      tool: offer.apply.tool,
      input: {
        kind: "today",
        ...(offer.apply.input.lighter ? { lighter: true as const } : {}),
        ...(real !== undefined ? { session_id: real } : {}),
      },
    };
  }
  return {
    offer_id: offer.offer_id,
    kind: offer.kind,
    groups: [...offer.groups],
    message_de: offer.message_de,
    apply,
  };
}

export interface ReadinessOfferParts {
  dataset: ArnoldDataset;
  source: ArnoldDataSource;
  logging?: WorkoutLoggingService;
  now: Date;
}

/**
 * Today's watch offer for the overview and `get_workout`, or undefined (route
 * v2 only; the caller checks the route). Reads, never writes.
 */
export async function readinessOfferFor(
  parts: ReadinessOfferParts,
): Promise<ReadinessOfferView | undefined> {
  try {
    const { dataset, source, logging, now } = parts;
    const data = (source as OfferSource).readinessData;
    if (!data || runningAdjustment(dataset, now)) return undefined;
    const plan = dataset.plans.find((p) => p.status === "active");
    const scaffold = asStored(plan?.week_scaffold ?? null);
    if (!plan || scaffold?.kind !== "planned") return undefined;
    const planned: Planned = scaffold;

    const zone = checkTimezone(dataset);
    const today = localDayOf(now, zone);
    const state = plannerStateFor({
      template: planned.template,
      profile: planned.profile,
      dataset: { workouts: dataset.workouts, runs: dataset.runs ?? [] },
      timezone: zone,
      now,
      plan_start_local: localDayOf(
        new Date(plan.activated_at_utc ?? now.toISOString()),
        zone,
      ),
    });
    const weekOn = (day: string) =>
      planWeek(
        planned.template,
        { ...state, today_local: day },
        planned.profile,
      );
    const week = weekOn(today);
    const unit = unitOf(week.days.find((d) => d.date_local === today));
    if (!unit) return undefined;

    const read = await data.call(
      source,
      addDays(today, -(BACKFILL_DAYS + 6)),
      today,
    );
    if (!read.enabled) return undefined;
    const base = {
      days: [...read.days],
      self_report: null,
      enabled: true,
      declined_offer_ids: [] as string[],
    };

    // Earlier days of this calendar week: what was offered counts (also when
    // it was declined), so they are recomputed without the receipts.
    let offered = 0;
    for (const day of week.days) {
      if (day.date_local >= today) break;
      if (offered >= READINESS_OFFERS_PER_WEEK_MAX) break;
      const past = weekOn(day.date_local);
      const result = readinessOffers({
        ...base,
        today_local: day.date_local,
        today_unit: unitOf(
          past.days.find((d) => d.date_local === day.date_local),
        ),
        week: past,
        offers_this_week: offered,
      });
      if (result.offers.length > 0) offered += 1;
    }

    // A failing receipt query throws: no offer then (OR-68).
    const declined: string[] = [];
    const isDeclined = declinedChecker(source, logging);
    if (isDeclined)
      for (const kind of ["swap", "lighter", "move"] as const) {
        const id = `${today}:${unit.session_id}:${kind}`;
        if (await isDeclined(id)) declined.push(id);
      }

    const result = readinessOffers({
      ...base,
      today_local: today,
      today_unit: unit,
      week,
      offers_this_week: offered,
      declined_offer_ids: declined,
    });
    const offer = result.offers[0];
    return offer ? (viewOf(offer, planned.bindings) ?? undefined) : undefined;
  } catch {
    return undefined;
  }
}
