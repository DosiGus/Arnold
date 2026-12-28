import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// Warm-up and running drills around a planned run: what is stored of the answer, the way to the pre-start screen, the moment
// in the run, the pause menu and the time that must not get lost.

(:test)
module RoutineRig {
    function exercise(name as String, sides as Number, seconds as Number) as Dictionary {
        return { "n" => name, "h" => "Locker aus der Hüfte", "s" => sides, "t" => seconds, "r" => null };
    }

    function routine(at as Array or Null) as Dictionary {
        return {
            "b" => { "m" => 3, "ex" => [exercise("Beinschwingen vor und zurück", 2, 30), exercise("Hüftkreisen", 1, 20)] },
            "d" => { "at" => at, "m" => 2, "ex" => [exercise("Fußgelenksarbeit", 1, 40), exercise("Skipping", 1, 30)] }
        };
    }

    // Warm-up 30 s, two times work 20 s and 10 s easy.
    function body(at as Array or Null) as Dictionary {
        var out = RunSim.prescription([[0, 1, 30, 0, 0, 0], RunSim.timed(20), [2, 1, 10, 0, 0, 0]] as Array, [[1, 2, 2]] as Array);
        out["rt"] = RunRoutine.compact(routine(at));
        return out;
    }

    function choices(prescription as Dictionary, sensors as RunSensors, nav as RunNav) as RunWarmupChoices {
        return new RunWarmupChoices(new PreStartModel(new PreStartRequest(PreStartRequest.MODE_PLANNED, "run-1", prescription)), sensors, nav);
    }
}

(:test)
function routineIsStoredWithThePrescription(logger as Logger) as Boolean {
    var rig = new RunRig();
    rig.open([rig.entry("r1", 0, "Intervalle", 50, 1)] as Array, true);
    var answer = rig.prescription("r1", "Intervalle");
    answer["rt"] = RoutineRig.routine([1, 0] as Array);
    rig.plan.pairing.transport.respond(200, answer);
    var stored = rig.cache.prescription("r1");
    Test.assertEqual((RunRoutine.part(stored, "b") as Dictionary)["m"] as Number, 3);
    Test.assertEqual(((RunRoutine.part(stored, "d") as Dictionary)["ex"] as Array).size(), 2);
    return true;
}

// The copy an app before 0.5.0 stored under the same tag has no routine: it is asked for again, in full.
(:test)
function copyOfAnOlderAppIsLoadedAgain(logger as Logger) as Boolean {
    var rig = new RunRig();
    var list = [rig.entry("r1", 0, "Intervalle", 50, 1)] as Array;
    rig.open(list, true);
    var answer = rig.prescription("r1", "Intervalle");
    rig.plan.pairing.transport.respond(200, answer);
    var store = rig.plan.pairing.store;
    var old = store.getValue(StoreKeys.runPrescription("r1")) as Dictionary;
    old.remove("f");
    store.setValue(StoreKeys.runPrescription("r1"), old as Toybox.Application.Storage.ValueType);
    Test.assert(rig.cache.prescription("r1") != null);    // without a connection it still starts the run
    rig.sync.start();
    rig.plan.pairing.transport.respond(200, rig.upcoming(list, true));
    Test.assert(rig.lastUrl().find("/runs/r1") != null);
    Test.assert(rig.lastHeader("If-None-Match") == null);
    answer = rig.prescription("r1", "Intervalle");
    answer["rt"] = RoutineRig.routine([1, 0] as Array);
    rig.plan.pairing.transport.respond(200, answer);
    Test.assert(RunRoutine.part(rig.cache.prescription("r1"), "b") != null);
    Test.assertEqual(rig.cache.prescriptionState(rig.cache.runs()[0]), RunCache.PRESCRIPTION_LOADED);
    return true;
}

(:test)
function drillsTakenBeforeTheIntervalMoveNothing(logger as Logger) as Boolean {
    var sim = new RunSim(RoutineRig.body([1, 0] as Array), 0, false);
    sim.seconds(20);
    sim.session.pause();
    sim.session.takeDrills();
    sim.session.resume();
    Test.assertEqual(sim.session.segmentRemainingSeconds() as Number, 10);
    Test.assert(sim.session.alerts.currentHint() == null);
    sim.seconds(10);
    Test.assertEqual(sim.session.segmentNumber(), 2);
    Test.assert(sim.session.alerts.currentHint() != null);    // the change to the interval shows again
    Test.assertEqual(sim.session.results[0][2], 30);
    return true;
}

(:test)
function brokenRoutineNeverCostsTheRun(logger as Logger) as Boolean {
    var broken = [null, "x", {}, { "b" => null, "d" => null }, { "b" => { "m" => 3, "ex" => [] }, "d" => null },
        { "b" => { "m" => 3, "ex" => [{ "n" => "A", "s" => 3, "t" => 20 }] }, "d" => null },
        { "b" => null, "d" => { "at" => [1], "m" => 2, "ex" => [{ "n" => "A", "s" => 1, "t" => 20 }] } }] as Array;
    for (var i = 0; i < broken.size(); i++) {
        Test.assertMessage(RunRoutine.compact(broken[i] as Object or Null) == null, "broken " + i);
        var rig = new RunRig();
        rig.open([rig.entry("r1", 0, "Zone 2", 45, 1)] as Array, true);
        var answer = rig.prescription("r1", "Zone 2");
        answer["rt"] = broken[i];
        rig.plan.pairing.transport.respond(200, answer);
        var stored = rig.cache.prescription("r1");
        Test.assertMessage(stored != null, "run stored " + i);
        Test.assert(RunRoutine.beforeStart(stored).size() == 0);
    }
    return true;
}

(:test)
function warmupLeadsToThePreStartScreen(logger as Logger) as Boolean {
    var sensors = new FakeSensors();
    var nav = new FakeRunNav();
    var list = RoutineRig.choices(RoutineRig.body([1, 0] as Array), sensors, nav);
    Test.assert(list.hasSteps());
    list.open();
    Test.assert(sensors.keep && sensors.gpsStarts == 1);    // the position is searched for during the warm-up
    list.onChoose(0);
    Test.assertEqual(nav.guided[0]["m"] as Number, 3);
    (nav.done as Method() as Void).invoke();
    Expect.equal(nav.said(), "open,guide,prestart");
    // skipped
    nav = new FakeRunNav();
    list = RoutineRig.choices(RoutineRig.body([1, 0] as Array), sensors, nav);
    list.open();
    list.onChoose(1);
    Expect.equal(nav.said(), "open,prestart");
    // BACK: home, the sensors are off again
    nav = new FakeRunNav();
    list = RoutineRig.choices(RoutineRig.body([1, 0] as Array), sensors, nav);
    list.open();
    list.onCancel();
    Expect.equal(nav.said(), "open,pop");
    Test.assert(!sensors.keep && sensors.stops == 1);
    return true;
}

(:test)
function raceHasItsDrillsBeforeTheStart(logger as Logger) as Boolean {
    var nav = new FakeRunNav();
    var body = RoutineRig.body(null);
    var list = RoutineRig.choices(body, new FakeSensors(), nav);
    list.open();
    list.onChoose(0);
    (nav.done as Method() as Void).invoke();
    Test.assert(list.title().find("2") != null);
    list.onChoose(0);
    (nav.done as Method() as Void).invoke();
    Expect.equal(nav.said(), "open,guide,replace,guide,prestart");
    var sim = new RunSim(body, 0, false);
    sim.seconds(60);
    Test.assert(!sim.session.drillsDue());    // never in the race
    return true;
}

(:test)
function runWithoutRoutineOpensAsBefore(logger as Logger) as Boolean {
    var plain = RunSim.prescription([RunSim.timed(20)] as Array, null);
    Test.assert(!RoutineRig.choices(plain, new FakeSensors(), new FakeRunNav()).hasSteps());
    var sim = new RunSim(plain, 0, false);
    sim.seconds(5);
    Test.assert(!sim.session.drillsDue());
    Test.assertEqual(new RunPauseChoices(new RunController(sim.session, new FakeRunNav(), true, null), new FakeRunNav()).labels().size(), Touch.only() ? 4 : 3);
    return true;
}

(:test)
function drillsComeAfterTheWarmupAndTheIntervalStartsAfterThem(logger as Logger) as Boolean {
    var sim = new RunSim(RoutineRig.body([1, 0] as Array), 0, false);
    var nav = new FakeRunNav();
    var controller = new RunController(sim.session, nav, true, null);
    sim.seconds(14);
    Test.assert(!sim.session.drillsDue());
    sim.seconds(1);    // 15 s before the end of the warm-up: time to come to a stop
    Test.assert(sim.session.drillsDue());
    Expect.equal((sim.session.alerts.currentHint() as RunAlertHint).text, HomeScreen.text(Rez.Strings.RunAlDrills));
    sim.seconds(15);   // the countdown and the change do not take the line away
    Expect.equal((sim.session.alerts.currentHint() as RunAlertHint).text, HomeScreen.text(Rez.Strings.RunAlDrills));
    sim.seconds(6);    // six seconds into the interval the user presses START
    controller.onStart();
    var menu = nav.last();
    Expect.equal(menu.labels()[0], HomeScreen.text(Rez.Strings.RunDrills));
    menu.onChoose(0);
    Test.assert(sim.session.isPaused());
    Test.assertEqual(nav.guided[0]["m"] as Number, 2);
    (nav.done as Method() as Void).invoke();
    Test.assertEqual(sim.session.state, RunSession.STATE_RUNNING);
    Expect.equal(nav.said(), "open,guide,pop");
    Test.assert(sim.session.alerts.currentHint() == null);    // the call is over with the drills
    // the interval has its full 20 s, the six seconds went to the warm-up
    Test.assertEqual(sim.session.segmentRemainingSeconds() as Number, 20);
    Test.assertEqual(sim.session.results[0][2], 36);
    Test.assert(!sim.session.drillsDue());
    sim.seconds(20);
    Test.assertEqual(sim.session.segmentNumber(), 3);
    var sum = 0;
    for (var i = 0; i < sim.session.results.size(); i++) {
        sum += sim.session.results[i][2];
    }
    Test.assertEqual(sum, sim.session.calc.timerS);
    controller.onStart();
    nav.last().onChoose(0);    // the first line is "Continue" again
    Test.assertEqual(sim.session.state, RunSession.STATE_RUNNING);
    Test.assertEqual(nav.guided.size(), 1);
    return true;
}

(:test)
function drillsInAnEasyStartKeepTheSegment(logger as Logger) as Boolean {
    var body = RunSim.prescription([RunSim.timed(600), RunSim.timed(600)] as Array, null);
    body["rt"] = RunRoutine.compact(RoutineRig.routine([0, 300] as Array));
    var sim = new RunSim(body, 0, false);
    sim.seconds(299);
    Test.assert(!sim.session.drillsDue());
    sim.seconds(1);
    Test.assert(sim.session.drillsDue());
    sim.session.pause();
    sim.session.takeDrills();
    sim.session.resume();
    Test.assertEqual(sim.session.segmentRemainingSeconds() as Number, 300);
    return true;
}

(:test)
function drillsAreOfferedForAWhileAndNotAfterARestart(logger as Logger) as Boolean {
    var body = RunSim.prescription([[0, 1, 30, 0, 0, 0], RunSim.timed(900)] as Array, null);
    body["rt"] = RunRoutine.compact(RoutineRig.routine([1, 0] as Array));
    var sim = new RunSim(body, 0, false);
    sim.seconds(15 + 180);
    Test.assert(sim.session.drillsDue());
    sim.seconds(1);
    Test.assert(!sim.session.drillsDue());
    // interrupted after the moment: gone; before it: still to come
    var again = RunSession.restore(sim.parts) as RunSession;
    Test.assert(!again.drillsDue());
    var early = new RunSim(body, 0, false);
    early.seconds(5);
    early.session.pause();
    var back = RunSession.restore(early.parts) as RunSession;
    back.resume();
    for (var i = 0; i < 12; i++) {
        back.tick();
    }
    Test.assert(back.drillsDue());
    return true;
}

(:test)
class GuideProbe {
    var times as Number = 0;

    function initialize() {
    }

    function over() as Void {
        times++;
    }
}

(:test)
function guideRunsByItselfAndEndsOnce(logger as Logger) as Boolean {
    var clock = new FakeClock();
    var part = RunRoutine.part(RoutineRig.body([1, 0] as Array), "b") as Dictionary;
    var probe = new GuideProbe();
    var signals = new MobilitySignals(new RecordingSignals(), new Settings(TestAccount.store()));
    var view = new RunGuideView(RunRoutine.player(part, clock, signals), probe.method(:over), false);
    view.player.begin();
    // 10 s to get ready, 30 s, 3 s change, 30 s, 5 s, 20 s
    for (var i = 0; i < 97; i++) {
        clock.now += 1;
        view.onTick();
    }
    Test.assertEqual(probe.times, 0);
    clock.now += 1;
    view.onTick();
    view.onTick();
    Test.assertEqual(probe.times, 1);
    // BACK over the last exercise ends it, the menu leaves at once
    view = new RunGuideView(RunRoutine.player(part, clock, signals), probe.method(:over), false);
    var keys = new RunGuideDelegate(view);
    var asked = FakeRunNav.catchQuestions();
    for (var k = 0; k < 5; k++) {
        Test.assert(keys.backKey(WatchUi.KEY_ESC));  // start, change sides, the other side, next, start
    }
    Test.assertEqual(probe.times, 1);
    Test.assert(keys.backKey(WatchUi.KEY_ESC));
    Test.assertEqual(probe.times, 2);
    view = new RunGuideView(RunRoutine.player(part, clock, signals), probe.method(:over), false);
    keys = new RunGuideDelegate(view);
    keys.pressStart();
    Test.assert(view.player.isPaused());
    Expect.equal(asked.last().labels().size(), 2);   // nothing to save, nothing to throw away
    asked.choose(0);
    Test.assert(!view.player.isPaused());
    keys.pressStart();
    asked.choose(1);
    Test.assertEqual(probe.times, 3);
    FakeRunNav.release();
    return true;
}

(:test)
function routineTextsFitTheDisplay(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var list = RoutineRig.choices(RoutineRig.body(null), new FakeSensors(), new FakeRunNav());
    for (var step = 0; step < 2; step++) {
        for (var i = 0; i < 2; i++) {
            Test.assert(LayoutRig.fits(dc, RunChoiceView.lines(list, i)));
        }
        list.next();
    }
    var sim = new RunSim(RoutineRig.body([1, 0] as Array), 0, false);
    sim.seconds(16);
    ViewRig.checkFace(dc, RunFaces.first(sim.session), "drills hint");
    sim.session.pause();
    var menu = new RunPauseChoices(new RunController(sim.session, new FakeRunNav(), true, null), new FakeRunNav());
    for (var m = 0; m < menu.labels().size(); m++) {
        Test.assertMessage(LayoutRig.fits(dc, RunChoiceView.lines(menu, m)), "pause menu " + m);
    }
    return true;
}
