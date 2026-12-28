import Toybox.Lang;

// A workout in progress: the state machine of UMSETZUNG 7.2 and what it keeps.
//
//   PREVIEW(ex) -START-> SET(ex,s) -START-> REST(ex,s) -end/START-> SET(ex,s+1)
//   last set of an exercise: REST, then PREVIEW(ex+1);  last set of the day: FINISHED
//   an exercise with a ramp: PREVIEW(ex) -START-> WARMUP(ex) -START per step, or skipped-> SET(ex,0)
//
// The ramp (plan field "w") is only shown: no journal event, nothing in the upload, so it can never count as a
// working set. Which step is on screen is in the head ("w"), so a restart comes back to it. The first working
// set starts when the ramp is done, so the time of the ramp is not counted as time under that set.
//
// Looking at a workout starts nothing: until START on the first preview it is a draft that lives in memory only
// (`_draft`). It writes no journal, claims no active marker and opens no recording, so BACK leaves without a trace.
//
// Every confirmed set is written to the journal (event first, then the head)
// before the state changes, so a crash or a forced exit loses nothing (PRD S-01,
// T-09). The rest timer runs on timestamps, so it is right after any hang.
// Changes during the workout (GAR-B3-05) are journal events too: the plan copy is
// never rewritten, the events are replayed on it when the workout is resumed.
// A hold exercise (plan field "hs", W5-04) is a set that counts down: START begins the hold (that second is
// t0, kept in the head as "hr"), the end of the countdown or START again confirms it with the seconds held
// ("h" in the event). A pause or a crash cancels a running hold (it starts over); nothing is guessed.
// A superset (plan field "sg", W5-05): two exercises that follow each other with the same group are done in
// turns, A1, B1, A2, B2, ... The state is still (exercise, set); only the step after a set changes (nextSetPosition).
// After A the rest is the short SUPERSET_INTRA_REST_S (at most the plan's own rest), after B the rest of B. The
// partner has no preview of its own. Plans without "sg" run exercise by exercise as before. The upload lists the sets
// per exercise in plan order and the server orders the set times by t0, so the order of the times stays clear.
// The recording (GAR-B4-01) follows the workout from outside: running while it runs, stopped
// in a pause and on the summary, saved and discarded with it. Not in this class: the summary
// and upload (GAR-B3-06).
class TrainingSession {
    enum State {
        STATE_PREVIEW,
        STATE_SET,
        STATE_REST,
        STATE_FINISHED,
        STATE_WARMUP    // last on purpose: the numbers are in the journal of a workout in progress
    }

    const SUPERSET_INTRA_REST_S as Number = 60;   // F36: the rest between the two exercises of a superset
    const REST_STEP_S as Number = 15;
    const HOLD_STEP_S as Number = 5;     // UP and DOWN on a hold: its seconds
    const REPS_MAX as Number = 999;
    const REPS_SETTLE_S as Number = 2;   // several presses in a row are one journal event
    const REST_MAX_S as Number = 900;
    const WARN_BEFORE_END_S as Number = 10;
    const LATE_SIGNAL_LIMIT_S as Number = 20;   // a rest that ended longer ago ends silently
    const RPE_SKIPPED as Number = -1;           // journal value of the effort question that was skipped

    var uuid as String;
    var plan as TrainingPlan;
    var state as Number;
    var exIdx as Number;
    var setIdx as Number;
    var events as Array<Dictionary>;     // confirmed sets and skipped exercises, in order
    var paused as Boolean;
    var saveWhenDone as Boolean = false;   // ended with "End and save": saved without another key (TrainingEnd)

    private var _repsAt as Number = 0;     // when UP or DOWN last changed the repetitions and the journal does not know it yet; 0: it does
    private var _ran as Number = 0;        // at the last pause: seconds of the set and of the hold on screen
    private var _held as Number = 0;
    private var _journal as Journal;
    private var _clock as PairingClock;
    private var _signals as Signals;
    private var _head as Dictionary;
    private var _warned as Boolean;
    private var _recorder as Recorder or Null;
    private var _draft as Dictionary or Null = null;   // the plan day of a workout that has not begun yet; null once it has

    // `head` and `events` come from the journal when a workout is resumed.
    function initialize(
        journal as Journal,
        clock as PairingClock,
        signals as Signals,
        workoutUuid as String,
        trainingPlan as TrainingPlan,
        head as Dictionary,
        savedEvents as Array<Dictionary>
    ) {
        _journal = journal;
        _clock = clock;
        _signals = signals;
        uuid = workoutUuid;
        plan = trainingPlan;
        _head = head;
        events = savedEvents;
        state = head["st"] as Number;
        exIdx = head["ex"] as Number;
        setIdx = head["s"] as Number;
        paused = false;
        _warned = false;
        _recorder = null;
        for (var i = 0; i < events.size(); i++) {
            applyPlanEvent(events[i]);
        }
    }

    // A new workout on a copy of the given day, on its first preview. It begins with START there (see begin).
    static function start(day as Dictionary, journal as Journal, clock as PairingClock, signals as Signals) as TrainingSession {
        var now = clock.nowSeconds();
        var id = Uuid.v4();
        var training = new TrainingPlan(day);
        var head = {
            "v" => 1, "d" => training.dayId, "p" => training.planVersion, "nm" => training.dayName,
            "a" => now, "o" => Clock.utcOffsetMinutes(), "n" => 0,
            "st" => STATE_PREVIEW, "ex" => 0, "s" => 0, "t" => now, "rl" => 0, "pz" => 0, "rm" => 0
        };
        var session = new TrainingSession(journal, clock, signals, id, training, head, [] as Array<Dictionary>);
        session.holdBack(day);
        session.beginExercise(0);
        return session;
    }

    // True while the workout is only looked at: nothing of it is stored.
    function isDraft() as Boolean {
        return _draft != null;
    }

    // The workout is a draft on this day until begin().
    function holdBack(day as Dictionary) as Void {
        _draft = day;
    }

    // The first confirmed step: from here on the workout exists. Its time starts now, not when it was looked at.
    hidden function begin() as Void {
        var day = _draft;
        if (day == null) {
            return;
        }
        var now = _clock.nowSeconds();
        _head["a"] = now;
        _head["o"] = Clock.utcOffsetMinutes();
        (day as Dictionary)["cat"] = plan.catalog.slice(null, null);   // with the exercises added on the preview
        _draft = null;
        _journal.begin(uuid, _head, day as Dictionary, events);
    }

    // The workout in progress after a restart or a forced exit, or null when there is none
    // (or it cannot be read; it is then removed so it cannot block the next workout).
    // The workout continues where it stopped; a set that was running starts over.
    static function resume(journal as Journal, clock as PairingClock, signals as Signals) as TrainingSession or Null {
        var id = journal.activeId();
        if (id == null) {
            return null;
        }
        if (journal.isSaved(id as String)) {
            journal.forgetActive();   // saved for sending, nothing left to continue
            return null;
        }
        var head = journal.readHead(id as String);
        var day = journal.readPlan(id as String);
        if (head == null || day == null) {
            journal.discard(id as String);
            return null;
        }
        var training = new TrainingPlan(day as Dictionary);
        var saved = journal.events(id as String);
        var session = new TrainingSession(journal, clock, signals, id as String, training, head as Dictionary, saved);
        if (!session.isValidPosition()) {
            journal.discard(id as String);
            return null;
        }
        session.continueWorkout();
        return session;
    }

    // The recording that follows this workout (null: none). It is brought in step at once.
    function attachRecorder(recorder as Recorder or Null) as Void {
        _recorder = recorder;
        syncRecorder();
    }

    function dayName() as String {
        return plan.dayName;
    }

    function isFinished() as Boolean {
        return state == STATE_FINISHED;
    }

    function exercise() as PlannedExercise {
        return plan.exercises[exIdx];
    }

    // The set on screen (SET) or the set just finished (REST); null in PREVIEW and FINISHED.
    function currentSet() as PlannedSet or Null {
        if ((state != STATE_SET && state != STATE_REST) || exIdx >= plan.exercises.size()) {
            return null;
        }
        return plan.exercises[exIdx].sets[setIdx];
    }

    // The confirmed sets that count (corrections applied, undone sets left out).
    function doneSets() as Array<Dictionary> {
        return WorkoutEvents.sets(events);
    }

    // True if the exercise on screen has a confirmed set (its list of sets has something to correct).
    function hasDoneSetHere() as Boolean {
        return (state == STATE_SET || state == STATE_REST) && doneCount(exIdx) > 0;
    }

    // Number of sets confirmed so far.
    function setsDone() as Number {
        return doneSets().size();
    }

    // The confirmed set `setIndex` of the exercise on screen, or null.
    function doneSet(setIndex as Number) as Dictionary or Null {
        var done = doneSets();
        for (var i = 0; i < done.size(); i++) {
            if ((done[i]["e"] as Number) == exIdx && (done[i]["s"] as Number) == setIndex) {
                return done[i];
            }
        }
        return null;
    }

    function sessionStart() as Number {
        return _head["a"] as Number;
    }

    // Offset of the watch to UTC in minutes when the workout started (kept with the workout).
    function utcOffsetMinutes() as Number {
        return _head["o"] as Number;
    }

    // Seconds from the start of the workout to now.
    function elapsedSeconds() as Number {
        var seconds = _clock.nowSeconds() - sessionStart();
        return seconds > 0 ? seconds : 0;
    }

    // Number of exercises with at least one confirmed set.
    function exercisesTrained() as Number {
        var seen = [] as Array<Number>;
        var done = doneSets();
        for (var i = 0; i < done.size(); i++) {
            var index = done[i]["e"] as Number;
            if (seen.indexOf(index) < 0) {
                seen.add(index);
            }
        }
        return seen.size();
    }

    // The finished workout goes to the outbox as one frozen request and stops being "in progress".
    // False when there is nothing to send (no set confirmed) or the workout is not finished.
    // Safe to call twice: a workout that is in the outbox already is not built again.
    function save(outbox as Outbox) as Boolean {
        if (state != STATE_FINISHED || setsDone() == 0) {
            return false;
        }
        if (!outbox.contains(uuid)) {
            var now = _clock.nowSeconds();
            outbox.add(uuid, WorkoutUpload.build(self, now), now);
            new CardioNotes(outbox.store()).strengthSaved(plan.dayId, RunDate.localDay(now, _clock.utcOffsetMinutes()));
        }
        _journal.forgetActive();
        if (_recorder != null) {
            (_recorder as Recorder).save();
        }
        return true;
    }

    // The workout is thrown away (discard in the summary).
    function discard() as Void {
        if (_draft == null) {
            _journal.discard(uuid);
        }
        if (_recorder != null) {
            (_recorder as Recorder).discard();
        }
    }

    // What comes after the rest on screen: a set of the exercise on screen (true), or another exercise (false).
    function nextIsSameExercise() as Boolean {
        var next = nextPosition();
        return next != null && (next as Array<Number>)[0] == exIdx;
    }

    // The set after the one on screen or just finished, as [exercise, set]; null when the exercise
    // (or the pair) is done and the next block follows. Only meaningful in SET and REST.
    function nextPosition() as Array<Number> or Null {
        if ((state != STATE_SET && state != STATE_REST) || exIdx >= plan.exercises.size()) {
            return null;
        }
        return nextSetPosition(exIdx, setIdx);
    }

    // The exercise after the current one (or after its pair) that has sets, or -1.
    function nextExerciseIndex() as Number {
        for (var i = blockEnd(exIdx) + 1; i < plan.exercises.size(); i++) {
            if (plan.exercises[i].sets.size() > 0) {
                return i;
            }
        }
        return -1;
    }

    // ---- supersets ----

    // The other exercise of the superset pair `ex` belongs to, or -1. Pairs are found from the front: two
    // exercises in a row with the same group and sets (I-16: exactly two, in a row).
    function partnerOf(ex as Number) as Number {
        var i = 0;
        while (i + 1 < plan.exercises.size()) {
            var a = plan.exercises[i];
            var b = plan.exercises[i + 1];
            if (a.supersetGroup != null && b.supersetGroup != null && (a.supersetGroup as Number) == (b.supersetGroup as Number)
                && a.sets.size() > 0 && b.sets.size() > 0) {
                if (ex == i) {
                    return i + 1;
                }
                if (ex == i + 1) {
                    return i;
                }
                i += 2;
            } else {
                if (ex == i) {
                    return -1;
                }
                i++;
            }
        }
        return -1;
    }

    // The last exercise of the block `ex` belongs to (itself, or the second of its pair).
    function blockEnd(ex as Number) as Number {
        var partner = partnerOf(ex);
        return partner > ex ? partner : ex;
    }

    // True when the exercise was skipped (the rest of its sets is not trained).
    hidden function isSkipped(ex as Number) as Boolean {
        return WorkoutEvents.skipped(events).indexOf(ex) >= 0;
    }

    // The set that follows set `set` of exercise `ex`: [exercise, set] or null when the block is done.
    // A pair alternates A1, B1, A2, B2; when one exercise has more sets, or the partner was skipped, the
    // remaining sets of the other follow one after the other.
    hidden function nextSetPosition(ex as Number, set as Number) as Array<Number> or Null {
        var own = plan.exercises[ex].sets.size();
        var partner = partnerOf(ex);
        if (partner >= 0) {
            var other = isSkipped(partner) ? 0 : plan.exercises[partner].sets.size();
            if (ex < partner) {
                if (set < other) {
                    return [partner, set] as Array<Number>;
                }
            } else if (set + 1 < other) {
                return [partner, set + 1] as Array<Number>;
            }
        }
        return set + 1 < own ? [ex, set + 1] as Array<Number> : null;
    }

    // The rest after set `set` of exercise `ex`: between the two exercises of a pair the short one.
    function restAfter(ex as Number, set as Number) as Number {
        var own = plan.exercises[ex].restSeconds;
        var partner = partnerOf(ex);
        if (partner > ex && !isSkipped(partner) && set < plan.exercises[partner].sets.size()) {
            return own < SUPERSET_INTRA_REST_S ? own : SUPERSET_INTRA_REST_S;
        }
        return own;
    }

    // The number of confirmed sets of exercise `ex`.
    hidden function doneCount(ex as Number) as Number {
        var count = 0;
        var done = doneSets();
        for (var i = 0; i < done.size(); i++) {
            if ((done[i]["e"] as Number) == ex) {
                count++;
            }
        }
        return count;
    }

    // START on the exercise preview.
    function confirmPreview() as Void {
        if (state != STATE_PREVIEW || paused) {
            return;
        }
        begin();
        var ramp = plan.exercises[exIdx].warmup.size() > 0;
        place(ramp ? STATE_WARMUP : STATE_SET, exIdx, 0, _clock.nowSeconds(), 0);
    }

    // ---- the ramp before the first working set ----

    // Which step of the ramp is on screen (from 0).
    function warmupIndex() as Number {
        var step = _head["w"];
        return state == STATE_WARMUP && step instanceof Number ? step as Number : 0;
    }

    // The step on screen, or null outside the ramp.
    function warmupSet() as PlannedSet or Null {
        if (state != STATE_WARMUP || warmupIndex() >= plan.exercises[exIdx].warmup.size()) {
            return null;
        }
        return plan.exercises[exIdx].warmup[warmupIndex()];
    }

    // START on a step of the ramp: the next one, after the last the first working set.
    function nextWarmup() as Void {
        if (state != STATE_WARMUP || paused) {
            return;
        }
        var next = warmupIndex() + 1;
        if (next >= plan.exercises[exIdx].warmup.size()) {
            skipWarmup();
            return;
        }
        _head["w"] = next;
        saveHead();
    }

    // One step back (UP), for a press too many.
    function previousWarmup() as Void {
        if (state == STATE_WARMUP && !paused && warmupIndex() > 0) {
            _head["w"] = warmupIndex() - 1;
            saveHead();
        }
    }

    // On to the first working set, whatever is left of the ramp.
    function skipWarmup() as Void {
        if (state == STATE_WARMUP && !paused) {
            place(STATE_SET, exIdx, 0, _clock.nowSeconds(), 0);
        }
    }

    // True when the set on screen cannot be confirmed as it is: unknown repetitions or an
    // unknown weight have to be chosen first (PRD P-03); nothing is saved silently.
    function setNeedsInput() as Boolean {
        var planned = currentSet();
        return state == STATE_SET && planned != null && ((planned as PlannedSet).reps == null || (planned as PlannedSet).loadG == null);
    }

    // True when sets of the exercise on screen follow set `setIndex`.
    function hasSetsAfter(setIndex as Number) as Boolean {
        return (state == STATE_SET || state == STATE_REST) && setIndex + 1 < plan.exercises[exIdx].sets.size();
    }

    function hasLaterSets() as Boolean {
        return hasSetsAfter(setIdx);
    }

    // UP and DOWN on a set: one repetition (5 s of a hold) more or less, for this set only. A weight that is unknown stays
    // unknown. False when there is no number to change. The journal gets the result once the presses are over
    // (tick) or before whatever comes next (record, pause).
    function changeReps(direction as Number) as Boolean {
        var set = currentSet();
        if (state != STATE_SET || paused || holdRunning() || set == null || (set as PlannedSet).reps == null) {
            return false;
        }
        var step = isHoldSet() ? HOLD_STEP_S : 1;
        var reps = ((set as PlannedSet).reps as Number) + direction * step;
        if (reps < step) {
            reps = (set as PlannedSet).reps as Number < step ? (set as PlannedSet).reps as Number : step;
        }
        plan.exercises[exIdx].sets[setIdx].reps = reps > REPS_MAX ? REPS_MAX : reps;
        _repsAt = _clock.nowSeconds();
        return true;
    }

    hidden function keepReps() as Void {
        if (_repsAt == 0) {
            return;
        }
        var set = currentSet();
        if (set == null) {
            _repsAt = 0;
            return;
        }
        var event = { "k" => Journal.EVENT_ADJUST, "e" => exIdx, "s" => setIdx, "r" => set.reps, "d" => 0, "a" => _repsAt, "b" => _repsAt };
        if (set.loadG != null) {
            event["g"] = set.loadG;
        }
        _repsAt = 0;
        record(event);
        saveHead();
    }

    // The values chosen on the adjust screen for the set on screen; `forLater` also
    // changes the sets after it in this exercise. The change is journaled first.
    function adjustSet(reps as Number, loadG as Number, forLater as Boolean) as Boolean {
        if (state != STATE_SET) {
            return false;
        }
        return editSet(setIdx, reps, loadG, forLater);
    }

    // New values for set `target` of the exercise on screen (the list of sets, UP on a set).
    // A set that is confirmed already is corrected; an open set gets other planned values
    // (`forLater`: and the sets after it).
    function editSet(target as Number, reps as Number, loadG as Number, forLater as Boolean) as Boolean {
        if ((state != STATE_SET && state != STATE_REST) || paused || holdRunning() || target < 0 || target >= plan.exercises[exIdx].sets.size()) {
            return false;
        }
        var now = _clock.nowSeconds();
        if (doneSet(target) != null) {
            record({ "k" => Journal.EVENT_CORRECT, "e" => exIdx, "s" => target, "r" => reps, "g" => loadG, "d" => 0, "a" => now, "b" => now });
            saveHead();
            return true;
        }
        if (state == STATE_REST && target <= setIdx) {
            return false;
        }
        var event = {
            "k" => Journal.EVENT_ADJUST, "e" => exIdx, "s" => target, "r" => reps, "g" => loadG,
            "d" => forLater ? 1 : 0, "a" => now, "b" => now
        };
        record(event);
        applyAdjust(event);
        saveHead();
        return true;
    }

    // The most recently confirmed set (the one "undo" takes back), or null.
    function lastDoneSet() as Dictionary or Null {
        var done = doneSets();
        return done.size() == 0 ? null : done[done.size() - 1];
    }

    function canUndo() as Boolean {
        return !paused && lastDoneSet() != null;
    }

    // Takes the last confirmed set back: the workout returns to that set, with the values it had.
    function undoLastSet() as Boolean {
        var last = lastDoneSet();
        if (!canUndo() || last == null) {
            return false;
        }
        var now = _clock.nowSeconds();
        var ex = (last as Dictionary)["e"] as Number;
        var index = (last as Dictionary)["s"] as Number;
        record({ "k" => Journal.EVENT_UNDO, "e" => ex, "s" => index, "d" => 0, "a" => now, "b" => now });
        place(STATE_SET, ex, index, now, 0);
        return true;
    }

    // ---- swap, add and remove sets, add an exercise ----

    // The catalog entries the exercise on screen could be swapped for (not the one it shows).
    function swapOptions() as Array<Number> {
        var list = [] as Array<Number>;
        var ex = exercise();
        for (var i = 0; i < ex.options.size(); i++) {
            if (ex.options[i] != ex.catIdx) {
                list.add(ex.options[i]);
            }
        }
        return list;
    }

    // Only before the first set of the exercise was confirmed.
    function canSwap() as Boolean {
        if ((state != STATE_PREVIEW && state != STATE_SET && state != STATE_WARMUP) || paused || (state == STATE_SET && setIdx != 0)) {
            return false;
        }
        var done = doneSets();
        for (var i = 0; i < done.size(); i++) {
            if ((done[i]["e"] as Number) == exIdx) {
                return false;
            }
        }
        return swapOptions().size() > 0;
    }

    // The exercise on screen becomes the catalog entry `catIdx` (one of its alternatives), with
    // the sets that entry proposes. Swapping again, also back, is possible until a set is confirmed.
    function swapTo(catIdx as Number) as Boolean {
        if (!canSwap() || swapOptions().indexOf(catIdx) < 0) {
            return false;
        }
        var now = _clock.nowSeconds();
        var event = { "k" => Journal.EVENT_SWAP, "e" => exIdx, "s" => catIdx, "d" => 0, "a" => now, "b" => now };
        record(event);
        applyPlanEvent(event);
        if (state == STATE_SET || state == STATE_WARMUP) {
            place(STATE_SET, exIdx, 0, now, 0);   // the ramp belongs to the planned exercise, not to the new one
        } else {
            saveHead();
        }
        return true;
    }

    function canAddSet() as Boolean {
        return (state == STATE_SET || state == STATE_REST) && !paused && plan.exercises[exIdx].sets.size() < plan.MAX_SETS;
    }

    // One more set in the exercise on screen, with the values of its last set.
    function addSet() as Boolean {
        if (!canAddSet()) {
            return false;
        }
        var now = _clock.nowSeconds();
        var event = { "k" => Journal.EVENT_ADD_SET, "e" => exIdx, "s" => 0, "d" => 0, "a" => now, "b" => now };
        record(event);
        applyPlanEvent(event);
        saveHead();
        return true;
    }

    // The last set can go when it is not confirmed (on a set, or in a rest that is followed by sets).
    function canRemoveSet() as Boolean {
        if ((state != STATE_SET && state != STATE_REST) || paused) {
            return false;
        }
        var count = plan.exercises[exIdx].sets.size();
        return count > 1 && (state == STATE_SET || count - 1 > setIdx);
    }

    function removeLastSet() as Boolean {
        if (!canRemoveSet()) {
            return false;
        }
        var now = _clock.nowSeconds();
        var last = plan.exercises[exIdx].sets.size() - 1;
        var event = { "k" => Journal.EVENT_REMOVE_SET, "e" => exIdx, "s" => last, "d" => 0, "a" => now, "b" => now };
        record(event);
        applyPlanEvent(event);
        if (state == STATE_SET && setIdx > last - 1) {
            advance();   // the set on screen was the one removed
        } else {
            saveHead();
        }
        return true;
    }

    // An exercise from the list of recent exercises (GET /plan/recent), added at the end of the day.
    // False when the entry is not usable or the plan copy cannot be written.
    function addExercise(entry as Dictionary) as Boolean {
        if (!(entry["id"] instanceof String) || !(entry["n"] instanceof String) || state == STATE_FINISHED || paused) {
            return false;
        }
        var catIdx = _draft != null ? plan.catalog.size() : _journal.appendCatalog(uuid, entry);   // the plan copy first, then the event
        if (catIdx < 0) {
            return false;
        }
        plan.catalog.add(entry);
        var now = _clock.nowSeconds();
        var event = { "k" => Journal.EVENT_ADD_EXERCISE, "e" => plan.exercises.size(), "s" => catIdx, "d" => 0, "a" => now, "b" => now };
        record(event);
        applyPlanEvent(event);
        saveHead();
        return true;
    }

    // Skips the exercise on screen (preview or set): the sets already confirmed stay,
    // the rest is not trained. Moves on to the next exercise or the end.
    function canSkipExercise() as Boolean {
        return (state == STATE_PREVIEW || state == STATE_SET || state == STATE_WARMUP) && !paused;
    }

    function skipExercise() as Boolean {
        if (!canSkipExercise()) {
            return false;
        }
        var now = _clock.nowSeconds();
        record({ "k" => Journal.EVENT_SKIP, "e" => exIdx, "s" => setIdx, "d" => 0, "a" => now, "b" => now });
        afterSkip();
        return true;
    }

    // The exercise on screen was skipped: its partner in a superset goes on with the sets still open (in turn
    // no more, there is nothing to alternate with), else the next exercise.
    hidden function afterSkip() as Void {
        var partner = partnerOf(exIdx);
        if ((state == STATE_SET || state == STATE_WARMUP) && partner >= 0 && !isSkipped(partner)) {
            var open = doneCount(partner);
            if (open < plan.exercises[partner].sets.size()) {
                place(STATE_SET, partner, open, _clock.nowSeconds(), 0);
                return;
            }
        }
        beginExercise(blockEnd(exIdx) + 1);
    }

    // "End workout": what was done so far is the workout; the rest is not trained.
    function finishEarly() as Boolean {
        if (state == STATE_FINISHED || paused) {
            return false;
        }
        if (holdRunning() && holdElapsed() >= 1) {
            var held = holdElapsed();
            confirmHold(held > holdTarget() ? holdTarget() : held);   // the seconds held so far count
            if (state == STATE_FINISHED) {
                return true;
            }
        }
        keepReps();
        place(STATE_FINISHED, plan.exercises.size(), 0, _clock.nowSeconds(), 0);
        return true;
    }

    // START on a set: the set counts as shown. False if it cannot be confirmed yet
    // (unknown repetitions cannot be saved as a number; the user has to enter them).
    function confirmSet() as Boolean {
        if (state != STATE_SET || paused) {
            return false;
        }
        var planned = plan.exercises[exIdx].sets[setIdx];
        if (planned.reps == null) {
            return false;
        }
        var now = _clock.nowSeconds();
        var event = {
            "k" => Journal.EVENT_SET, "e" => exIdx, "s" => setIdx, "r" => planned.reps,
            "d" => planned.side, "a" => _head["t"], "b" => now
        };
        if (planned.loadG != null) {
            event["g"] = planned.loadG;
        }
        record(event);
        if (_recorder != null) {
            (_recorder as Recorder).lap(planned.reps as Number, planned.loadG);   // before afterSet: it may end the workout
        }
        afterSet(now);
        return true;
    }

    // ---- hold exercises ----

    // True when the set on screen is a hold (the exercise has a hold time).
    function isHoldSet() as Boolean {
        return state == STATE_SET && exIdx < plan.exercises.size() && plan.exercises[exIdx].isHold();
    }

    // The hold target of the set on screen in seconds (its reps carry it, so a changed value counts); 0 if none.
    function holdTarget() as Number {
        var planned = currentSet();
        if (!isHoldSet() || planned == null || (planned as PlannedSet).reps == null) {
            return 0;
        }
        return (planned as PlannedSet).reps as Number;
    }

    // True while the countdown of a hold runs.
    function holdRunning() as Boolean {
        return isHoldSet() && !paused && holdStart() > 0;
    }

    // Seconds held so far (0 when no hold runs).
    function holdElapsed() as Number {
        if (!holdRunning()) {
            return 0;
        }
        var seconds = _clock.nowSeconds() - holdStart();
        return seconds > 0 ? seconds : 0;
    }

    // Seconds left of the hold; can be negative when the app was not looking.
    function holdRemaining() as Number {
        return holdTarget() - holdElapsed();
    }

    hidden function holdStart() as Number {
        var at = _head["hr"];
        return at instanceof Number ? at as Number : 0;
    }

    // START on a hold: the countdown begins. This second is t0 of the set (not the second the set appeared).
    function startHold() as Boolean {
        if (!isHoldSet() || paused || holdStart() > 0 || holdTarget() < 1 || setNeedsInput()) {
            return false;
        }
        _head["hr"] = _clock.nowSeconds();
        saveHead();
        return true;
    }

    // START during the hold: it ends now with the seconds held so far (at least one second, else nothing is saved).
    function stopHold() as Boolean {
        if (!holdRunning()) {
            return false;
        }
        var held = holdElapsed();
        if (held > holdTarget()) {
            held = holdTarget();
        }
        if (held < 1) {
            _head["hr"] = 0;   // pressed in the same second: it did not start
            saveHead();
            return true;
        }
        confirmHold(held);
        return true;
    }

    // START on a hold set: begins the hold, or ends a running one early.
    function toggleHold() as Boolean {
        return holdStart() > 0 ? stopHold() : startHold();
    }

    // The hold is over: the set is confirmed with the seconds held. Written to the journal like any set.
    hidden function confirmHold(held as Number) as Void {
        var planned = plan.exercises[exIdx].sets[setIdx];
        var now = _clock.nowSeconds();
        var event = {
            "k" => Journal.EVENT_SET, "e" => exIdx, "s" => setIdx, "r" => held,
            "d" => planned.side, "a" => holdStart(), "b" => now, "h" => held
        };
        if (planned.loadG != null) {
            event["g"] = planned.loadG;
        }
        record(event);
        if (_recorder != null) {
            (_recorder as Recorder).lap(0, planned.loadG);   // a hold has no repetitions; before afterSet: it may end the workout
        }
        afterSet(now);
    }

    // ---- the effort of the whole workout ----

    // True at the end of a workout with sets, as long as the question was neither answered nor skipped.
    function needsEffort() as Boolean {
        return state == STATE_FINISHED && setsDone() > 0 && !WorkoutEvents.effortAsked(events);
    }

    // The effort the user gave (0..10), or null.
    function effort() as Number or Null {
        return WorkoutEvents.effort(events);
    }

    // The answer (0..10) or a skip (null) is a journal event of its own, so it survives a crash.
    function answerEffort(value as Number or Null) as Void {
        if (state != STATE_FINISHED || WorkoutEvents.effortAsked(events)) {
            return;
        }
        var now = _clock.nowSeconds();
        var given = value == null || (value as Number) < 0 || (value as Number) > 10 ? RPE_SKIPPED : value as Number;
        record({ "k" => Journal.EVENT_RPE, "e" => 0, "s" => 0, "r" => given, "d" => 0, "a" => now, "b" => now });
        saveHead();
    }

    // Length of the rest on screen in seconds (changes with UP and DOWN); 0 outside a rest.
    function restLength() as Number {
        return state == STATE_REST ? _head["rl"] as Number : 0;
    }

    // Seconds left of the rest, from timestamps; can be negative once it is over.
    function restRemaining() as Number {
        if (state != STATE_REST) {
            return 0;
        }
        if (paused) {
            return _head["rm"] as Number;
        }
        return (_head["rl"] as Number) - (_clock.nowSeconds() - (_head["t"] as Number));
    }

    // UP and DOWN during the rest: 15 s more or less. Stops at zero (the rest ends).
    function adjustRest(delta as Number) as Void {
        if (state != STATE_REST || paused) {
            return;
        }
        var length = (_head["rl"] as Number) + delta;
        if (length > REST_MAX_S) {
            length = REST_MAX_S;
        }
        _head["rl"] = length;
        _warned = restRemaining() <= WARN_BEFORE_END_S;   // a longer rest warns again
        if (restRemaining() <= 0) {
            advanceFromRest();
            return;
        }
        saveHead();
    }

    // START during the rest: on with the next set.
    function endRest() as Void {
        if (state == STATE_REST && !paused) {
            advanceFromRest();
        }
    }

    // Called every second while the workout is on screen. True when the state changed.
    function tick() as Boolean {
        if (_recorder != null) {
            (_recorder as Recorder).tick();
        }
        if (holdRunning()) {
            return tickHold();
        }
        if (_repsAt > 0 && _clock.nowSeconds() - _repsAt >= REPS_SETTLE_S) {
            keepReps();
        }
        if (state != STATE_REST || paused) {
            return false;
        }
        var left = restRemaining();
        if (left <= 0) {
            if (left > -LATE_SIGNAL_LIMIT_S) {
                _signals.restOver();
            }
            advanceFromRest();
            return true;
        }
        if (left <= WARN_BEFORE_END_S && !_warned) {
            _warned = true;
            _signals.warn();
        }
        return false;
    }

    // The countdown of a hold ran out: the set is confirmed with the full target. True when the state changed.
    hidden function tickHold() as Boolean {
        if (holdRemaining() > 0) {
            return false;
        }
        if (holdRemaining() > -LATE_SIGNAL_LIMIT_S) {
            _signals.restOver();
        }
        confirmHold(holdTarget());
        return true;
    }

    // BACK, "pause training?" yes: the workout stays in the journal and a running rest stands still.
    function pause() as Void {
        if (paused || state == STATE_FINISHED) {
            return;
        }
        keepReps();
        if (state == STATE_REST) {
            _head["rm"] = restRemaining();
        }
        _ran = _clock.nowSeconds() - (_head["t"] as Number);
        _held = holdElapsed();
        if (holdStart() > 0) {
            _head["hr"] = 0;   // left or cut off here, a hold starts over, so t0 is never stretched by a pause
        }
        paused = true;
        _head["pz"] = 1;
        saveHead();
        syncRecorder();
    }

    // Out of the menu "Stopped" and on, as if it had not been opened: the set keeps its seconds, a rest goes on by
    // itself. `keepHold`: so does a running hold; its t0 moves with it, so end minus start stays the time held.
    function goOn(keepHold as Boolean) as Void {
        if (!paused) {
            return;
        }
        continueWorkout();
        if (state == STATE_SET) {
            var now = _clock.nowSeconds();
            _head["t"] = now - (_ran > 0 ? _ran : 0);
            if (keepHold && _held > 0) {
                _head["hr"] = now - _held;
            }
            saveHead();
        }
    }

    // Back into the workout after a pause, a restart or a forced exit.
    function continueWorkout() as Void {
        var now = _clock.nowSeconds();
        if (state == STATE_SET) {
            _head["t"] = now;      // the running set starts over
            _head["hr"] = 0;       // so does a running hold (a crash or a forced exit)
        } else if (state == STATE_REST && (_head["pz"] as Number) == 1) {
            _head["t"] = now - ((_head["rl"] as Number) - (_head["rm"] as Number));
        }
        paused = false;
        _head["pz"] = 0;
        if (state == STATE_WARMUP && warmupSet() == null) {
            state = STATE_SET;     // the exercise was swapped and the head did not move on yet
            setIdx = 0;
            _head["st"] = STATE_SET;
            _head["s"] = 0;
            _head["t"] = now;
        }
        if ((state == STATE_SET || state == STATE_REST) && setIdx >= plan.exercises[exIdx].sets.size()) {
            // the set on screen was removed and the head did not move on yet
            _head["n"] = events.size();
            advance();
            return;
        }
        // A set that was confirmed just before a crash has an event the head does not
        // count yet: take it over and go on from there.
        var counted = _head["n"] as Number;
        if (events.size() > counted) {
            _head["n"] = events.size();
            var last = events[events.size() - 1];
            if ((last["k"] as Number) == Journal.EVENT_UNDO) {
                place(STATE_SET, last["e"] as Number, last["s"] as Number, now, 0);   // the undo was written, the head not yet
                return;
            }
            if ((last["k"] as Number) == Journal.EVENT_SKIP && (state == STATE_PREVIEW || state == STATE_SET || state == STATE_WARMUP) && (last["e"] as Number) == exIdx) {
                afterSkip();   // the skip was written, the head not yet
                return;
            }
            if ((last["k"] as Number) == Journal.EVENT_SET && state == STATE_SET && (last["e"] as Number) == exIdx && (last["s"] as Number) == setIdx) {
                afterSet(last["b"] as Number);
                return;
            }
        } else if (events.size() < counted) {
            _head["n"] = events.size();   // an event is damaged: continue with what is readable
        }
        saveHead();
        syncRecorder();
        if (state == STATE_REST && restRemaining() <= 0) {
            advanceFromRest();   // the rest ended while the app was closed
        }
    }

    function isValidPosition() as Boolean {
        if (state < STATE_PREVIEW || state > STATE_WARMUP || exIdx < 0) {
            return false;
        }
        if (state == STATE_FINISHED) {
            return true;
        }
        if (exIdx >= plan.exercises.size()) {
            return false;
        }
        var count = plan.exercises[exIdx].sets.size();
        return state == STATE_PREVIEW || state == STATE_WARMUP || (setIdx >= 0 && setIdx <= count);   // == count: the last set was removed, see continueWorkout
    }

    // Moves to the first exercise with sets from `index` on, writing a skip event
    // for every exercise without sets on the way; the workout ends after the last.
    function beginExercise(index as Number) as Void {
        var ex = index;
        while (ex < plan.exercises.size() && plan.exercises[ex].sets.size() == 0) {
            record({ "k" => Journal.EVENT_SKIP, "e" => ex, "s" => 0, "d" => 0, "a" => _clock.nowSeconds(), "b" => _clock.nowSeconds() });
            ex++;
        }
        if (ex >= plan.exercises.size()) {
            place(STATE_FINISHED, plan.exercises.size(), 0, _clock.nowSeconds(), 0);
            return;
        }
        place(STATE_PREVIEW, ex, 0, _clock.nowSeconds(), 0);
    }

    hidden function afterSet(endedAt as Number) as Void {
        var more = nextSetPosition(exIdx, setIdx) != null || nextExerciseIndex() >= 0;
        if (!more) {
            place(STATE_FINISHED, plan.exercises.size(), 0, endedAt, 0);
            return;
        }
        var rest = restAfter(exIdx, setIdx);
        if (rest <= 0) {
            advance();
            return;
        }
        place(STATE_REST, exIdx, setIdx, endedAt, rest);
    }

    hidden function advanceFromRest() as Void {
        advance();
    }

    // After the set or the rest on screen: the next set (of the partner in a superset), or the next exercise.
    hidden function advance() as Void {
        var next = nextSetPosition(exIdx, setIdx);
        if (next != null) {
            place(STATE_SET, (next as Array<Number>)[0], (next as Array<Number>)[1], _clock.nowSeconds(), 0);
        } else {
            beginExercise(blockEnd(exIdx) + 1);
        }
    }

    // Replays what a journal event did to the plan copy in memory.
    hidden function applyPlanEvent(event as Dictionary) as Void {
        var kind = event["k"] as Number;
        var index = event["e"] as Number;
        if (kind == Journal.EVENT_ADJUST) {
            applyAdjust(event);
        } else if (kind == Journal.EVENT_SWAP && index >= 0 && index < plan.exercises.size() && (event["s"] as Number) < plan.catalog.size()) {
            plan.swap(index, event["s"] as Number);
        } else if (kind == Journal.EVENT_ADD_EXERCISE && index == plan.exercises.size() && (event["s"] as Number) < plan.catalog.size()) {
            plan.append(event["s"] as Number);
        } else if (kind == Journal.EVENT_ADD_SET && index >= 0 && index < plan.exercises.size()) {
            var sets = plan.exercises[index].sets;
            var last = sets[sets.size() - 1];
            sets.add(new PlannedSet(last.reps, last.loadG, last.side));
        } else if (kind == Journal.EVENT_REMOVE_SET && index >= 0 && index < plan.exercises.size()) {
            var sets = plan.exercises[index].sets;
            if (sets.size() > 1 && (event["s"] as Number) == sets.size() - 1) {
                sets.remove(sets[sets.size() - 1]);
            }
        }
    }

    // Changes the planned values of the set the event names (and the later ones of the exercise).
    hidden function applyAdjust(event as Dictionary) as Void {
        var index = event["e"] as Number;
        var first = event["s"] as Number;
        if (index < 0 || index >= plan.exercises.size()) {
            return;
        }
        var sets = plan.exercises[index].sets;
        var last = (event["d"] as Number) == 1 ? sets.size() - 1 : first;
        for (var i = first; i <= last && i < sets.size(); i++) {
            sets[i].reps = event["r"] as Number;
            sets[i].loadG = event["g"] instanceof Number ? event["g"] as Number : null;
        }
    }

    // Appends an event to the journal, then counts it in the head (the caller's next place() saves it).
    hidden function record(event as Dictionary) as Void {
        keepReps();
        var n = _head["n"] as Number;
        if (_draft == null) {
            _journal.appendEvent(uuid, n, event);   // of a draft: with begin()
        }
        events.add(event);
        _head["n"] = n + 1;
    }

    hidden function saveHead() as Void {
        if (_draft == null) {
            _journal.saveHead(uuid, _head);
        }
    }

    // Writes the new position to the head before anything is shown.
    hidden function place(newState as Number, ex as Number, set as Number, since as Number, restLength as Number) as Void {
        state = newState;
        exIdx = ex;
        setIdx = set;
        _warned = false;
        _head["st"] = newState;
        _head["ex"] = ex;
        _head["s"] = set;
        _head["t"] = since;
        _head["rl"] = restLength;
        _head["pz"] = 0;
        _head["rm"] = 0;
        _head["hr"] = 0;
        if (_head["w"] != null) {
            _head.remove("w");
        }
        paused = false;
        saveHead();
        syncRecorder();
    }

    // The recording runs while the workout runs; in a pause and on the summary it stands still.
    hidden function syncRecorder() as Void {
        if (_recorder == null || _draft != null) {
            return;
        }
        if (paused || state == STATE_FINISHED) {
            (_recorder as Recorder).pause();
        } else {
            (_recorder as Recorder).resume();
        }
    }
}
