import Toybox.Application;
import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// Counts the signals instead of vibrating.
(:test)
class RecordingSignals extends Signals {
    var warnings as Number = 0;
    var ends as Number = 0;

    function initialize() {
        Signals.initialize(null);
    }

    function warn() as Void {
        warnings++;
    }

    function restOver() as Void {
        ends++;
    }
}

// Does not open a screen, only remembers that it would have.
(:test)
class TestLauncher extends TrainingLauncher {
    var shown as Array<TrainingSession>;

    function initialize(journal as Journal, clock as PairingClock, signals as Signals, sender as OutboxSender) {
        TrainingLauncher.initialize(journal, clock, signals, sender);
        shown = [] as Array<TrainingSession>;
    }

    function newRecorder(workoutUuid as String) as Recorder {
        return new Recorder(workoutUuid, new FakeBackend());
    }

    function show(session as TrainingSession) as Void {
        session.attachRecorder(recorderFor(session.uuid));
        shown.add(session);
    }
}

// A workout day, the journal and the fakes around it.
(:test)
class PlayerRig {
    var store as MemoryStore;
    var journal as Journal;
    var clock as FakeClock;
    var signals as RecordingSignals;
    var day as Dictionary;
    var session as TrainingSession;
    var transport as FakeTransport;
    var clientTimer as FakeScheduler;
    var client as ApiClient;
    var outbox as Outbox;
    var sender as OutboxSender;
    var rejected as CallCounter;

    // Day: A 3 sets 8 x 60 kg, rest 120 s; B left and right 10 x 20 kg, rest 60 s (per side);
    // C without sets; D one set 5 x 10 kg, rest 0 s. withUnknown adds E with unknown reps and weight.
    function initialize(withUnknown as Boolean) {
        KeyTestRig.offUnlessSet();
        store = TestAccount.store();
        journal = new Journal(store);
        clock = new FakeClock();
        signals = new RecordingSignals();
        transport = new FakeTransport();
        clientTimer = new FakeScheduler();
        client = new ApiClient("http://mock/api/watch/v1", transport, clientTimer);
        outbox = new Outbox(store);
        rejected = new CallCounter();
        sender = new OutboxSender(client, outbox, journal, clock, rejected.method(:onCall));
        day = PlayerRig.dayBody(withUnknown);
        session = TrainingSession.start(day, journal, clock, signals);
    }

    // day[list][index][key] = value
    static function change(day as Dictionary, list as String, index as Number, key as String, value as Object or Null) as Void {
        var entry = (day[list] as Array)[index] as Dictionary;
        entry[key] = value;
    }

    static function dayBody(withUnknown as Boolean) as Dictionary {
        var cat = [
            { "id" => "ex_a", "n" => "Bankdrücken", "g" => 2500, "l" => { "b" => "total" }, "s" => [[3, 8, 60000]] },
            { "id" => "ex_b", "n" => "Bizeps einarmig", "g" => 1000, "l" => { "b" => "per_implement", "s" => "pro Hantel" }, "rb" => "per_side",
              "s" => [[1, 10, 20000, "left"], [1, 10, 20000, "right"]] },
            { "id" => "ex_c", "n" => "Dehnen", "g" => 1000, "l" => { "b" => "total" }, "s" => [] },
            { "id" => "ex_d", "n" => "Klimmzüge", "g" => 1000, "l" => { "b" => "added" }, "s" => [[1, 5, 10000]] }
        ] as Array;
        var items = [
            { "id" => "it_a", "c" => 0, "r" => 120, "rr" => [6, 10], "h" => "Heute +2,5 kg", "l" => "Letztes Mal 8 · 8 · 7" },
            { "id" => "it_b", "c" => 1, "r" => 60, "rr" => null },
            { "id" => "it_c", "c" => 2, "r" => 90, "rr" => null },
            { "id" => "it_d", "c" => 3, "r" => 0, "rr" => null }
        ] as Array;
        if (withUnknown) {
            cat.add({ "id" => "ex_e", "n" => "Neue Übung", "g" => 1000, "l" => { "b" => "total" }, "s" => [[1, null, null]] });
            items.add({ "id" => "it_e", "c" => 4, "r" => 60, "rr" => null });
        }
        return { "api_version" => 1, "min_app_version" => "1.0.0", "p" => "plv_1", "id" => "d1", "n" => "Oberkörper A", "cat" => cat, "items" => items };
    }

    // The whole day: A three sets, B left and right, C skipped, D one set; finished.
    function finishDay() as Void {
        toFirstSet();
        for (var i = 0; i < 3; i++) {
            setAndRest();
        }
        session.confirmPreview();
        setAndRest();
        session.confirmSet();
        session.endRest();
        session.confirmPreview();
        session.confirmSet();
    }

    // The day with a ramp before A, as the server sends it from app 0.4.0 on.
    static function withRamp(ramp as Object) as PlayerRig {
        var rig = new PlayerRig(false);
        PlayerRig.change(rig.day, "items", 0, "w", ramp);
        rig.session = TrainingSession.start(rig.day, rig.journal, rig.clock, rig.signals);
        return rig;
    }

    // A finished workout, saved and ready to send.
    static function saved() as PlayerRig {
        var rig = new PlayerRig(false);
        rig.finishDay();
        rig.session.save(rig.outbox);
        return rig;
    }

    // A sender with its own fake network, for tests that only need a launcher.
    static function senderFor(store as MemoryStore, clock as PairingClock) as OutboxSender {
        var client = new ApiClient("http://mock/api/watch/v1", new FakeTransport(), new FakeScheduler());
        return new OutboxSender(client, new Outbox(store), new Journal(store), clock, new CallCounter().method(:onCall));
    }

    // The app was closed and opened again: the workout is read from the journal.
    function restart() as TrainingSession or Null {
        return TrainingSession.resume(journal, clock, signals);
    }

    // The workout as app 0.5.0 left it when its preview was opened: begun and in the journal, nothing confirmed.
    function openedByOldApp() as Void {
        var plan = new TrainingPlan(day);
        var now = clock.nowSeconds();
        var head = {
            "v" => 1, "d" => plan.dayId, "p" => plan.planVersion, "nm" => plan.dayName,
            "a" => now, "o" => 60, "n" => 0,
            "st" => 0, "ex" => 0, "s" => 0, "t" => now, "rl" => 0, "pz" => 0, "rm" => 0, "hr" => 0
        };
        journal.begin(Uuid.v4(), head, day, [] as Array<Dictionary>);
        session = restart() as TrainingSession;
    }

    // PREVIEW to the first set.
    function toFirstSet() as Void {
        session.confirmPreview();
    }

    // Confirms the current set and lets the whole rest pass.
    function setAndRest() as Void {
        session.confirmSet();
        if (session.state == TrainingSession.STATE_REST) {
            session.endRest();
        }
    }
}

(:test)
function trainingPlanExpandsRunsAndSides(logger as Logger) as Boolean {
    var plan = new TrainingPlan(PlayerRig.dayBody(false));
    Expect.equal(plan.exerciseCount(), 4);
    Expect.equal(plan.exercises[0].sets.size(), 3);
    Expect.equal(plan.exercises[0].sets[2].reps, 8);
    Expect.equal(plan.exercises[0].sets[2].loadG, 60000);
    Expect.equal(plan.exercises[1].sets[0].side, PlannedSet.SIDE_LEFT);
    Expect.equal(plan.exercises[1].sets[1].side, PlannedSet.SIDE_RIGHT);
    Test.assert(plan.exercises[1].perSide);
    Expect.equal(plan.exercises[1].loadSuffix, "pro Hantel");
    Expect.equal(plan.exercises[2].sets.size(), 0);
    Expect.equal(plan.exercises[0].restSeconds, 120);
    Expect.equal(plan.exercises[0].repMin, 6);
    Expect.equal(plan.exercises[0].hint, "Heute +2,5 kg");
    Expect.equal(plan.setCount(), 6);
    Expect.equal(PlannedSet.sideName(PlannedSet.SIDE_LEFT), "left");
    Expect.equal(PlannedSet.sideName(PlannedSet.SIDE_BOTH), "both");
    return true;
}

(:test)
function trainingPlanKeepsUnknownValuesUnknownAndSkipsBrokenParts(logger as Logger) as Boolean {
    var plan = new TrainingPlan(PlayerRig.dayBody(true));
    var e = plan.exercises[4].sets[0];
    Test.assert(e.reps == null);
    Test.assert(e.loadG == null);
    var day = PlayerRig.dayBody(false);
    (day["items"] as Array).add({ "id" => "it_x", "c" => 99, "r" => 60, "rr" => null });      // catalog index out of range
    (day["items"] as Array).add("not an item");
    (day["cat"] as Array).add({ "id" => "ex_f", "n" => "Zu viele", "g" => 1000, "l" => { "b" => "total" }, "s" => [[50, 5, 1000], "x", [0, 5, 1000], [2]] });
    (day["items"] as Array).add({ "id" => "it_f", "c" => 4, "r" => 60, "rr" => null });
    var broken = new TrainingPlan(day);
    Expect.equal(broken.exerciseCount(), 5);
    Expect.equal(broken.exercises[4].sets.size(), 30);   // capped, malformed runs ignored
    return true;
}

(:test)
function trainingBeginsWithStartOnThePreviewAndNotBefore(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    // looked at: nothing on the watch but the connection, also after a restart
    Test.assert(rig.session.isDraft());
    Expect.equal(rig.store.values.size(), 1);
    Test.assert(rig.journal.activeId() == null && rig.restart() == null);
    rig.clock.now += 300;
    rig.toFirstSet();
    Test.assert(!rig.session.isDraft());
    Expect.equal(rig.session.elapsedSeconds(), 0);   // the time on the preview is no training time
    Expect.equal(rig.journal.activeId(), rig.session.uuid);
    Test.assert(Uuid.isV4(rig.session.uuid));
    var head = rig.journal.readHead(rig.session.uuid) as Dictionary;
    Expect.field(head, "st", TrainingSession.STATE_SET);
    Expect.equal(head["nm"] as String, "Oberkörper A");
    Expect.field(head, "n", 0);
    Test.assert(rig.journal.readPlan(rig.session.uuid) != null);
    Expect.equal(rig.store.values.size(), 5);   // connection, account stamp, active, head, plan copy
    Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    Expect.equal(rig.session.exercise().name, "Bankdrücken");
    return true;
}

(:test)
function trainingSetConfirmationIsJournaledBeforeTheStateChanges(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    rig.clock.now += 40;
    Test.assert(rig.session.confirmSet());
    // the event is in the journal and the head already counts it
    var events = rig.journal.events(rig.session.uuid);
    Expect.equal(events.size(), 1);
    var event = events[0];
    Expect.field(event, "k", Journal.EVENT_SET);
    Expect.field(event, "e", 0);
    Expect.field(event, "s", 0);
    Expect.field(event, "r", 8);
    Expect.field(event, "g", 60000);
    Expect.field(event, "d", PlannedSet.SIDE_BOTH);
    Expect.equal((event["b"] as Number) - (event["a"] as Number), 40);
    Expect.field((rig.journal.readHead(rig.session.uuid) as Dictionary), "n", 1);
    Expect.equal(rig.session.state, TrainingSession.STATE_REST);
    Expect.equal(rig.session.restRemaining(), 120);
    Expect.equal(rig.session.setsDone(), 1);
    return true;
}

(:test)
function trainingRestRunsOnTimestampsAndSignals(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.session.confirmSet();
    rig.clock.now += 100;
    Expect.equal(rig.session.restRemaining(), 20);
    Test.assert(!rig.session.tick());
    Expect.equal(rig.signals.warnings, 0);
    rig.clock.now += 10;                               // 10 s left
    Test.assert(!rig.session.tick());
    Test.assert(!rig.session.tick());
    Expect.equal(rig.signals.warnings, 1);             // once
    rig.clock.now += 10;                               // over
    Test.assert(rig.session.tick());
    Expect.equal(rig.signals.ends, 1);
    Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    Expect.equal(rig.session.setIdx, 1);
    return true;
}

(:test)
function trainingRestAfterAHangIsRightAndQuiet(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.session.confirmSet();
    rig.clock.now += 400;                              // the watch hung, no tick for a long time
    Expect.equal(rig.session.restRemaining(), -280);
    Test.assert(rig.session.tick());
    Expect.equal(rig.signals.ends, 0);                 // too long ago for a signal
    Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    // a hang of a few seconds still signals
    rig.session.confirmSet();
    rig.clock.now += 125;
    Test.assert(rig.session.tick());
    Expect.equal(rig.signals.ends, 1);
    return true;
}

(:test)
function trainingRestCanBeChangedByFifteenSecondsAndEndedEarly(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.session.confirmSet();
    rig.session.adjustRest(15);
    Expect.equal(rig.session.restRemaining(), 135);
    rig.session.adjustRest(-15);
    rig.session.adjustRest(-15);
    Expect.equal(rig.session.restRemaining(), 105);
    Expect.field((rig.journal.readHead(rig.session.uuid) as Dictionary), "rl", 105);   // kept for a restart
    rig.session.adjustRest(-120);                      // below zero: the rest is over
    Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    rig.session.confirmSet();
    rig.session.adjustRest(2000);                      // capped
    Expect.equal(rig.session.restRemaining(), 900);
    rig.session.endRest();                             // START ends it early
    Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    Expect.equal(rig.session.setIdx, 2);
    return true;
}

(:test)
function trainingRestWarnsAgainWhenItIsMadeLonger(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.session.confirmSet();
    rig.clock.now += 112;
    rig.session.tick();
    Expect.equal(rig.signals.warnings, 1);
    rig.session.adjustRest(15);                        // 23 s left again
    rig.clock.now += 14;
    rig.session.tick();
    Expect.equal(rig.signals.warnings, 2);
    return true;
}

(:test)
function trainingGoesThroughTheDayAndEndsAfterTheLastSet(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    for (var i = 0; i < 3; i++) {                      // exercise A: three sets
        rig.setAndRest();
    }
    // after the last set of A: the rest, then the preview of B (C has no sets and is passed over)
    Expect.equal(rig.session.state, TrainingSession.STATE_PREVIEW);
    Expect.equal(rig.session.exercise().name, "Bizeps einarmig");
    rig.session.confirmPreview();
    var set = rig.session.currentSet() as PlannedSet;
    Expect.equal(set.side, PlannedSet.SIDE_LEFT);
    rig.setAndRest();
    Expect.equal((rig.session.currentSet() as PlannedSet).side, PlannedSet.SIDE_RIGHT);
    rig.session.confirmSet();                           // last set of B: rest, then D (C skipped)
    Expect.equal(rig.session.state, TrainingSession.STATE_REST);
    Expect.equal(rig.session.nextExerciseIndex(), 3);
    rig.session.endRest();
    Expect.equal(rig.session.exercise().name, "Klimmzüge");
    rig.session.confirmPreview();
    rig.session.confirmSet();                           // the last set of the day: no rest
    Expect.equal(rig.session.state, TrainingSession.STATE_FINISHED);
    Test.assert(rig.session.isFinished());
    Expect.equal(rig.session.setsDone(), 6);
    // journal: 6 sets and the skipped exercise C in between
    var events = rig.journal.events(rig.session.uuid);
    Expect.equal(events.size(), 7);
    var skips = 0;
    for (var i = 0; i < events.size(); i++) {
        if ((events[i]["k"] as Number) == Journal.EVENT_SKIP) {
            skips++;
            Expect.field(events[i], "e", 2);
        }
    }
    Expect.equal(skips, 1);
    return true;
}

(:test)
function trainingRepsThatAreUnknownCannotBeConfirmed(logger as Logger) as Boolean {
    var rig = new PlayerRig(true);
    rig.toFirstSet();
    for (var i = 0; i < 3; i++) {
        rig.setAndRest();
    }
    rig.session.confirmPreview();
    rig.setAndRest();
    rig.setAndRest();                                   // B done; D follows
    rig.session.confirmPreview();
    rig.session.confirmSet();                           // D, rest 0: straight on to E
    Expect.equal(rig.session.exercise().name, "Neue Übung");
    rig.session.confirmPreview();
    var before = rig.journal.events(rig.session.uuid).size();
    Test.assert(!rig.session.confirmSet());             // reps unknown: nothing is invented
    Expect.equal(rig.journal.events(rig.session.uuid).size(), before);
    Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    return true;
}

(:test)
function trainingUnknownWeightIsSavedAsUnknownNotZero(logger as Logger) as Boolean {
    var day = PlayerRig.dayBody(false);
    PlayerRig.change(day, "cat", 0, "s", [[1, 5, null]]);
    var rig = new PlayerRig(false);
    rig.session = TrainingSession.start(day, rig.journal, rig.clock, rig.signals);
    rig.toFirstSet();
    Test.assert(rig.session.confirmSet());
    var last = rig.journal.events(rig.session.uuid)[0];
    Test.assert(!last.hasKey("g"));                      // unknown stays unknown, never 0
    Expect.field(last, "r", 5);
    return true;
}

(:test)
function trainingSurvivesACrashAfterASetConfirmation(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.clock.now += 30;
    rig.session.confirmSet();
    rig.session.endRest();
    rig.clock.now += 20;
    rig.session.confirmSet();                           // set 2 confirmed, then the app dies
    var resumed = rig.restart() as TrainingSession;
    Expect.equal(resumed.setsDone(), 2);
    Expect.equal(resumed.state, TrainingSession.STATE_REST);
    Expect.equal(resumed.exIdx, 0);
    Expect.equal(resumed.setIdx, 1);
    Expect.equal(resumed.restRemaining(), 120);
    rig.clock.now += 30;
    Expect.equal(resumed.restRemaining(), 90);          // the rest kept running by the clock
    return true;
}

(:test)
function trainingCrashBetweenEventAndHeadTakesTheEventOver(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    // the event of set 1 is written, the head is not updated yet
    rig.journal.appendEvent(rig.session.uuid, 0, {
        "k" => Journal.EVENT_SET, "e" => 0, "s" => 0, "r" => 8, "g" => 60000, "d" => 0,
        "a" => rig.clock.now - 20, "b" => rig.clock.now
    });
    Expect.field((rig.journal.readHead(rig.session.uuid) as Dictionary), "n", 0);
    var resumed = rig.restart() as TrainingSession;
    Expect.equal(resumed.setsDone(), 1);
    Expect.equal(resumed.state, TrainingSession.STATE_REST);
    Expect.field((rig.journal.readHead(rig.session.uuid) as Dictionary), "n", 1);
    return true;
}

(:test)
function trainingIgnoresAnEventThatWasWrittenOnlyInPart(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.session.confirmSet();
    var torn = rig.store.values[StoreKeys.sessionEvent(rig.session.uuid, 0)] as Dictionary;
    torn["r"] = 9;                                      // content no longer matches its checksum
    Expect.equal(rig.journal.events(rig.session.uuid).size(), 0);
    var resumed = rig.restart() as TrainingSession;
    Expect.equal(resumed.setsDone(), 0);                // reading goes on with what is intact
    Test.assert(rig.journal.activeId() != null);
    return true;
}

(:test)
function trainingUnreadableWorkoutIsRemovedAndDoesNotBlock(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.store.setValue(StoreKeys.sessionHead(rig.session.uuid), "broken");
    Test.assert(rig.restart() == null);
    Test.assert(rig.journal.activeId() == null);
    Expect.equal(rig.store.values.size(), 1);   // only the connection is left
    // missing plan copy
    var other = new PlayerRig(false);
    other.toFirstSet();
    other.store.deleteValue(StoreKeys.sessionPlan(other.session.uuid));
    Test.assert(other.restart() == null);
    Test.assert(other.journal.activeId() == null);
    // a head that points outside the plan
    var third = new PlayerRig(false);
    third.toFirstSet();
    var head = third.journal.readHead(third.session.uuid) as Dictionary;
    head["ex"] = 9;
    third.journal.saveHead(third.session.uuid, head);
    Test.assert(third.restart() == null);
    return true;
}

(:test)
function trainingWithoutAWorkoutHasNothingToResume(logger as Logger) as Boolean {
    var store = TestAccount.store();
    var journal = new Journal(store);
    Test.assert(TrainingSession.resume(journal, new FakeClock(), new RecordingSignals()) == null);
    store.setValue(StoreKeys.ACTIVE_SESSION, "not-a-uuid");
    Test.assert(journal.activeId() == null);
    return true;
}

(:test)
function trainingResumeStartsTheRunningSetOver(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.clock.now += 600;                               // the set was open for a long time, then the app died
    var resumed = rig.restart() as TrainingSession;
    Expect.equal(resumed.state, TrainingSession.STATE_SET);
    rig.clock.now += 25;
    resumed.confirmSet();
    var event = rig.journal.events(resumed.uuid)[0];
    Expect.equal((event["b"] as Number) - (event["a"] as Number), 25);   // time counted from the restart
    return true;
}

(:test)
function trainingRestEndedWhileTheAppWasClosedGoesOn(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.session.confirmSet();
    rig.clock.now += 500;
    var resumed = rig.restart() as TrainingSession;
    Expect.equal(resumed.state, TrainingSession.STATE_SET);
    Expect.equal(resumed.setIdx, 1);
    Expect.equal(rig.signals.ends, 0);
    return true;
}

(:test)
function trainingPauseFreezesTheRestAndContinues(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.session.confirmSet();
    rig.clock.now += 30;
    rig.session.pause();
    Test.assert(rig.session.paused);
    rig.clock.now += 3000;
    Expect.equal(rig.session.restRemaining(), 90);       // stands still
    Test.assert(!rig.session.tick());
    var resumed = rig.restart() as TrainingSession;      // continue from the start screen
    Test.assert(!resumed.paused);
    Expect.equal(resumed.restRemaining(), 90);
    rig.clock.now += 10;
    Expect.equal(resumed.restRemaining(), 80);
    return true;
}

(:test)
function trainingPausedWorkoutCannotBeConfirmed(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.session.pause();
    Test.assert(!rig.session.confirmSet());
    Expect.equal(rig.journal.events(rig.session.uuid).size(), 0);
    Test.assert(rig.session.state == TrainingSession.STATE_SET);
    return true;
}

(:test)
function trainingResumeWorksWithoutThePlanCache(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    var cache = new PlanCache(rig.store);
    cache.clear();                                       // the plan on the watch is gone (new plan, sign-out)
    var resumed = rig.restart() as TrainingSession;
    Expect.equal(resumed.exercise().name, "Bankdrücken");  // the workout runs on its own copy (PRD P-05)
    return true;
}

(:test)
function trainingFinishedWorkoutStaysInTheJournalUntilItIsSent(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    for (var i = 0; i < 3; i++) { rig.setAndRest(); }
    rig.session.confirmPreview();
    rig.setAndRest();
    rig.session.confirmSet();
    rig.session.endRest();
    rig.session.confirmPreview();
    rig.session.confirmSet();
    Test.assert(rig.session.isFinished());
    var resumed = rig.restart() as TrainingSession;
    Test.assert(resumed.isFinished());
    Expect.equal(resumed.setsDone(), 6);
    return true;
}

(:test)
function journalChecksumCatchesChangedFieldsAndStopsAtTheFirstDamage(logger as Logger) as Boolean {
    var store = TestAccount.store();
    var journal = new Journal(store);
    var id = Uuid.v4();
    for (var i = 0; i < 3; i++) {
        journal.appendEvent(id, i, { "k" => Journal.EVENT_SET, "e" => 0, "s" => i, "r" => 8, "g" => 60000, "d" => 0, "a" => 1000 + i, "b" => 1010 + i });
    }
    Expect.equal(journal.events(id).size(), 3);
    var hit = store.values[StoreKeys.sessionEvent(id, 1)] as Dictionary;
    hit["g"] = 70000;
    Expect.equal(journal.events(id).size(), 1);          // stops at the damaged one, ignores what follows
    // a gap ends the list too
    store.deleteValue(StoreKeys.sessionEvent(id, 0));
    Expect.equal(journal.events(id).size(), 0);
    return true;
}

(:test)
function journalDiscardRemovesEverythingOfAWorkout(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.setAndRest();
    rig.setAndRest();
    Test.assert(rig.store.values.size() > 4);
    rig.journal.discard(rig.session.uuid);
    Expect.equal(rig.store.values.size(), 1);   // only the connection is left
    Test.assert(rig.journal.activeId() == null);
    // another workout's marker is not touched
    var other = new PlayerRig(false);
    other.toFirstSet();
    other.journal.discard(Uuid.v4());
    Test.assert(other.journal.activeId() != null);
    return true;
}

(:test)
function journalEventsStayBelow100BytesOfFields(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.session.confirmSet();
    var event = rig.journal.events(rig.session.uuid)[0];
    Expect.equal(event.size(), 10);                      // k e s r g d a b n c
    return true;
}

(:test)
function trainingTextWritesWeightsAsTheServerSentThem(logger as Logger) as Boolean {
    Expect.equal(TrainingText.kg(60000, "."), "60");
    Expect.equal(TrainingText.kg(62500, "."), "62.5");
    Expect.equal(TrainingText.kg(62500, ","), "62,5");
    Expect.equal(TrainingText.kg(1250, ","), "1,25");
    Expect.equal(TrainingText.kg(100, "."), "0.1");
    Expect.equal(TrainingText.kg(0, "."), "0");
    Expect.equal(TrainingText.kg(2005, "."), "2.005");
    var sep = TrainingText.separator();
    Test.assert(sep.equals(",") || sep.equals("."));
    Expect.equal(TrainingText.clock(125), "2:05");
    Expect.equal(TrainingText.clock(-4), "0:00");
    var set = new PlannedSet(8, 60000, PlannedSet.SIDE_BOTH);
    Expect.equal(TrainingText.repsAndLoad(set), "60 kg × 8");
    Expect.equal(TrainingText.repsAndLoad(new PlannedSet(8, null, PlannedSet.SIDE_BOTH)), "8 " + TrainingText.text(Rez.Strings.TrRepsUnit));
    Expect.equal(TrainingText.repsAndLoad(new PlannedSet(null, 60000, PlannedSet.SIDE_BOTH)), "60 kg × ?");
    Test.assert(TrainingText.sideText(PlannedSet.SIDE_BOTH) == null);
    Test.assert(TrainingText.sideText(PlannedSet.SIDE_LEFT) != null);
    return true;
}

(:test)
function trainingScreensShowWhatTheWorkoutNeeds(logger as Logger) as Boolean {
    var dc = PairingScreens.deviceDc();
    var rig = new PlayerRig(true);
    var preview = PlanScreens.joined(TrainingScreen.lines(dc, rig.session, null, null));
    Test.assertMessage(preview.find("Bankdrücken") != null, preview);
    Test.assertMessage(preview.find("3") != null, preview);
    Test.assertMessage(preview.find("Heute +2,5 kg") != null, preview);    // the server's hint, unchanged
    rig.toFirstSet();
    var set = FaceText.joined(SetScreen.face(rig.session));
    Test.assertMessage(set.find("|60|kg|8|Wdh.|") != null || set.find("|60|kg|8|reps|") != null, set);    // the weight is the main number
    var notes = PlanScreens.joined(HintsScreen.lines(rig.session.exercise()));
    Test.assertMessage(notes.find("Letztes Mal 8 · 8 · 7") != null, notes);    // the server's text
    rig.session.confirmSet();
    var rest = FaceText.joined(RestScreen.face(rig.session, 90));
    Test.assertMessage(rest.find("2:00") != null, rest);
    Test.assertMessage(rest.find("90") != null, rest);                          // the heart rate without another key
    var noPulse = FaceText.joined(RestScreen.face(rig.session, null));
    Test.assertMessage(noPulse.find("--") == null && noPulse.find("|0|") == null, noPulse);
    return true;
}

(:test)
function trainingScreensShowSidesAndOpenValues(logger as Logger) as Boolean {
    var rig = new PlayerRig(true);
    rig.toFirstSet();
    for (var i = 0; i < 3; i++) { rig.setAndRest(); }
    rig.session.confirmPreview();
    var left = FaceText.joined(SetScreen.face(rig.session));
    Test.assertMessage(left.find(TrainingText.text(Rez.Strings.TrLeft)) != null, left);
    rig.setAndRest();
    var right = FaceText.joined(SetScreen.face(rig.session));
    Test.assertMessage(right.find(TrainingText.text(Rez.Strings.TrRight)) != null, right);
    rig.setAndRest();
    rig.session.confirmPreview();
    rig.session.confirmSet();
    rig.session.confirmPreview();
    var open = FaceText.joined(SetScreen.face(rig.session));
    Test.assertMessage(open.find(TrainingText.text(Rez.Strings.EditRepsPick)) != null, open);
    return true;
}

(:test)
function trainingViewDrawsEveryState(logger as Logger) as Boolean {
    var dc = PairingScreens.deviceDc();
    var rig = new PlayerRig(false);
    PairingLayout.draw(dc, TrainingScreen.lines(dc, rig.session, null, null));    // preview
    rig.toFirstSet();
    Instrument.draw(dc, TrainingScreen.face(rig.session, 140));                // set
    rig.session.confirmSet();
    Instrument.draw(dc, TrainingScreen.face(rig.session, null));               // rest
    rig.clock.now += 112;
    Instrument.draw(dc, TrainingScreen.face(rig.session, 99));                 // rest, warning colour
    var long = PlayerRig.dayBody(false);
    PlayerRig.change(long, "cat", 0, "n", "Kurzhantel-Schrägbankdrücken eng mit Pause unten");
    var rig2 = new PlayerRig(false);
    rig2.session = TrainingSession.start(long, rig2.journal, rig2.clock, rig2.signals);
    rig2.session.confirmPreview();
    Instrument.draw(dc, TrainingScreen.face(rig2.session, null));              // long name
    var done = new PlayerRig(false);
    done.toFirstSet();
    for (var i = 0; i < 3; i++) { done.setAndRest(); }
    done.session.confirmPreview();
    done.setAndRest();
    done.session.confirmSet();
    done.session.endRest();
    done.session.confirmPreview();
    done.session.confirmSet();
    PairingLayout.draw(dc, TrainingScreen.lines(dc, done.session, null, null));  // finished
    return true;
}

(:test)
function trainingDelegateFollowsTheKeys(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    var delegate = new TrainingDelegate(rig.session, rig.sender);
    Test.assert(delegate.pressStart());                    // preview -> set
    Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    Test.assert(delegate.pressStart());                    // set -> rest
    Expect.equal(rig.session.state, TrainingSession.STATE_REST);
    Test.assert(delegate.pressUp());              // UP: +15 s
    Expect.equal(rig.session.restRemaining(), 135);
    Test.assert(delegate.pressDown());                  // DOWN: -15 s
    Expect.equal(rig.session.restRemaining(), 120);
    Test.assert(delegate.pressStart());                    // START ends the rest
    Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    Test.assert(delegate.pressDown());                  // DOWN on a set: one repetition less
    Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    Expect.equal((rig.session.currentSet() as PlannedSet).reps, 7);
    Test.assert(delegate.pressUp());
    Expect.equal((rig.session.currentSet() as PlannedSet).reps, 8);
    Test.assert(delegate.onMenu());
    Expect.equal(rig.journal.events(rig.session.uuid).size(), 1);   // only the one set confirmed with START
    return true;
}

(:test)
function trainingLauncherStartsContinuesAndNeverDuplicates(logger as Logger) as Boolean {
    var store = TestAccount.store();
    var journal = new Journal(store);
    var launcher = new TestLauncher(journal, new FakeClock(), new RecordingSignals(), PlayerRig.senderFor(store, new FakeClock()));
    Test.assert(launcher.activeName() == null);
    Test.assert(!launcher.begin(null));                  // nothing to start or continue
    Test.assert(launcher.begin(PlayerRig.dayBody(false)));
    Expect.equal(launcher.shown.size(), 1);
    Test.assert(launcher.activeName() == null);          // only the preview is open
    launcher.shown[0].confirmPreview();
    Expect.equal(launcher.activeName(), "Oberkörper A");
    // the app starts again: the workout in progress is continued, another day does not start a second one
    var again = new TestLauncher(journal, new FakeClock(), new RecordingSignals(), PlayerRig.senderFor(store, new FakeClock()));
    var other = PlayerRig.dayBody(false);
    other["id"] = "d2";
    other["n"] = "Beine";
    Test.assert(again.begin(other));
    Expect.equal(again.shown[0].uuid, launcher.shown[0].uuid);
    Expect.equal(again.shown[0].dayName(), "Oberkörper A");
    return true;
}

(:test)
function homeShowsARunThatWasCutOff(logger as Logger) as Boolean {
    var rig = new RunRig();
    rig.home.journal = new RunSim(null, 0, false).parts.journal;
    var card = HomeCards.card(rig.plan.sync, rig.home, new SessionPicker(), 0, 0, 0);
    var texts = HomeCards.joined(card);
    Test.assert(card.startMark);
    Test.assertMessage(texts.find(HomeScreen.text(Rez.Strings.HomeRunResume)) != null, texts);
    Expect.equal(card.bottom, HomeScreen.text(Rez.Strings.EditNextHint));
    return true;
}

(:test)
function signalsReadTheSwitchesAndDefaultToOn(logger as Logger) as Boolean {
    var store = TestAccount.store();
    var signals = new Signals(store);
    signals.warn();                                      // nothing stored: on, does not fail
    signals.restOver();
    store.setValue(StoreKeys.SETTINGS, { "vib" => false, "tone" => false, "warn" => false });
    signals.warn();
    signals.restOver();
    new Signals(null).warn();
    return true;
}

// ---- hold exercises and the effort of the workout (W5-04) ----

// A day with a hold: A Plank (hs 30, two sets, rest 60 s, weight 0) and B Bankdrücken (one set 8 x 60 kg, rest 0).
// withHs false is the same day as an older server sends it: the seconds are the repetitions, no "hs".
(:test)
class HoldRig {
    var store as MemoryStore;
    var journal as Journal;
    var clock as FakeClock;
    var signals as RecordingSignals;
    var session as TrainingSession;

    function initialize(withHs as Boolean) {
        KeyTestRig.offUnlessSet();
        store = TestAccount.store();
        journal = new Journal(store);
        clock = new FakeClock();
        signals = new RecordingSignals();
        session = TrainingSession.start(HoldRig.day(withHs), journal, clock, signals);
        session.attachRecorder(new Recorder("u_hold", new FakeBackend()));
    }

    static function day(withHs as Boolean) as Dictionary {
        var cat = [
            { "id" => "ex_plank", "n" => "Unterarmstütz", "g" => 1000, "l" => { "b" => "total" }, "s" => [[2, 30, 0]] },
            { "id" => "ex_a", "n" => "Bankdrücken", "g" => 2500, "l" => { "b" => "total" }, "s" => [[1, 8, 60000]] }
        ] as Array;
        var plank = { "id" => "it_plank", "c" => 0, "r" => 60, "rr" => null };
        if (withHs) {
            plank["hs"] = 30;
        }
        var items = [plank, { "id" => "it_a", "c" => 1, "r" => 0, "rr" => null }] as Array;
        return { "api_version" => 1, "min_app_version" => "1.0.0", "p" => "plv_1", "id" => "d1", "n" => "Rumpf", "cat" => cat, "items" => items };
    }

    function go(seconds as Number) as Void {
        for (var i = 0; i < seconds; i++) {
            clock.now++;
            session.tick();
        }
    }

    function restart() as TrainingSession or Null {
        return TrainingSession.resume(journal, clock, signals);
    }

    // Both exercises to the end: the hold twice (kept until the countdown ends), then the bench press.
    function finish() as Void {
        session.confirmPreview();
        for (var s = 0; s < 2; s++) {
            session.startHold();
            go(30);
            session.endRest();
        }
        session.confirmPreview();
        session.confirmSet();
    }
}

(:test)
function aHoldCountsDownAndEndsWithTheSecondsHeld(logger as Logger) as Boolean {
    var rig = new HoldRig(true);
    var s = rig.session;
    Test.assert(s.exercise().isHold());
    Expect.equal(s.exercise().holdSeconds, 30);
    s.confirmPreview();
    Test.assert(s.isHoldSet());
    Expect.equal(s.holdTarget(), 30);
    Test.assert(!s.holdRunning());
    rig.go(7);                                   // the set is on screen, the user is not holding yet
    var startedAt = rig.clock.now;
    Test.assert(s.startHold());
    Test.assert(s.holdRunning());
    Expect.equal(s.holdRemaining(), 30);
    rig.go(10);
    Expect.equal(s.holdRemaining(), 20);
    Test.assert(s.holdRunning());
    Expect.equal(s.setsDone(), 0);
    rig.go(20);                                  // the countdown ends by itself and confirms the set
    Expect.equal(s.setsDone(), 1);
    Expect.equal(rig.signals.ends, 1);
    Expect.equal(s.state, TrainingSession.STATE_REST);
    var set = s.doneSets()[0];
    Expect.field(set, "h", 30);
    Expect.field(set, "a", startedAt);           // t0 is START, not the second the set appeared
    Expect.field(set, "b", startedAt + 30);
    Expect.field(set, "d", PlannedSet.SIDE_BOTH);   // "d" of an event stays the side: the held seconds are "h"
    return true;
}

(:test)
function theUploadSendsTheHeldSecondsAsDAndNoRepetitions(logger as Logger) as Boolean {
    var rig = new HoldRig(true);
    rig.finish();
    Test.assert(rig.session.isFinished());
    var body = WorkoutUpload.build(rig.session, rig.clock.now);
    var exercises = body["exercises"] as Array;
    var plank = (exercises[0] as Dictionary)["sets"] as Array;
    Expect.equal(plank.size(), 2);
    Expect.field(plank[0] as Dictionary, "d", 30);
    Expect.field(plank[0] as Dictionary, "reps", 0);
    Test.assert((plank[0] as Dictionary)["t1"] as Number - (plank[0] as Dictionary)["t0"] as Number == 30);
    var bench = ((exercises[1] as Dictionary)["sets"] as Array)[0] as Dictionary;
    Test.assert(!bench.hasKey("d"));            // a normal set has no "d"
    Expect.field(bench, "reps", 8);
    Test.assert(!body.hasKey("srpe"));
    return true;
}

(:test)
function stoppingAHoldEarlySavesTheSecondsHeld(logger as Logger) as Boolean {
    var rig = new HoldRig(true);
    var s = rig.session;
    s.confirmPreview();
    s.startHold();
    rig.go(12);
    Test.assert(s.stopHold());                   // START during the hold
    Expect.equal(s.setsDone(), 1);
    Expect.field(s.doneSets()[0], "h", 12);
    Expect.equal(rig.signals.ends, 0);           // no end signal: the user ended it
    // ending the whole workout during the second hold keeps the seconds held so far
    s.endRest();
    s.startHold();
    rig.go(5);
    Test.assert(s.finishEarly());
    Test.assert(s.isFinished());
    Expect.equal(s.setsDone(), 2);
    Expect.field(s.doneSets()[1], "h", 5);
    Expect.equal(s.doneSets()[1]["a"] as Number + 5, s.doneSets()[1]["b"] as Number);
    return true;
}

(:test)
function aHoldPressedAndStoppedInTheSameSecondSavesNothing(logger as Logger) as Boolean {
    var rig = new HoldRig(true);
    rig.session.confirmPreview();
    rig.session.startHold();
    Test.assert(rig.session.stopHold());
    Expect.equal(rig.session.setsDone(), 0);
    Test.assert(!rig.session.holdRunning());
    return true;
}

(:test)
function pausingDoesNotStretchT0OfAHold(logger as Logger) as Boolean {
    var rig = new HoldRig(true);
    var s = rig.session;
    s.confirmPreview();
    s.startHold();
    rig.go(10);
    s.pause();
    Test.assert(!s.holdRunning());               // the hold did not wait: it starts over
    rig.go(600);                                 // ten minutes away
    s.continueWorkout();
    Test.assert(!s.holdRunning());
    Expect.equal(s.holdElapsed(), 0);
    var again = rig.clock.now;
    s.startHold();
    rig.go(30);
    Expect.field(s.doneSets()[0], "a", again);   // t0 is the second of the new START
    Expect.field(s.doneSets()[0], "h", 30);
    return true;
}

(:test)
function aRunningHoldStartsOverAfterACrashAndCountedSetsStay(logger as Logger) as Boolean {
    var rig = new HoldRig(true);
    var s = rig.session;
    s.confirmPreview();
    s.startHold();
    rig.go(30);                                  // set 1 is held
    s.endRest();
    s.startHold();
    rig.go(8);                                   // the app dies in the middle of the second hold
    var back = rig.restart();
    Test.assert(back != null);
    var again = back as TrainingSession;
    Expect.equal(again.state, TrainingSession.STATE_SET);
    Expect.equal(again.setIdx, 1);
    Test.assert(!again.holdRunning());
    Expect.equal(again.setsDone(), 1);
    Expect.field(again.doneSets()[0], "h", 30);  // the held seconds are in the journal
    return true;
}

(:test)
function anOlderPlanWithoutHsRunsAsBefore(logger as Logger) as Boolean {
    var rig = new HoldRig(false);
    var s = rig.session;
    Test.assert(!s.exercise().isHold());
    Test.assert(s.exercise().holdSeconds == null);
    Expect.equal(s.exercise().sets[0].reps, 30);   // the seconds are the repetitions
    s.confirmPreview();
    Test.assert(!s.isHoldSet());
    Test.assert(!s.startHold());                 // nothing counts down
    Test.assert(s.confirmSet());                 // START confirms as always
    var set = s.doneSets()[0];
    Test.assert(!set.hasKey("h"));
    Expect.field(set, "r", 30);
    s.endRest();
    s.confirmSet();
    s.endRest();
    s.confirmPreview();
    s.confirmSet();
    var body = WorkoutUpload.build(s, rig.clock.now);
    var sets = ((body["exercises"] as Array)[0] as Dictionary)["sets"] as Array;
    Test.assert(!(sets[0] as Dictionary).hasKey("d"));
    Expect.field(sets[0] as Dictionary, "reps", 30);
    Test.assert(!body.hasKey("srpe"));
    return true;
}

(:test)
function theEffortIsAskedOnceAndIsOptional(logger as Logger) as Boolean {
    var rig = new HoldRig(true);
    rig.finish();
    var s = rig.session;
    Test.assert(s.needsEffort());
    Test.assert(s.effort() == null);
    s.answerEffort(7);
    Test.assert(!s.needsEffort());
    Expect.equal(s.effort(), 7);
    s.answerEffort(2);                           // answered once: a second answer is ignored
    Expect.equal(s.effort(), 7);
    var body = WorkoutUpload.build(s, rig.clock.now);
    Expect.field(body, "srpe", 7);
    // 0 is an answer too
    var zero = new HoldRig(true);
    zero.finish();
    zero.session.answerEffort(0);
    Expect.field(WorkoutUpload.build(zero.session, zero.clock.now), "srpe", 0);
    // skipped: asked, but nothing is sent
    var skipped = new HoldRig(true);
    skipped.finish();
    skipped.session.answerEffort(null);
    Test.assert(!skipped.session.needsEffort());
    Test.assert(skipped.session.effort() == null);
    Test.assert(!WorkoutUpload.build(skipped.session, skipped.clock.now).hasKey("srpe"));
    // an answer outside 0..10 counts as skipped
    var wild = new HoldRig(true);
    wild.finish();
    wild.session.answerEffort(11);
    Test.assert(wild.session.effort() == null);
    return true;
}

(:test)
function noEffortIsAskedForAWorkoutWithoutSets(logger as Logger) as Boolean {
    var rig = new HoldRig(true);
    rig.session.finishEarly();
    Test.assert(rig.session.isFinished());
    Test.assert(!rig.session.needsEffort());
    return true;
}

(:test)
function theEffortAndTheHeldSecondsSurviveACrashAtTheSummary(logger as Logger) as Boolean {
    var rig = new HoldRig(true);
    rig.finish();
    rig.session.answerEffort(8);
    var back = rig.restart();
    Test.assert(back != null);
    var again = back as TrainingSession;
    Test.assert(again.isFinished());
    Expect.equal(again.effort(), 8);
    Test.assert(!again.needsEffort());
    var body = WorkoutUpload.build(again, rig.clock.now);
    Expect.field(body, "srpe", 8);
    var plank = ((body["exercises"] as Array)[0] as Dictionary)["sets"] as Array;
    Expect.field(plank[1] as Dictionary, "d", 30);
    return true;
}

(:test)
function aCorrectedHoldSendsTheCorrectedSeconds(logger as Logger) as Boolean {
    var rig = new HoldRig(true);
    var s = rig.session;
    s.confirmPreview();
    s.startHold();
    rig.go(30);
    Test.assert(s.editSet(0, 25, 0, false));     // the set list: 25 s instead of 30 (reps and seconds are one number)
    Expect.field(s.doneSets()[0], "h", 25);
    s.endRest();
    s.startHold();
    rig.go(30);
    s.confirmPreview();
    s.confirmSet();
    var plank = ((WorkoutUpload.build(s, rig.clock.now)["exercises"] as Array)[0] as Dictionary)["sets"] as Array;
    Expect.field(plank[0] as Dictionary, "d", 25);
    return true;
}

// A journal of an unfinished workout as the version before W5-04 wrote it (no "h", no "hr", checksum of nine keys):
// the new app reads it, continues it and uploads it as before.
(:test)
function aJournalOfAnOlderVersionIsReadAndContinued(logger as Logger) as Boolean {
    var store = TestAccount.store();
    var journal = new Journal(store);
    var clock = new FakeClock();
    var day = PlayerRig.dayBody(false);
    var uuid = Uuid.v4();
    var now = clock.now;
    var head = { "v" => 1, "d" => "d1", "p" => "plv_1", "nm" => "Oberkörper A", "a" => now, "o" => 0, "n" => 2,
                 "st" => TrainingSession.STATE_REST, "ex" => 0, "s" => 0, "t" => now + 60, "rl" => 120, "pz" => 0, "rm" => 0 };
    journal.begin(uuid, head, day, [] as Array<Dictionary>);
    var keys = ["k", "e", "s", "r", "g", "d", "a", "b", "n"];
    var writes = [
        { "k" => Journal.EVENT_SET, "e" => 0, "s" => 0, "r" => 8, "g" => 60000, "d" => 0, "a" => now, "b" => now + 60 },
        { "k" => Journal.EVENT_ADJUST, "e" => 0, "s" => 1, "r" => 9, "g" => 60000, "d" => 0, "a" => now + 61, "b" => now + 61 }
    ];
    for (var n = 0; n < writes.size(); n++) {
        var event = writes[n];
        event["n"] = n;
        var acc = 7;                             // the checksum of the old version, written out here on purpose
        for (var i = 0; i < keys.size(); i++) {
            var value = event[keys[i]];
            var v = value instanceof Number ? (value as Number) : -1;
            acc = (acc * 31 + (v % 65521) + 65521 + i) % 65521;
        }
        event["c"] = acc;
        store.setValue(StoreKeys.sessionEvent(uuid, n), event as Application.Storage.ValueType);
    }
    var back = TrainingSession.resume(journal, clock, new RecordingSignals());
    Test.assert(back != null);
    var s = back as TrainingSession;
    Expect.equal(s.events.size(), 2);
    Expect.equal(s.setsDone(), 1);
    Expect.equal(s.exercise().sets[1].reps, 9);  // the adjust event was replayed
    Test.assert(!s.holdRunning());
    s.endRest();                                 // the rest after set 1 of A, which the old journal had confirmed
    s.confirmSet();                              // set 2 (planned 9 reps by the adjust event)
    s.endRest();
    s.confirmSet();                              // set 3
    s.endRest();
    s.confirmPreview();                          // B
    s.confirmSet();
    s.endRest();
    s.confirmSet();
    s.endRest();                                 // C has no sets, D follows
    s.confirmPreview();
    s.confirmSet();
    Test.assert(s.isFinished());
    var body = WorkoutUpload.build(s, clock.now);
    var sets = ((body["exercises"] as Array)[0] as Dictionary)["sets"] as Array;
    Test.assert(!(sets[0] as Dictionary).hasKey("d"));
    Expect.field(sets[0] as Dictionary, "reps", 8);
    Test.assert(!body.hasKey("srpe"));
    return true;
}

(:test)
function theChecksumOfAnEventWithHeldSecondsDiffersFromOneWithout(logger as Logger) as Boolean {
    var journal = new Journal(TestAccount.store());
    var plain = { "k" => 1, "e" => 0, "s" => 0, "r" => 30, "g" => 0, "d" => 0, "a" => 5, "b" => 35, "n" => 0 };
    var held = { "k" => 1, "e" => 0, "s" => 0, "r" => 30, "g" => 0, "d" => 0, "a" => 5, "b" => 35, "n" => 0, "h" => 30 };
    Test.assert(journal.checksum(plain) != journal.checksum(held));
    return true;
}

(:test)
function theSetScreenShowsTheHoldTargetAndThenTheCountdown(logger as Logger) as Boolean {
    var rig = new HoldRig(true);
    var s = rig.session;
    s.confirmPreview();
    var waiting = SetScreen.face(s);
    Expect.equal(waiting.right, "30");
    Expect.equal(waiting.rightUnit, WatchUi.loadResource(Rez.Strings.TrHoldUnit) as String);
    Test.assert(waiting.startMark);
    Test.assert(waiting.hero == null);
    s.startHold();
    rig.go(12);
    var running = SetScreen.face(s);
    Expect.equal(running.hero, "0:18");
    Expect.equal(running.sub, WatchUi.loadResource(Rez.Strings.TrHold) as String);
    Test.assert(running.ring == InstrumentFace.RING_TIME);
    Test.assert(running.startMark);                          // START ends it early, and the screen says so
    Expect.equal(running.bottom, StrengthKeys.hint(s, Rez.Strings.WordHoldEnd));
    rig.go(14);
    Expect.equal(SetScreen.face(s).hero, "0:04");   // the last seconds turn orange
    Expect.equal(SetScreen.face(s).heroColor, SetScreen.WARN);
    return true;
}

// The two strength uploads for the end-to-end check against the schema of the real server (scripts/run-e2e.sh prints
// them, the mock server takes them): as an older watch app built them (no d, no srpe) and the new one (a hold and srpe).
(:test)
function theStrengthUploadsAreWrittenOutForTheServerSchema(logger as Logger) as Boolean {
    var old = PlayerRig.saved();
    logger.debug("WORKPAYLOAD kraft-alt " + RunJson.write(WorkoutUpload.build(old.session, old.clock.nowSeconds())));
    var fresh = new HoldRig(true);
    fresh.finish();
    fresh.session.answerEffort(6);
    logger.debug("WORKPAYLOAD kraft-neu " + RunJson.write(WorkoutUpload.build(fresh.session, fresh.clock.now)));
    return true;
}

(:test)
function theRampComesBeforeTheFirstSetAndIsNeverASet(logger as Logger) as Boolean {
    var rig = PlayerRig.withRamp([[8, 30000], [3, 45000]]);
    var session = rig.session;
    session.confirmPreview();
    Expect.equal(session.state, TrainingSession.STATE_WARMUP);
    Expect.equal((session.warmupSet() as PlannedSet).loadG, 30000);
    var face = WarmupScreen.face(session);
    Expect.equal(face.left, "30");
    Expect.equal(face.right, "8");
    Expect.equal(face.segments, 2);
    Expect.equal(face.done, 0);
    Test.assert(!session.confirmSet());           // no way to save it as a set
    rig.clock.now += 60;
    session.nextWarmup();
    Expect.equal(session.warmupIndex(), 1);
    session.previousWarmup();
    Expect.equal(session.warmupIndex(), 0);
    session.nextWarmup();
    rig.clock.now += 60;
    session.nextWarmup();
    Expect.equal(session.state, TrainingSession.STATE_SET);
    Expect.equal(session.setIdx, 0);
    Expect.equal((session.currentSet() as PlannedSet).loadG, 60000);
    Expect.equal(session.setsDone(), 0);
    Expect.equal(session.events.size(), 0);
    // the first working set starts now, not when the ramp began
    var start = rig.clock.now;
    rig.clock.now += 30;
    session.confirmSet();
    Expect.field(session.doneSets()[0], "a", start);
    Expect.equal(session.setsDone(), 1);
    // the upload is the one of a day without a ramp: three sets of A, nothing of the ramp
    session.endRest();
    rig.setAndRest();
    rig.setAndRest();
    session.finishEarly();
    var body = RunJson.write(WorkoutUpload.build(session, rig.clock.now));
    Test.assertMessage(body.find("30000") == null && body.find("45000") == null, body);
    return true;
}

(:test)
function theRampIsSkippedWithOnePressAndSurvivesARestart(logger as Logger) as Boolean {
    var rig = PlayerRig.withRamp([[5, 30000], [3, 42500], [1, 50000]]);
    rig.session.confirmPreview();
    rig.session.nextWarmup();
    var again = rig.restart() as TrainingSession;
    Expect.equal(again.state, TrainingSession.STATE_WARMUP);
    Expect.equal(again.warmupIndex(), 1);
    again.pause();
    again.nextWarmup();                            // nothing moves in a pause
    again.continueWorkout();
    Expect.equal(again.warmupIndex(), 1);
    var delegate = new TrainingDelegate(again, rig.sender);
    delegate.pressStart();
    Expect.equal(again.warmupIndex(), 2);
    delegate.pressUp();
    Expect.equal(again.warmupIndex(), 1);
    delegate.pressDown();
    Expect.equal(again.state, TrainingSession.STATE_SET);
    var after = rig.restart() as TrainingSession;
    Expect.equal(after.state, TrainingSession.STATE_SET);
    // skipping the exercise from the ramp leaves nothing behind
    var other = PlayerRig.withRamp([[5, 30000]]);
    other.session.confirmPreview();
    Test.assert(other.session.skipExercise());
    Expect.equal(other.session.exIdx, 1);
    Expect.equal(other.session.state, TrainingSession.STATE_PREVIEW);
    return true;
}

(:test)
function aRampThatCannotBeReadIsLeftOut(logger as Logger) as Boolean {
    var broken = [[], "x", [[8]], [[8, null]], [[8, 30000], 5], [[1, 1], [1, 1], [1, 1], [1, 1], [1, 1], [1, 1]]] as Array;
    for (var i = 0; i < broken.size(); i++) {
        var rig = PlayerRig.withRamp(broken[i] as Object);
        rig.session.confirmPreview();
        Test.assertEqualMessage(rig.session.state, TrainingSession.STATE_SET, "broken ramp " + i);
    }
    return true;
}

(:test)
function aSwappedExerciseHasNoRampOfTheOldOne(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    PlayerRig.change(rig.day, "items", 0, "w", [[8, 30000]]);
    PlayerRig.change(rig.day, "items", 0, "a", [3]);
    rig.session = TrainingSession.start(rig.day, rig.journal, rig.clock, rig.signals);
    rig.session.confirmPreview();
    Expect.equal(rig.session.state, TrainingSession.STATE_WARMUP);
    Test.assert(rig.session.swapTo(3));
    Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    Expect.equal(rig.session.exercise().exerciseId, "ex_d");
    var again = rig.restart() as TrainingSession;
    Expect.equal(again.state, TrainingSession.STATE_SET);
    return true;
}

// ---- repetitions with UP and DOWN ----

(:test)
function theRepetitionsAreCorrectedWithTwoPressesAndSurviveARestart(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    var keys = new TrainingDelegate(rig.session, rig.sender);
    keys.pressDown();                                            // 8 -> 7
    Expect.equal(SetScreen.face(rig.session).right, "7");
    keys.pressStart();
    Expect.field(rig.session.doneSets()[0], "r", 7);
    Expect.field(rig.session.doneSets()[0], "g", 60000);
    Expect.equal(rig.session.exercise().sets[1].reps, 8);        // only this set
    rig.session.endRest();
    keys.pressUp();
    keys.pressUp();
    keys.pressUp();
    var before = rig.journal.events(rig.session.uuid).size();
    rig.clock.now += 2;
    rig.session.tick();                                          // the presses are over: one event for all of them
    Expect.equal(rig.journal.events(rig.session.uuid).size(), before + 1);
    var again = rig.restart() as TrainingSession;                // cut off without a word
    Expect.equal((again.currentSet() as PlannedSet).reps, 11);
    Expect.equal((again.currentSet() as PlannedSet).loadG, 60000);
    // "Stopped" right after a press keeps it too, and it never falls below one
    keys.pressUp();
    rig.session.pause();
    again = rig.restart() as TrainingSession;
    Expect.equal((again.currentSet() as PlannedSet).reps, 12);
    again.continueWorkout();
    for (var i = 0; i < 20; i++) {
        again.changeReps(-1);
    }
    Expect.equal((again.currentSet() as PlannedSet).reps, 1);
    return true;
}

(:test)
function anUnknownWeightStaysUnknownWhenTheRepetitionsChange(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.session.exercise().sets[0].loadG = null;
    Test.assert(rig.session.changeReps(1));
    rig.session.pause();
    var again = rig.restart() as TrainingSession;
    again.continueWorkout();
    Expect.equal((again.currentSet() as PlannedSet).reps, 9);
    Test.assert((again.currentSet() as PlannedSet).loadG == null);       // unknown, not 0
    Test.assert(again.setNeedsInput());
    // unknown repetitions have no number to change: they are chosen
    again.exercise().sets[0].reps = null;
    Test.assert(!again.changeReps(1));
    // a hold changes by five seconds, and not while it runs
    var hold = new HoldRig(true).session;
    hold.confirmPreview();
    Test.assert(hold.changeReps(1));
    Expect.equal(hold.holdTarget(), 35);
    hold.startHold();
    Test.assert(!hold.changeReps(1));
    Expect.equal(hold.holdTarget(), 35);
    return true;
}

(:test)
function theEffortIsFourLines(logger as Logger) as Boolean {
    var lines = EffortScreen.lines(LayoutRig.dc(), 5);
    Expect.equal(lines.size(), 4);
    Expect.equal(lines[1].text, "5");
    for (var i = 0; i < lines.size(); i++) {
        Test.assert(i == 1 || lines[i].text.find("5") == null);          // the number stands there once
    }
    Test.assert(LayoutRig.fits(LayoutRig.dc(), lines));
    Expect.equal(PairingLayout.wrapAll(LayoutRig.dc(), lines).size(), 4);     // in both languages
    return true;
}
