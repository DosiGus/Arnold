/**
 * UX-007: is the current plan on the user's watch?
 *
 * The answer comes only from evidence: the mark the server computes over what
 * GET /plan delivers (`planMark`) against the marks the watches confirmed
 * (arnold.watch_plan_receipts). Fails closed: without an active plan, with a
 * read error or with a watch app that cannot confirm, the answer is
 * `unknown`, never `delivered`.
 */
import type { BodyArea } from "../../shared/onboarding-contract.js";
import type { ArnoldDataset } from "../../shared/arnold-schema-v1.js";
import {
  WATCH_ACK_MIN_APP_VERSION,
  type WatchDelivery,
} from "../../shared/watch-contract.js";
import type { Database } from "../db/database.js";
import { mobilityDayInputsOf } from "../mobility/day.js";
import { localDayOrNull } from "../reference-day.js";
import {
  activePlanVersionId,
  hasWatchMobility,
  mobilityMark,
} from "./mobility.js";
import { planMark, watchPlanView } from "./plan.js";

/** One active watch: its app version and the mark it confirmed last, if any. */
export interface WatchReceiptState {
  app_version: string;
  plan_mark: string | null;
  /** MOB-006: the mobility mark the watch confirmed with it; null from an older app. */
  mobility_mark?: string | null;
  /** The zone the watch was paired with. */
  timezone?: string | null;
  /**
   * The mark this watch would load on its own day (the next session follows
   * the calendar). Absent: `mark`.
   */
  current_mark?: string | null;
}

/** -1, 0 or 1 for two MAJOR.MINOR.PATCH strings; null when one is not semver. */
export function compareVersions(a: string, b: string): number | null {
  const parse = (v: string) =>
    /^\d+\.\d+\.\d+$/.test(v) ? v.split(".").map(Number) : null;
  const x = parse(a),
    y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
  return 0;
}

/** A watch that can confirm: it already did once, or its app version can. */
const canConfirm = (watch: WatchReceiptState) =>
  watch.plan_mark !== null ||
  (compareVersions(watch.app_version, WATCH_ACK_MIN_APP_VERSION) ?? -1) >= 0;

/**
 * The rule, pure. `mark` is null when there is no plan to deliver.
 * delivered as soon as ONE active watch confirmed the current mark; when the
 * plan has mobility (`mobilityMark` not null) it must have confirmed that mark
 * too, so an older app without `mv` stays pending. A plan without mobility
 * behaves exactly as before.
 */
export function deliveryOf(
  mark: string | null,
  watches: readonly WatchReceiptState[],
  mobilityMark: string | null = null,
): WatchDelivery {
  if (watches.length === 0) return "no_watch";
  if (mark === null) return "unknown";
  if (
    watches.some(
      (w) =>
        w.plan_mark === (w.current_mark ?? mark) &&
        (mobilityMark === null || w.mobility_mark === mobilityMark),
    )
  )
    return "delivered";
  if (watches.some(canConfirm)) return "pending";
  return "unknown";
}

/** The mark of what the watch would load on `today`, or null without a plan. */
export function currentPlanMark(
  dataset: ArnoldDataset,
  today: string | null = null,
  spared: readonly BodyArea[] | null = null,
  zone: string | null = null,
): string | null {
  try {
    // The watch routes never see runs or planned workouts (RUN-003); they do
    // see the plan's own cardio sessions (W5-03), so the mark must too.
    return planMark(watchPlanView(dataset, spared), today, zone);
  } catch {
    return null;
  }
}

/**
 * The mark of the plan's mobility, or null when the plan has none (nothing to
 * confirm). Does not catch: a read error must not look like "no mobility", the
 * caller (`watchDelivery`) turns it into `unknown`.
 */
export function currentMobilityMark(dataset: ArnoldDataset): string | null {
  const inputs = mobilityDayInputsOf(dataset);
  return hasWatchMobility(inputs)
    ? mobilityMark(inputs, activePlanVersionId(dataset) ?? "")
    : null;
}

/** The user's active watches with their last confirmed mark (own rows only). */
export async function readWatchReceipts(
  db: Database,
  userId: string,
): Promise<WatchReceiptState[]> {
  return db.asUser(
    userId,
    async (c) =>
      (
        await c.query<WatchReceiptState>(
          `select d.app_version, d.timezone, r.plan_mark, r.mobility_mark
             from arnold.watch_devices d
             left join arnold.watch_plan_receipts r
               on r.user_id = d.user_id and r.device_id = d.device_id
            where d.user_id = $1 and d.status = 'active'`,
          [userId],
        )
      ).rows,
  );
}

/** For the cards: never throws; any failure is `unknown`. */
export async function watchDelivery(
  db: Database,
  userId: string,
  dataset: ArnoldDataset,
  now: Date = new Date(),
  /** The areas spared today, as the watch's plan has them. */
  sparedToday: () => Promise<readonly BodyArea[] | null> = async () => null,
): Promise<WatchDelivery> {
  try {
    const spared = await sparedToday();
    const watches = await readWatchReceipts(db, userId);
    return deliveryOf(
      currentPlanMark(dataset, null, spared),
      watches.map((w) => {
        const today = localDayOrNull(now, w.timezone);
        return {
          ...w,
          current_mark: currentPlanMark(
            dataset,
            today,
            spared,
            today === null ? null : w.timezone,
          ),
        };
      }),
      currentMobilityMark(dataset),
    );
  } catch {
    return "unknown";
  }
}
