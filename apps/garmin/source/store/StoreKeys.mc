import Toybox.Lang;

// Storage keys (UMSETZUNG 7.3; plan split per 07 D-22). Every value stays below 32 KB.
module StoreKeys {
    const SCHEMA as String = "schema";       // schema version number
    const AUTH as String = "auth";           // token, device_id, account_label, account_key
    const PLAN as String = "plan";           // plan directory with ETag and fetch time
    const PLAN_RECENT as String = "plan:recent";
    const SETTINGS as String = "settings";   // vibration, sound, warning
    const ACTIVE_SESSION as String = "sess:active";   // uuid of the workout in progress, if any
    const OUTBOX_INDEX as String = "out:index";       // ids of the frozen upload requests, oldest first

    const RUN_UPCOMING as String = "run:up";   // planned runs of today and the next six days (RUN-012)
    const RUN_DONE as String = "run:done"; // planned runs finished on this watch today

    const MOB_TODAY as String = "mob:up";   // mobility routines of the plan: weekdays, tags (MOB-008)

    // One mobility routine, stored on its own like a plan day.
    function mobRoutine(sessionId as String) as String {
        return "mob:r:" + sessionId;
    }

    const MOB_ACTIVE as String = "mob:active";        // uuid of the routine in progress (MOB-010)
    const MOB_OUTBOX_INDEX as String = "mout:index";   // uuids of the frozen mobility results, oldest first

    // Head of the routine in progress: exercises done so far, times, checksum.
    function mobHead(uuid as String) as String {
        return "mob:" + uuid + ":h";
    }

    // One finished routine waiting to be sent.
    function mobOutbox(uuid as String) as String {
        return "mout:" + uuid;
    }

    // Session ids of the routines finished on this watch on a local date ("2026-11-23"), MOB-010.
    function mobDone(date as String) as String {
        return "mob:done:" + date;
    }

    const CARDIO_ACTIVE as String = "cardio:active";   // uuid of the cardio session in progress
    const CARDIO_NOTES as String = "cardio:notes";     // what was done on this watch (CardioNotes)

    // Head of the cardio session in progress.
    function cardioHead(uuid as String) as String {
        return "cardio:" + uuid + ":h";
    }

    const RUN_ACTIVE as String = "run:active";   // uuid of the run in progress (or finished, not yet sent), RUN-015

    // State of a run being recorded (RUN-015): small head entry, the prescription it runs on (a copy), and the
    // 100 m splits in chunks of 60.
    function runHead(runUuid as String) as String {
        return "run:" + runUuid + ":h";
    }

    function runCopy(runUuid as String) as String {
        return "run:" + runUuid + ":p";
    }

    function runSplits(runUuid as String, chunk as Number) as String {
        return "run:" + runUuid + ":s" + chunk.toString();
    }

    // What the summary needs besides the head: the finished segments, pauses, end of the run, the corrected distance (RUN-018).
    function runExtra(runUuid as String) as String {
        return "run:" + runUuid + ":g";
    }

    // The prescription of one planned run, stored on its own like a plan day.
    function runPrescription(runId as String) as String {
        return "run:p:" + runId;
    }

    // One training day of the plan, stored on its own (07 D-22).
    function planDay(sessionId as String) as String {
        return "plan:day:" + sessionId;
    }

    // State of a running or saved workout.
    function sessionHead(sessionUuid as String) as String {
        return "sess:" + sessionUuid + ":head";
    }

    // The copy of the training day a workout runs on (a plan change later does not touch it).
    function sessionPlan(sessionUuid as String) as String {
        return "sess:" + sessionUuid + ":plan";
    }

    // One set event of the journal: confirmed, corrected or removed.
    function sessionEvent(sessionUuid as String, index as Number) as String {
        return "sess:" + sessionUuid + ":" + index.toString();
    }

    // A frozen upload request.
    function outbox(id as String) as String {
        return "out:" + id;
    }

    const RUN_OUTBOX_INDEX as String = "rout:index";   // ids of the run results waiting to be sent, oldest first (RUN-018)

    // A finished run waiting to be sent: the frozen request and what follows it (RUN-018).
    function runOutbox(id as String) as String {
        return "rout:" + id;
    }

    const HEALTH_CONSENT as String = "health:consent";   // { "v": consent of the account, "t": asked at }
    const HEALTH_INDEX as String = "hout:index";         // ids of the health requests waiting to be sent

    // A frozen health request (GAR-B4-02).
    function healthOutbox(id as String) as String {
        return "hout:" + id;
    }

    // The account a training in progress belongs to (see Owners).
    function owner(uuid as String) as String {
        return "own:" + uuid;
    }

    const TOLD_NO_ZONES as String = "told:zones";   // the user knows that the watch has no heart rate zones
    const OWNER_ASKED as String = "own:asked";   // when the user was last asked about trainings of another account

    // One block of heart rate values.
    function heartRateBlock(sessionUuid as String, index as Number) as String {
        return "hr:" + sessionUuid + ":" + index.toString();
    }
}
