import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// Supersets (W5-05): the player alternates the two exercises of a pair (plan field "sg"): A1, B1, A2, B2, ...
// A day with a pair A and B, then C alone. A: aSets sets, rest 120 s; B: bSets sets, rest 90 s; C: one set, rest 0.
// withGroup false is the same day as an older server sends it (no "sg"): the exercises run one after the other.
// holdA makes A a hold (hs 30, 0 kg). B has the alternative "Beinpresse".
(:test)
class SupersetRig {
    var store as MemoryStore;
    var journal as Journal;
    var clock as FakeClock;
    var signals as RecordingSignals;
    var session as TrainingSession;

    function initialize(withGroup as Boolean, aSets as Number, bSets as Number, holdA as Boolean) {
        store = TestAccount.store();
        journal = new Journal(store);
        clock = new FakeClock();
        signals = new RecordingSignals();
        session = TrainingSession.start(SupersetRig.day(withGroup, aSets, bSets, holdA), journal, clock, signals);
    }

    static function day(withGroup as Boolean, aSets as Number, bSets as Number, holdA as Boolean) as Dictionary {
        var cat = [
            { "id" => "ex_a", "n" => "Kniebeuge", "g" => 2500, "l" => { "b" => "total" }, "s" => [[aSets, holdA ? 30 : 8, holdA ? 0 : 60000]] },
            { "id" => "ex_b", "n" => "Rudern", "g" => 2500, "l" => { "b" => "total" }, "s" => [[bSets, 10, 40000]] },
            { "id" => "ex_c", "n" => "Curl", "g" => 1000, "l" => { "b" => "total" }, "s" => [[1, 12, 10000]] },
            { "id" => "ex_alt", "n" => "Beinpresse", "g" => 2500, "l" => { "b" => "total" }, "s" => [[2, 10, 100000]] }
        ] as Array;
        var a = { "id" => "it_a", "c" => 0, "r" => 120, "rr" => null };
        var b = { "id" => "it_b", "c" => 1, "r" => 90, "rr" => null, "a" => [3] };
        if (holdA) {
            a["hs"] = 30;
        }
        if (withGroup) {
            a["sg"] = 1;
            b["sg"] = 1;
        }
        var items = [a, b, { "id" => "it_c", "c" => 2, "r" => 0, "rr" => null }] as Array;
        return { "api_version" => 1, "min_app_version" => "1.0.0", "p" => "plv_1", "id" => "d1", "n" => "Beine", "cat" => cat, "items" => items };
    }

    function restart() as TrainingSession or Null {
        return TrainingSession.resume(journal, clock, signals);
    }

    // The current set is done after `seconds`.
    function confirm(seconds as Number) as Void {
        clock.now += seconds;
        session.confirmSet();
    }

    // The rest is over (START) and the next set is on screen.
    function next() as Void {
        clock.now += 5;
        session.endRest();
    }

    // The sets done so far as "exercise.set" in the order they were done.
    function order() as String {
        var text = "";
        var done = session.doneSets();
        for (var i = 0; i < done.size(); i++) {
            text += (i > 0 ? " " : "") + (done[i]["e"] as Number).toString() + "." + (done[i]["s"] as Number).toString();
        }
        return text;
    }

    // Where the player stands: "state exercise.set".
    function at() as String {
        return session.state.toString() + " " + session.exIdx.toString() + "." + session.setIdx.toString();
    }

    // The whole day: the pair, then C; every set 30 s long.
    function finishDay() as Void {
        session.confirmPreview();
        while (!session.isFinished()) {
            if (session.state == TrainingSession.STATE_REST) {
                next();
            } else if (session.state == TrainingSession.STATE_PREVIEW) {
                session.confirmPreview();
            } else {
                confirm(30);
            }
        }
    }
}

(:test)
function aSupersetPairIsDoneInTurns(logger as Logger) as Boolean {
    var rig = new SupersetRig(true, 2, 2, false);
    var s = rig.session;
    Expect.equal(s.partnerOf(0), 1);
    Expect.equal(s.partnerOf(1), 0);
    Expect.equal(s.partnerOf(2), -1);
    s.confirmPreview();
    Expect.equal(rig.at(), "1 0.0");              // SET A1
    rig.confirm(30);
    Expect.equal(s.state, TrainingSession.STATE_REST);
    Expect.equal(s.restLength(), 60);             // the short rest between A and B (F36), not the 120 s of A
    Expect.equal(s.restAfter(0, 0), 60);
    Test.assert(s.nextPosition() != null);
    Expect.equal((s.nextPosition() as Array<Number>)[0], 1);
    Test.assert(!s.nextIsSameExercise());
    rig.next();
    Expect.equal(rig.at(), "1 1.0");              // B1 at once, no preview of its own
    rig.confirm(30);
    Expect.equal(s.restLength(), 90);             // after B the rest of B
    rig.next();
    Expect.equal(rig.at(), "1 0.1");              // A2
    rig.confirm(30);
    Expect.equal(s.restLength(), 60);
    rig.next();
    Expect.equal(rig.at(), "1 1.1");              // B2
    rig.confirm(30);
    rig.next();
    Expect.equal(rig.at(), "0 2.0");              // the pair is done: the preview of C
    Expect.equal(rig.order(), "0.0 1.0 0.1 1.1");
    return true;
}

(:test)
function theRestScreenNamesThePartnerAndThePreviewShowsTheShortRest(logger as Logger) as Boolean {
    var rig = new SupersetRig(true, 2, 2, false);
    var s = rig.session;
    s.confirmPreview();
    rig.confirm(30);
    var face = RestScreen.face(s, null, 0);
    var expected = Lang.format(WatchUi.loadResource(Rez.Strings.UhrThenExercise) as String, [SetScreen.ellipsize("Rudern", RestScreen.NEXT_NAME_CHARS)]);
    Expect.equal(face.bottom, expected);
    rig.next();
    rig.confirm(30);
    rig.next();                                   // back at A, the second set
    rig.confirm(30);
    Expect.equal(RestScreen.face(s, null, 0).bottom, expected);
    Expect.equal(s.restAfter(0, 0), 60);          // what the preview of A shows
    Expect.equal(s.restAfter(1, 0), 90);
    return true;
}

(:test)
function theLongerExerciseOfAPairFinishesItsSetsAlone(logger as Logger) as Boolean {
    var rig = new SupersetRig(true, 3, 1, false);
    var s = rig.session;
    s.confirmPreview();
    rig.confirm(30);                              // A1
    Expect.equal(s.restLength(), 60);
    rig.next();
    rig.confirm(30);                              // B1
    rig.next();
    rig.confirm(30);                              // A2: B has no second set, so the rest is the rest of A
    Expect.equal(s.restLength(), 120);
    Test.assert(s.nextIsSameExercise());
    rig.next();
    rig.confirm(30);                              // A3
    rig.next();
    Expect.equal(rig.order(), "0.0 1.0 0.1 0.2");
    Expect.equal(rig.at(), "0 2.0");
    return true;
}

(:test)
function aDayWithoutSupersetGroupsRunsOneExerciseAfterTheOther(logger as Logger) as Boolean {
    var rig = new SupersetRig(false, 2, 2, false);
    var s = rig.session;
    Expect.equal(s.partnerOf(0), -1);
    s.confirmPreview();
    rig.confirm(30);
    Expect.equal(s.restLength(), 120);            // the rest of A, no short one
    Test.assert(s.nextIsSameExercise());
    rig.next();
    rig.confirm(30);
    rig.next();
    Expect.equal(rig.at(), "0 1.0");              // the preview of B, as before
    s.confirmPreview();
    rig.confirm(30);
    rig.next();
    rig.confirm(30);
    rig.next();
    Expect.equal(rig.order(), "0.0 0.1 1.0 1.1");
    return true;
}

(:test)
function endingTheWorkoutInTheMiddleOfAPairKeepsTheSetsDone(logger as Logger) as Boolean {
    var rig = new SupersetRig(true, 2, 2, false);
    var s = rig.session;
    s.confirmPreview();
    rig.confirm(30);                              // A1
    rig.next();
    rig.confirm(30);                              // B1
    rig.next();                                   // A2 on screen
    Test.assert(s.finishEarly());
    Test.assert(s.isFinished());
    Expect.equal(rig.order(), "0.0 1.0");
    Expect.equal(s.exercisesTrained(), 2);
    var body = WorkoutUpload.build(s, rig.clock.now);
    var lines = body["exercises"] as Array;
    Expect.field(lines[0] as Dictionary, "plan_item_id", "it_a");
    Expect.equal(((lines[0] as Dictionary)["sets"] as Array).size(), 1);
    Expect.field(lines[1] as Dictionary, "plan_item_id", "it_b");
    Expect.equal(((lines[1] as Dictionary)["sets"] as Array).size(), 1);
    return true;
}

(:test)
function aCrashInTheMiddleOfAPairContinuesWithThePartner(logger as Logger) as Boolean {
    var rig = new SupersetRig(true, 2, 2, false);
    rig.session.confirmPreview();
    rig.confirm(30);                              // A1, the short rest runs
    var back = rig.restart() as TrainingSession;
    Expect.equal(back.state, TrainingSession.STATE_REST);
    Expect.equal(back.exIdx, 0);
    Expect.equal(back.restLength(), 60);
    back.endRest();
    Expect.equal(back.exIdx, 1);                  // B1 follows
    Expect.equal(back.setIdx, 0);
    back.confirmSet();
    back.endRest();
    Expect.equal(back.exIdx, 0);                  // A2
    Expect.equal(back.setIdx, 1);
    back.confirmSet();
    back.endRest();                               // B2 on screen
    var again = TrainingSession.resume(rig.journal, rig.clock, rig.signals) as TrainingSession;
    Expect.equal(again.exIdx, 1);                 // a crash: the set starts over, the pair goes on
    Expect.equal(again.setIdx, 1);
    Expect.equal(again.setsDone(), 3);
    return true;
}

(:test)
function aCrashRightAfterTheLastSetOfAPairEndsItAtTheNextExercise(logger as Logger) as Boolean {
    var rig = new SupersetRig(true, 1, 1, false);
    rig.session.confirmPreview();
    rig.confirm(30);
    rig.next();
    rig.confirm(30);                              // B1 is confirmed
    var back = rig.restart() as TrainingSession;
    Expect.equal(back.state, TrainingSession.STATE_REST);
    back.endRest();
    Expect.equal(back.state, TrainingSession.STATE_PREVIEW);
    Expect.equal(back.exIdx, 2);
    return true;
}

(:test)
function skippingOneExerciseOfAPairLeavesTheOthersSetsToBeDone(logger as Logger) as Boolean {
    var rig = new SupersetRig(true, 2, 2, false);
    var s = rig.session;
    s.confirmPreview();
    rig.confirm(30);                              // A1
    rig.next();
    rig.confirm(30);                              // B1
    rig.next();                                   // A2 on screen: skip A
    Test.assert(s.skipExercise());
    Expect.equal(rig.at(), "1 1.1");              // B goes on with its open set
    rig.confirm(30);
    Expect.equal(s.restLength(), 90);
    rig.next();
    Expect.equal(rig.at(), "0 2.0");              // then C
    Expect.equal(rig.order(), "0.0 1.0 1.1");
    return true;
}

(:test)
function undoInAPairGoesBackToTheSetAndThePairGoesOn(logger as Logger) as Boolean {
    var rig = new SupersetRig(true, 2, 2, false);
    var s = rig.session;
    s.confirmPreview();
    rig.confirm(30);
    rig.next();
    rig.confirm(30);                              // B1 done, rest
    Test.assert(s.undoLastSet());
    Expect.equal(rig.at(), "1 1.0");              // B1 again
    rig.confirm(30);
    rig.next();
    Expect.equal(rig.at(), "1 0.1");
    Expect.equal(rig.order(), "0.0 1.0");
    return true;
}

(:test)
function aSwapKeepsTheSupersetGroup(logger as Logger) as Boolean {
    var rig = new SupersetRig(true, 2, 2, false);
    var s = rig.session;
    s.confirmPreview();
    rig.confirm(30);
    rig.next();                                   // B1 on screen, nothing of B done: it can be swapped
    Test.assert(s.canSwap());
    Test.assert(s.swapTo(3));
    Expect.equal(s.exercise().exerciseId, "ex_alt");
    Expect.equal(s.exercise().supersetGroup, 1);
    Expect.equal(s.partnerOf(1), 0);
    rig.confirm(30);
    rig.next();
    Expect.equal(rig.at(), "1 0.1");              // the pair still alternates
    var back = rig.restart() as TrainingSession;  // the swap is replayed with its group
    Expect.equal(back.plan.exercises[1].supersetGroup, 1);
    return true;
}

(:test)
function aHoldInASupersetCountsDownAndTheNextHoldStartsClean(logger as Logger) as Boolean {
    var rig = new SupersetRig(true, 2, 2, true);
    var s = rig.session;
    s.confirmPreview();
    Test.assert(s.isHoldSet());
    Test.assert(s.startHold());
    for (var i = 0; i < 30; i++) {
        rig.clock.now++;
        s.tick();
    }
    Expect.equal(s.state, TrainingSession.STATE_REST);   // the countdown confirmed the set
    Expect.equal(s.restLength(), 60);
    rig.next();
    Expect.equal(rig.at(), "1 1.0");              // B1, a normal set: no hold is running
    Test.assert(!s.isHoldSet());
    Test.assert(!s.holdRunning());
    rig.confirm(30);
    rig.next();
    Expect.equal(rig.at(), "1 0.1");              // the second hold
    Test.assert(!s.holdRunning());                // "hr" was reset by the change
    Test.assert(s.startHold());
    rig.clock.now += 12;
    Test.assert(s.stopHold());                    // ended early with the seconds held
    var done = s.doneSets();
    Expect.equal(done.size(), 3);
    Expect.field(done[0], "h", 30);
    Test.assert(!done[1].hasKey("h"));
    Expect.field(done[2], "h", 12);
    var sub = RestScreen.face(s, null, 0).sub as String;   // "0 kg × 12 sec": the unit is there
    var unit = WatchUi.loadResource(Rez.Strings.TrHoldUnit) as String;
    Test.assert(sub.length() > unit.length());
    Expect.equal(sub.substring(sub.length() - unit.length(), sub.length()), unit);
    return true;
}

// The upload of a superset day: the sets are listed per exercise in plan order, their times run alternately.
// The test prints it (`WORKPAYLOAD kraft-supersatz`); the mock server checks it against the schema and against
// mapUpload of the real server (scripts/run-e2e.sh).
(:test)
function theUploadOfASupersetDayHasAnAlternatingTimeline(logger as Logger) as Boolean {
    var rig = new SupersetRig(true, 2, 2, false);
    rig.finishDay();
    Test.assert(rig.session.isFinished());
    var body = WorkoutUpload.build(rig.session, rig.clock.now);
    var lines = body["exercises"] as Array;
    Expect.equal(lines.size(), 3);
    var a = (lines[0] as Dictionary)["sets"] as Array;
    var b = (lines[1] as Dictionary)["sets"] as Array;
    Expect.equal(a.size(), 2);
    Expect.equal(b.size(), 2);
    var a0 = a[0] as Dictionary;
    var b0 = b[0] as Dictionary;
    var a1 = a[1] as Dictionary;
    var b1 = b[1] as Dictionary;
    Test.assert((a0["t0"] as Number) < (b0["t0"] as Number));
    Test.assert((b0["t1"] as Number) <= (a1["t0"] as Number));
    Test.assert((a1["t0"] as Number) < (b1["t0"] as Number));
    Test.assert((a0["t0"] as Number) < (a0["t1"] as Number));
    logger.debug("WORKPAYLOAD kraft-supersatz " + RunJson.write(body));
    return true;
}
