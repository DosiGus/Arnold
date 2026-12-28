import Toybox.Application;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.Test;

// MOB-009: the mobility player (time, transitions, pause, skip, end), the recording and the result.
// Kept short like MobilityTest.mc: the test build of the fr255 may use 90 % of the memory (RunSessionTest.mc).

// The plan version the rigs' routines name (null: an answer without it, an older cache).
(:test)
module MobPlay {
    var plan as String or Null = "pv_00000000-0000-4000-8000-000000000001";
    var session as String = "s_1";
}

// A routine on a fake clock, fake recording and recording signals. Each exercise: [sides, seconds per side, reps or null].
(:test)
class MobPlayRig {
    var clock as FakeClock;
    var backend as FakeBackend;
    var signals as RunPatternSignals;
    var store as MemoryStore;
    var player as MobilityPlayer;
    var outbox as MobilityOutbox;
    var journal as MobilityJournal;

    function initialize(specs as Array) {
        clock = new FakeClock();
        clock.now = 1700000000;   // 2023-11-14 22:13:20 UTC
        backend = new FakeBackend();
        store = TestAccount.store();
        signals = new RunPatternSignals(store);
        var all = [] as Array;
        for (var i = 0; i < specs.size(); i++) {
            var spec = specs[i] as Array;
            var ex = { "c" => "mob_cat_cow", "n" => "Übung " + i, "h" => "Ruhig atmen", "s" => spec[0], "t" => spec[1], "r" => spec[2] };
            all.add(ex);
        }
        var routine = { "id" => MobPlay.session, "tot" => 600, "ex" => all };
        if (MobPlay.plan != null) {
            routine["p"] = MobPlay.plan;
        }
        player = new MobilityPlayer(MobPlay.session, "session", routine, clock, new MobilitySignals(signals, new Settings(store)), new Recorder("u1", backend));
        outbox = new MobilityOutbox(store);
        journal = new MobilityJournal(store);
        player.connect(journal, outbox, null);
        player.begin();
        player.remain = MobilityPlayer.NEXT_S;   // the ten seconds to get ready have a test of their own
    }

    // The clock runs for this many seconds, one tick each.
    function go(seconds as Number) as Void {
        for (var i = 0; i < seconds; i++) {
            clock.now++;
            player.tick();
        }
    }

    function phase() as Number {
        return player.phase;
    }

    function statuses() as String {
        var out = "";
        var all = player.result()["ex"] as Array;
        for (var i = 0; i < all.size(); i++) {
            out += ((all[i] as Dictionary)["st"] as String) + ":" + ((all[i] as Dictionary)["t"] as Number) + " ";
        }
        return out;
    }
}

(:test)
function sidesAndTransitionsRunOnTheClock(logger as Logger) as Boolean {
    var rig = new MobPlayRig([[2, 10, null], [1, 6, null]] as Array);
    var p = rig.player;
    Test.assert(p.phase == MobilityPlayer.PH_NEXT && p.remain == 5 && p.exIdx == 0);   // 5 s before the first exercise
    rig.go(4);
    Test.assert(p.phase == MobilityPlayer.PH_NEXT && p.remain == 1);
    rig.go(1);
    Test.assert(p.phase == MobilityPlayer.PH_SIDE && p.remain == 10 && p.side == 0);
    rig.go(10);
    Test.assert(p.phase == MobilityPlayer.PH_SWITCH && p.remain == 3);                // 3 s to change the side
    rig.go(3);
    Test.assert(p.phase == MobilityPlayer.PH_SIDE && p.remain == 10 && p.side == 1);
    rig.go(10);
    Test.assert(p.phase == MobilityPlayer.PH_NEXT && p.exIdx == 1 && p.remain == 5);  // 5 s, then the next exercise
    rig.go(5 + 6);
    Test.assert(p.phase == MobilityPlayer.PH_END && !p.endedEarly);
    Expect.equal(rig.statuses(), "done:20 done:6 ");
    Expect.equal(p.timerSeconds(), 26);
    Expect.equal(p.elapsedSeconds(), 5 + 10 + 3 + 10 + 5 + 6);
    // buzz: next (the first one), side, next, end (long, loud)
    Test.assert(Same.numbers(rig.signals.patterns, [MobilitySignals.NEXT, MobilitySignals.SIDE, MobilitySignals.NEXT, MobilitySignals.FINISHED] as Array<Number>));
    Test.assert(Same.numbers(rig.signals.lengths, [3, 1, 3, 1] as Array<Number>));   // double, short, double, one long
    return true;
}

(:test)
function aLateTickDoesNotLoseTimeAndAPauseFreezesIt(logger as Logger) as Boolean {
    var rig = new MobPlayRig([[1, 10, null]] as Array);
    var p = rig.player;
    rig.go(5 + 3);
    Expect.equal(p.remain, 7);
    rig.clock.now += 3;   // the timer came late
    p.tick();
    Expect.equal(p.remain, 4);
    p.toggle();           // START: pause
    Test.assert(p.isPaused());
    rig.go(30);
    Expect.equal(p.remain, 4);
    Expect.equal(p.elapsedSeconds(), 5 + 6);
    p.toggle();           // START: on
    rig.go(2);
    Expect.equal(p.remain, 2);
    Expect.equal(rig.backend.count("stop"), 1);   // the recording stood still in the pause
    Expect.equal(rig.backend.count("start"), 1);
    return true;
}

(:test)
function theFirstExerciseWaitsTenSecondsAndStartsAtOnceWithTheKey(logger as Logger) as Boolean {
    var rig = new MobPlayRig([[1, 30, null], [1, 30, null]] as Array);
    var ready = RunRoutine.player({ "ex" => [{ "n" => "A", "s" => 1, "t" => 30, "r" => null }] as Array } as Dictionary, rig.clock, new MobilitySignals(rig.signals, new Settings(rig.store)));
    Expect.equal(ready.remain, 10);
    ready.next();
    Test.assert(ready.phase == MobilityPlayer.PH_SIDE && ready.remain == 30);
    rig.go(5 + 30);
    rig.player.next();      // between two exercises as well
    Test.assert(rig.player.phase == MobilityPlayer.PH_SIDE && rig.player.exIdx == 1 && rig.player.remain == 30);
    return true;
}

(:test)
function whoeverIsReadyEarlyHasDoneTheExercise(logger as Logger) as Boolean {
    var rig = new MobPlayRig([[1, 30, 8], [1, 30, null], [2, 30, null], [2, 30, null]] as Array);
    var p = rig.player;
    rig.go(5 + 10);
    p.next();               // a third of the time: done, with the seconds that ran
    rig.go(5 + 9);
    p.next();               // less than a third: left out
    rig.go(5 + 20);
    p.next();               // the left side is over: to the right one, not past it
    Test.assert(p.phase == MobilityPlayer.PH_SWITCH && p.exIdx == 2);
    p.next();
    Expect.equal(p.side, 1);
    p.next();               // 20 of 60 s on two sides: done
    p.next();               // announced: starts now
    p.next();
    p.next();
    p.next();
    Test.assert(p.phase == MobilityPlayer.PH_END && !p.endedEarly);   // the last one: the routine is over, not ended early
    Expect.equal(rig.statuses(), "done:10 skipped:9 done:20 skipped:0 ");
    Expect.equal(rig.backend.count("lap"), 3);
    Test.assert(rig.signals.patterns[rig.signals.patterns.size() - 1] == MobilitySignals.FINISHED);
    return true;
}

(:test)
function upAndDownMakeASideLongerOrShorter(logger as Logger) as Boolean {
    var rig = new MobPlayRig([[2, 30, null], [1, 20, null]] as Array);
    var p = rig.player;
    p.adjust(1);            // announced: nothing to change yet
    Expect.equal(p.remain, 5);
    rig.go(5 + 5);
    p.adjust(1);
    Expect.equal(p.remain, 40);
    rig.go(40);
    p.next();               // the change of sides: on at once
    Expect.equal(p.side, 1);
    Expect.equal(p.remain, 45);                    // the other side is as long
    p.adjust(-1);
    rig.go(30);
    Expect.equal(p.exIdx, 1);
    rig.go(5 + 10);
    p.adjust(-1);           // nothing left: over, and 10 of 20 s are done
    Expect.equal(rig.statuses(), "done:75 done:10 ");
    var long = new MobPlayRig([[1, 590, null]] as Array);
    long.go(5);
    long.player.adjust(1);
    long.player.adjust(1);
    Expect.equal(long.player.remain, 600);         // never longer than the server plans
    return true;
}

(:test)
function endingTheRoutineEarlyCountsTheRunningExerciseAsPartial(logger as Logger) as Boolean {
    var rig = new MobPlayRig([[1, 10, null], [2, 10, null], [1, 10, null]] as Array);
    var p = rig.player;
    rig.go(5 + 10 + 5 + 4);
    p.endEarly();         // in the first side of the second exercise
    Test.assert(p.phase == MobilityPlayer.PH_END && p.endedEarly);
    Expect.equal(rig.statuses(), "done:10 partial:4 ");   // the third was not reached
    Test.assert(p.canSave());
    Expect.equal(rig.backend.count("lap"), 2);
    Test.assert(rig.signals.patterns[rig.signals.patterns.size() - 1] != MobilitySignals.FINISHED);
    // before anything was done there is nothing to save
    var none = new MobPlayRig([[1, 10, null]] as Array);
    none.go(2);
    none.player.endEarly();
    Test.assert(none.player.phase == MobilityPlayer.PH_END && !none.player.canSave());
    return true;
}

(:test)
function savedResultHasTheFieldsOfTheWatchRequest(logger as Logger) as Boolean {
    var rig = new MobPlayRig([[1, 10, null], [1, 8, 12]] as Array);
    rig.clock.offsetMinutes = 120;
    rig.player.begin();   // the offset is read when the routine begins
    var p = rig.player;
    rig.go(5 + 10 + 5 + 3);
    p.endEarly();
    Test.assert(p.save());
    Test.assert(!p.save());                       // once
    Expect.equal(rig.backend.count("save"), 1);
    Expect.equal(rig.outbox.count(), 1);
    var entry = rig.outbox.get(p.uuid) as Dictionary;
    Expect.field(entry, "i", "s_1");
    var saved = entry["b"] as Dictionary;
    Expect.field(saved, "kind", "session");
    Expect.field(saved, "request_id", "gm_" + p.uuid);
    Expect.field(saved, "session_id", "s_1");                                   // planned: both fields together
    Expect.field(saved, "plan_version_id", "pv_00000000-0000-4000-8000-000000000001");     // the plan version is not known on the watch
    Test.assert(Uuid.isV4(saved["session_uuid"] as String));
    Expect.field(saved, "started_at_utc", "2023-11-14T22:13:20Z");
    Expect.field(saved, "ended_at_utc", "2023-11-14T22:13:43Z");
    Expect.field(saved, "workout_date_local", "2023-11-15");   // 22:13 UTC is already the next day at +02:00
    Expect.field(saved, "utc_offset_min", 120);
    Expect.field(saved, "timer_s", 13);
    Expect.field(saved, "elapsed_s", 23);
    Expect.field(saved, "ended_early", true);
    var ex = saved["ex"] as Array;
    Expect.equal(ex.size(), 2);
    var second = ex[1] as Dictionary;
    Expect.equal(second.size(), 3);               // c, st, t and nothing else
    Expect.field(second, "c", "mob_cat_cow");
    Expect.field(second, "st", "partial");
    Expect.field(second, "t", 3);
    // thrown away instead: no result, the recording is dropped
    var other = new MobPlayRig([[1, 10, null]] as Array);
    other.go(5 + 10);
    other.player.discard();
    Expect.equal(other.backend.count("discard"), 1);
    Expect.equal(other.outbox.count(), 0);
    Test.assert(other.journal.activeId() == null);
    return true;
}

(:test)
function theRecordingIsFlexibilityTrainingWithALapForEachExercise(logger as Logger) as Boolean {
    var options = new MobilityBackend().sessionOptions();
    Expect.equal(options[:sport] as Number, 10);       // Activity.SPORT_TRAINING
    Expect.equal(options[:subSport] as Number, 19);    // Activity.SUB_SPORT_FLEXIBILITY_TRAINING
    Expect.equal(options[:name] as String, "Arnold Mobility");
    var rig = new MobPlayRig([[2, 5, null], [1, 5, null], [1, 5, null]] as Array);
    rig.go(5 + 5 + 3 + 5 + 5 + 5 + 5 + 5);
    Test.assert(rig.player.phase == MobilityPlayer.PH_END);
    Expect.equal(rig.backend.count("open"), 1);
    Expect.equal(rig.backend.count("lap"), 3);         // one lap for each exercise
    Test.assert(rig.backend.calls[rig.backend.calls.size() - 1].equals("stop"));   // the timer stands still on the summary
    return true;
}

(:test)
function signalsFollowTheSwitchesOfTheSettings(logger as Logger) as Boolean {
    var rig = new MobPlayRig([[2, 5, null]] as Array);
    Test.assert(rig.signals.vibrated[0] && rig.signals.toned[0]);   // on by default
    var settings = new Settings(rig.store);
    settings.set(Settings.VIBRATION, false);
    rig.go(5 + 5);        // the side switch
    Test.assert(!rig.signals.vibrated[1] && rig.signals.toned[1]);
    settings.set(Settings.VIBRATION, true);
    settings.set(Settings.TONE, false);
    rig.go(3 + 5);        // the end
    Expect.equal(rig.signals.patterns.size(), 3);
    Test.assert(rig.signals.vibrated[2] && !rig.signals.toned[2]);
    return true;
}

(:test)
function theMiddleIsAlwaysTheTimeAndTheRingTheWholeRoutine(logger as Logger) as Boolean {
    var rig = new MobPlayRig([[2, 10, 8], [1, 20, 12]] as Array);
    var p = rig.player;
    var ready = MobilityScreen.face(p);
    Expect.equal(ready.hero, "5");
    Expect.equal(ready.top[0], MobilityPreviewScreen.text(Rez.Strings.MobReady));
    Expect.equal(ready.top[1], "Übung 0");
    Expect.equal(ready.foot, "Ruhig atmen");             // the whole cue, before the exercise
    Expect.equal(ready.part, 0);
    Test.assert(!ready.backMark && !ready.startMark);    // it begins by itself: no arc without its word
    rig.go(5 + 4);
    var side = MobilityScreen.face(p);
    Expect.equal(side.hero, "0:06");                     // the time, although it has repetitions
    Expect.equal(side.top[0], Lang.format(MobilityPreviewScreen.text(Rez.Strings.RunOfTotal), [1, 2]));
    Expect.equal(side.top[1], "Übung 0");
    var left = TrainingText.sideText(PlannedSet.SIDE_LEFT) as String;
    Expect.equal(side.sub, left + " · " + Lang.format(TrainingText.text(Rez.Strings.TrRepsOnly), [8]));
    Expect.equal(side.bottom, Lang.format(MobilityPreviewScreen.text(Rez.Strings.MobBack), [MobilityPreviewScreen.text(Rez.Strings.MobSwitch)]));
    Test.assert(side.foot == null && side.backMark && !side.startMark);
    Test.assert(side.segments == 2 && side.done == 0 && side.part == 200);     // 4 of 20 s
    rig.go(6);
    Expect.equal(MobilityScreen.face(p).part, 500);
    rig.go(3 + 4);
    side = MobilityScreen.face(p);
    Expect.equal(side.part, 700);
    Expect.equal(side.bottom, Lang.format(MobilityPreviewScreen.text(Rez.Strings.MobBack), ["Übung 1"]));
    rig.go(6);
    Expect.equal(MobilityScreen.face(p).top[0], MobilityPreviewScreen.text(Rez.Strings.MobNext));
    rig.go(5 + 5);
    var last = MobilityScreen.face(p);
    Expect.equal(last.hero, "0:15");
    Expect.equal(last.sub, Lang.format(TrainingText.text(Rez.Strings.TrRepsOnly), [12]));
    Expect.equal(last.bottom, Lang.format(MobilityPreviewScreen.text(Rez.Strings.MobBack), [MobilityPreviewScreen.text(Rez.Strings.MobBackDone)]));
    Test.assert(last.done == 1 && last.part == 250);
    return true;
}
