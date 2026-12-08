/**
 * Weekdays as the setup and the mobility preference name them.
 *
 * A leaf: onboarding-contract.ts re-exports these, and mobility-contract.ts
 * uses them without importing the onboarding contract (which imports the
 * mobility contract), so no import cycle can form.
 */
import { z } from "zod";

export const WEEKDAYS = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const;
export const WeekdaySchema = z.enum(WEEKDAYS);
export type Weekday = z.infer<typeof WeekdaySchema>;

/** Leave at least one weekday free of strength training and running. */
export const MAX_TRAINING_WEEKDAYS = WEEKDAYS.length - 1;
export const NEEDS_REST_DAY_DE =
  "Mindestens ein Ruhetag pro Woche muss bleiben. Wähle die Tage so, dass an mindestens einem Tag weder Krafttraining noch Laufen ansteht.";

export function fixedDaysLeaveNoRestDay<T>(
  strengthDays: readonly T[],
  runDays: readonly T[],
): boolean {
  return new Set([...strengthDays, ...runDays]).size > MAX_TRAINING_WEEKDAYS;
}
