import Toybox.Lang;
import Toybox.Position;
import Toybox.Test;
import Toybox.WatchUi;

// The traps of the first minute (28.12.2026): looking at a workout starts nothing, an open workout locks nothing, the
// end of a workout is a decision, and a swipe never skips an exercise.

(:test)
function backFromThePreviewLeavesWithoutAQuestionAndWithoutATrace(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    var backend = new FakeBackend();
    rig.session.attachRecorder(new Recorder(rig.session.uuid, backend));
    var nav = FakeRunNav.catchQuestions();
    new TrainingDelegate(rig.session, rig.sender).onBack();
    FakeRunNav.release();
    Expect.equal(nav.said(), "pop");
    Expect.equal(backend.calls.size(), 0);
    Expect.equal(rig.store.values.size(), 1);      // only the connection
    return true;
}

(:test)
function whatWasChangedOnThePreviewIsThereOnceTheWorkoutBegins(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    Test.assert(rig.session.addExercise(SwapRig.recent()));
    Test.assert(rig.session.skipExercise());                    // A passed over, B is shown
    Test.assert(rig.session.isDraft());
    Expect.equal(rig.store.values.size(), 1);
    rig.toFirstSet();
    rig.setAndRest();
    var again = rig.restart() as TrainingSession;
    Expect.equal(again.plan.exerciseCount(), 5);
    Expect.equal(again.plan.exercises[4].name, "Latziehen");
    Expect.equal(again.exercise().name, "Bizeps einarmig");
    Expect.equal(again.setsDone(), 1);
    Expect.equal(WorkoutEvents.skipped(again.events).size(), 1);
    // an exercise added later is there once, not twice
    Test.assert(again.addExercise(SwapRig.recent()));
    Expect.equal((rig.restart() as TrainingSession).plan.exerciseCount(), 6);
    return true;
}

(:test)
function aWorkoutTheOldAppOpenedCanStillBeContinuedFinishedAndSaved(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.openedByOldApp();
    Test.assert(!rig.session.isDraft());
    var uuid = rig.session.uuid;
    rig.toFirstSet();
    rig.setAndRest();
    var again = rig.restart() as TrainingSession;
    Expect.equal(again.uuid, uuid);
    Expect.equal(again.setsDone(), 1);
    again.finishEarly();
    Test.assert(again.save(rig.outbox));
    Test.assert(rig.outbox.contains(uuid));
    return true;
}

// The start screen with one open workout.
(:test)
class OpenRig {
    var run as RunRig;
    var keys as RunKeys;
    var nav as FakeRunNav;

    function initialize(sets as Number) {
        run = new RunRig();
        run.plan.loadAll();
        keys = new RunKeys(run);
        keys.launcher.begin(PlayerRig.dayBody(false));
        keys.launcher.shown[0].confirmPreview();
        for (var i = 0; i < sets; i++) {
            keys.launcher.shown[0].confirmSet();
            keys.launcher.shown[0].endRest();
        }
        nav = FakeRunNav.catchQuestions();
    }

    function open() as String or Null {
        return new Journal(run.plan.pairing.store).activeId();
    }

    function goTo(kind as Number) as Void {
        for (var i = 0; i < 12 && selected().kind != kind; i++) {
            keys.down();
        }
        Expect.equal(selected().kind, kind);
    }

    function selected() as HomeStop {
        var home = keys.home;
        return home.selectedStop(home.stops(run.plan.sync, keys.picker), run.plan.sync);
    }
}

(:test)
function anOpenWorkoutStandsOnTopAndLocksNothing(logger as Logger) as Boolean {
    var rig = new OpenRig(1);
    var uuid = rig.open();
    Expect.equal(rig.selected().kind, HomeStop.STOP_OPEN);
    rig.goTo(HomeStop.STOP_FREE);
    rig.keys.start();
    Expect.equal(rig.keys.opened(), 1);                          // the free run opens
    Expect.equal(rig.nav.choices.size(), 0);
    Expect.equal(rig.open(), uuid);                              // and the workout is still there
    rig.goTo(HomeStop.STOP_OPEN);
    rig.keys.start();
    Expect.equal(rig.keys.launcher.shown[1].uuid, uuid);
    Expect.equal(rig.keys.launcher.shown[1].setsDone(), 1);
    FakeRunNav.release();
    return true;
}

(:test)
function anotherWorkoutAsksWhatHappensToTheOpenOne(logger as Logger) as Boolean {
    // continue
    var rig = new OpenRig(1);
    var uuid = rig.open() as String;
    rig.goTo(HomeStop.STOP_STRENGTH);
    rig.keys.start();
    Expect.equal(rig.keys.launcher.shown.size(), 1);             // nothing opened yet
    Expect.equal(rig.nav.last().labels().size(), 3);
    rig.nav.last().onCancel();                                   // BACK: everything as it was
    Expect.equal(rig.open(), uuid);
    rig.keys.start();
    rig.nav.choose(0);
    Expect.equal(rig.keys.launcher.shown[1].uuid, uuid);
    // save: it goes to the outbox, the other day opens
    rig.goTo(HomeStop.STOP_STRENGTH);
    rig.keys.start();
    rig.nav.choose(1);
    Test.assert(new Outbox(rig.run.plan.pairing.store).contains(uuid));
    Test.assert(rig.keys.launcher.shown[2].isDraft());
    Test.assert(!rig.keys.launcher.shown[2].uuid.equals(uuid));
    // discard, without a set in it: two lines, asked once, "No" keeps it
    var empty = new OpenRig(0);
    var other = empty.open();
    empty.goTo(HomeStop.STOP_STRENGTH);
    empty.keys.start();
    Expect.equal(empty.nav.last().labels().size(), 2);
    empty.nav.choose(1);
    empty.nav.choose(0);
    Expect.equal(empty.open(), other);
    empty.keys.start();
    empty.nav.choose(1);
    empty.nav.choose(1);
    Test.assert(empty.open() == null);
    Test.assert(empty.keys.launcher.shown[1].isDraft());
    FakeRunNav.release();
    return true;
}

(:test)
function anotherRecordingClosesTheOneOfAnOpenWorkoutAndItGetsANewOne(logger as Logger) as Boolean {
    var r = new RecorderRig();
    r.rig.toFirstSet();
    r.rig.session.confirmSet();
    r.rig.session.pause();
    OpenRecording.take(null);                                    // a run starts
    Expect.equal(r.backend.count("save"), 1);                    // a set is in it: kept
    r.rig.session.continueWorkout();
    Expect.equal(r.backend.count("open"), 2);
    r.rig.session.pause();
    var other = new Recorder("", new FakeBackend());
    other.resume();                                              // cardio starts, no new set since
    Expect.equal(r.backend.count("save"), 1);
    Expect.equal(r.backend.count("discard"), 1);
    Test.assert(other.isRunning() && !r.recorder.isClosed());
    return true;
}

(:test)
function backOnTheSummaryAsksToSaveOrDiscard(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.finishDay();
    var nav = FakeRunNav.catchQuestions();
    var keys = new TrainingDelegate(rig.session, rig.sender);
    keys.onBack();
    Expect.equal(nav.said(), "open");
    Expect.equal(nav.last().first(), 0);
    Expect.equal(nav.last().labels()[0], HomeScreen.text(Rez.Strings.RunSave));
    nav.last().onCancel();                                       // BACK: the summary again, nothing decided
    Test.assert(!rig.outbox.contains(rig.session.uuid) && rig.journal.activeId() != null);
    keys.onBack();
    nav.choose(1);                                               // discard asks once, "No" first
    Expect.equal(nav.last().labels()[0], HomeScreen.text(Rez.Strings.RunNo));
    nav.choose(0);
    Test.assert(rig.journal.activeId() != null);
    keys.onBack();
    nav.choose(0);
    Test.assert(rig.outbox.contains(rig.session.uuid));
    var opened = nav.choices.size();
    keys.onBack();                                               // saved: it leaves
    Expect.equal(nav.choices.size(), opened);
    FakeRunNav.release();
    return true;
}

(:test)
function discardingAWorkoutAsksExactlyOnce(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.finishDay();
    var nav = FakeRunNav.catchQuestions();
    new TrainingDelegate(rig.session, rig.sender).onBack();
    nav.choose(1);
    nav.choose(1);
    Expect.equal(nav.choices.size(), 2);
    Expect.equal(rig.store.values.size(), 1);
    var other = new PlayerRig(false);
    other.toFirstSet();
    nav = FakeRunNav.catchQuestions();
    new TrainingMenuDelegate(other.session).onSelect(new WatchUi.MenuItem("", null, :discard, null));
    nav.choose(1);
    FakeRunNav.release();
    Expect.equal(nav.choices.size(), 1);
    Expect.equal(nav.count("pop"), 3);                           // the question, the menu, the training
    Expect.equal(other.store.values.size(), 1);
    return true;
}

(:test)
function wrongValuesOfASentWorkoutNeverPushAnOpenOneAside(logger as Logger) as Boolean {
    var rig = PlayerRig.saved();
    var sent = rig.session.uuid;
    rig.session = TrainingSession.start(rig.day, rig.journal, rig.clock, rig.signals);
    rig.toFirstSet();
    var open = rig.session.uuid;
    rig.sender.backToSummary(sent);
    Expect.equal(rig.journal.activeId(), open);
    Test.assert(rig.outbox.contains(sent));                      // it waits in the outbox, nothing is lost
    return true;
}

(:test)
function mobilityLeavesAnExerciseOutOnlyAfterAYes(logger as Logger) as Boolean {
    var rig = new MobPlayRig([[1, 30, null], [1, 30, null], [1, 30, null]] as Array);
    var nav = FakeRunNav.catchQuestions();
    var keys = new MobilityDelegate(rig.player);
    keys.swipe(WatchUi.SWIPE_UP);
    keys.swipe(WatchUi.SWIPE_LEFT);
    Expect.equal(rig.player.exIdx, 0);
    Expect.equal(nav.choices.size(), 0);
    keys.pressDown();
    Expect.equal(rig.player.exIdx, 0);
    Test.assert(rig.player.isPaused());                          // the time waits for the answer
    nav.last().onCancel();
    Expect.equal(rig.player.exIdx, 0);
    Test.assert(!rig.player.isPaused());
    keys.pressDown();
    nav.choose(1);
    Expect.equal(rig.player.exIdx, 1);
    // a watch without a DOWN key finds it behind BACK
    Touch.forced = true;
    keys.onBack();
    Expect.equal(nav.last().labels().size(), 3);
    nav.choose(2);
    Touch.forced = null;
    Expect.equal(rig.player.exIdx, 2);
    Test.assert(!rig.player.isPaused());
    FakeRunNav.release();
    return true;
}

(:test)
function startIsAlwaysOnThePreStartScreen(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var requests = [PreStartRig.planned(0, "Schwellenintervalle lang", 75, PreStartRig.threeSegments()), PreStartRig.free(), PreStartRig.zone2()] as Array<PreStartRequest>;
    for (var i = 0; i < requests.size(); i++) {
        for (var battery = 5; battery < 100; battery += 90) {
            var lines = PreStartScreen.lines(dc, new PreStartModel(requests[i]), Position.QUALITY_NOT_AVAILABLE, null, battery);
            var drawn = PairingLayout.arrange(dc, lines);
            Expect.equal(drawn[drawn.size() - 1].text, HomeScreen.text(Rez.Strings.PreStartHint));
            Test.assertMessage(PairingLayout.blockHeight(dc, drawn) <= PairingLayout.maxBlockHeight(dc), "request " + i + " battery " + battery);
        }
    }
    return true;
}
