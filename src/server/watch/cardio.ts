/**
 * POST /cardio: a cardio session recorded on the watch (app 0.4.0).
 *
 * The request maps onto log_workout of kind cardio, so it takes the same way
 * as a session told in the chat: one write through commitWrite, replay by
 * request_id, DUPLICATE_WORKOUT for a twin, assigned to the planned session.
 * The recording row lets the heart rate follow over the existing health route,
 * which stores it only with the consent.
 */
import {
  WatchCardioRequestSchema,
  WatchWorkoutResponseSchema,
  type WatchCardioRequest,
} from "../../shared/watch-contract.js";
import type { ArnoldDataset } from "../../shared/arnold-schema-v1.js";
import type { DatabaseArnoldRuntime } from "../db/runtime.js";
import { invalid, userOf } from "./runs.js";
import { WRITE_ERRORS, appVersion, zoneForUpload } from "./workouts.js";
import {
  WatchApiError,
  watchEnvelope,
  type WatchCall,
  type WatchReply,
  type WatchRoute,
} from "./router.js";

/** Names of sessions the plan does not name; the chat reads them in German. */
const AFTER_STRENGTH = "Cardio nach dem Krafttraining";
const FREE = "Cardio";

/** The log_workout input of a session; minutes are whole and at least one. */
export function mapCardio(
  request: WatchCardioRequest,
  data: Pick<ArnoldDataset, "planCardioSessions">,
  timezone: string,
) {
  // A session the plan no longer has is not lost: it is saved as a free one.
  const planned = data.planCardioSessions?.find(
    (s) =>
      s.status === "active" &&
      s.plan_version_id === request.plan_version_id &&
      s.session_order === request.order,
  );
  return {
    request_id: request.request_id,
    kind: "cardio" as const,
    workout_date_local: request.workout_date_local,
    timezone,
    started_at_utc: request.started_at_utc,
    ended_at_utc: request.ended_at_utc,
    minutes: Math.max(1, Math.round(request.timer_s / 60)),
    ...(planned
      ? {
          plan_version_id: planned.plan_version_id,
          session_id: planned.session_id,
        }
      : { session_name: request.after_strength ? AFTER_STRENGTH : FREE }),
    // Cardio after strength never ticks off a planned session, so its device,
    // which the service would match, is left out.
    ...(request.mod && !request.after_strength
      ? { modality: request.mod }
      : {}),
    ...(request.srpe !== undefined ? { session_rpe: request.srpe } : {}),
    ...(request.confirm_duplicate ? { confirm_duplicate: true } : {}),
  };
}

async function save(
  runtime: DatabaseArnoldRuntime,
  call: WatchCall,
): Promise<WatchReply> {
  const parsed = WatchCardioRequestSchema.safeParse(call.body);
  if (!parsed.success) throw invalid(parsed.error);
  const request = parsed.data;
  const { user, context, timezone: paired } = await userOf(runtime, call);
  const timezone = zoneForUpload(
    paired,
    request.utc_offset_min,
    new Date(request.started_at_utc),
  );
  const response = await user.service.logWatchWorkout(
    mapCardio(request, await user.store.read(), timezone),
    {
      client_session_id: request.session_uuid,
      device_id: call.principal!.deviceId,
      app_version: appVersion(call.headers["x-arnold-watch"]),
      set_timings: [],
    },
    context,
  );
  if (!response.ok || !response.result?.workout) {
    const code = response.error?.code ?? "STORAGE_UNAVAILABLE";
    const [watchCode, status, retryable] = WRITE_ERRORS[code] ?? [
      "VALIDATION_ERROR",
      422,
      false,
    ];
    throw new WatchApiError(watchCode, status, retryable, {}, `write.${code}`);
  }
  return {
    status: response.replayed ? 200 : 201,
    body: WatchWorkoutResponseSchema.parse({
      ...watchEnvelope(),
      workout_id: response.result.workout.workout_id,
      replayed: response.replayed,
      summary: { records: [], next: [] },
    }),
  };
}

export function cardioRoutes(runtime: DatabaseArnoldRuntime): WatchRoute[] {
  return [
    {
      method: "POST",
      path: "/cardio",
      handler: (call) => save(runtime, call),
    },
  ];
}
