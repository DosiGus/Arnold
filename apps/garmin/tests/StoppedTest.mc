import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// One end for all (28.12.2026): the menu "Stopped", the end card and "Discard" are the same in strength, run, mobility
// and cardio, and nothing is lost by opening the menu.

(:test)
module StoppedRig {
    // The BACK key as the watch reports it: "back" first and, where that is refused, the key itself.
    function back(keys as TrainingDelegate or MobilityDelegate or CardioDelegate) as Void {
        if (!keys.onBack()) {
            keys.backKey(WatchUi.KEY_ESC);
        }
    }

    // Takes the line `label` of the list that was opened last.
    function take(nav as FakeRunNav, label as ResourceId) as Void {
        var at = nav.last().labels().indexOf(HomeScreen.text(label));
        Test.assertMessage(at >= 0, "no line " + HomeScreen.text(label));
        nav.choose(at);
    }

    function offers(list as RunChoices, label as ResourceId) as Boolean {
        return list.labels().indexOf(HomeScreen.text(label)) >= 0;
    }

    // Title, first line and the order every "Stopped" keeps.
    function check(list as RunChoices, saves as Boolean) as Void {
        Expect.equal(list.title(), HomeScreen.text(Rez.Strings.RunPaused));
        Expect.equal(list.first(), 0);
        Expect.equal(list.labels()[0], HomeScreen.text(Rez.Strings.RunContinue));
        Expect.equal(offers(list, Rez.Strings.StopSave), saves);
        Test.assert(offers(list, Rez.Strings.RunDiscard));
    }

    // The end card: name, "done", "START: save" with its arc; then saved, "START: done".
    function open(f as InstrumentFace or Null, title as ResourceId) as Void {
        var face = f as InstrumentFace;
        Expect.equal(face.title as String, HomeScreen.text(title));
        Expect.equal(face.bottom as String, HomeScreen.text(Rez.Strings.SumSave));
        Test.assert(face.startMark && face.top.size() == 1);
        Instrument.draw(LayoutRig.dc(), face);
    }
}

(:test)
function everyTrainingOpensTheSameMenuWhenItStops(logger as Logger) as Boolean {
    var nav = FakeRunNav.catchQuestions();
    var strength = new PlayerRig(false);
    strength.toFirstSet();
    var keys = new TrainingDelegate(strength.session, strength.sender);
    StoppedRig.back(keys);
    StoppedRig.check(nav.last(), false);                         // no set yet: nothing to save
    nav.last().onCancel();
    strength.setAndRest();
    StoppedRig.back(keys);
    StoppedRig.check(nav.last(), true);
    Test.assert(nav.last().labels().size() <= 7);
    var run = new RunSim(null, 0, false);
    run.seconds(10);
    new RunController(run.session, nav, true, null).onStart();
    StoppedRig.check(nav.last(), true);
    var mobility = new MobPlayRig([[1, 30, null], [1, 30, null]] as Array);
    new MobilityDelegate(mobility.player).pressStart();
    StoppedRig.check(nav.last(), false);
    var cardio = new CardioPlayRig();
    var ride = cardio.session(CardioGoal.free("bike"));
    cardio.go(ride, 70);
    new CardioDelegate(ride).pressStart();
    StoppedRig.check(nav.last(), true);
    FakeRunNav.release();
    return true;
}

(:test)
function openingTheMenuLosesNothingOfASetARestOrAHold(logger as Logger) as Boolean {
    var nav = FakeRunNav.catchQuestions();
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    var keys = new TrainingDelegate(rig.session, rig.sender);
    rig.clock.now += 30;
    StoppedRig.back(keys);
    rig.clock.now += 100;                                        // the menu stays open for a while
    nav.choose(0);
    rig.clock.now += 5;
    rig.session.confirmSet();
    var set = rig.session.doneSets()[0];
    Expect.equal((set["b"] as Number) - (set["a"] as Number), 35);
    rig.clock.now += 20;                                         // the rest stands still too
    StoppedRig.back(keys);
    rig.clock.now += 300;
    nav.last().onCancel();
    Expect.equal(rig.session.restRemaining(), 100);
    // a hold goes on with its seconds; end minus start is still the time held
    var hold = new HoldRig(true);
    hold.session.confirmPreview();
    var plank = new TrainingDelegate(hold.session, PlayerRig.senderFor(hold.store, hold.clock));
    plank.pressStart();
    hold.clock.now += 12;
    StoppedRig.back(plank);
    hold.clock.now += 60;
    nav.choose(0);
    Test.assert(hold.session.holdRunning());
    Expect.equal(hold.session.holdElapsed(), 12);
    hold.clock.now += 3;
    hold.session.stopHold();
    var held = hold.session.lastDoneSet() as Dictionary;
    Expect.field(held, "h", 15);
    Expect.equal((held["b"] as Number) - (held["a"] as Number), 15);
    FakeRunNav.release();
    return true;
}

(:test)
function continueLaterKeepsTheWorkoutOpen(logger as Logger) as Boolean {
    var nav = FakeRunNav.catchQuestions();
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.setAndRest();
    StoppedRig.back(new TrainingDelegate(rig.session, rig.sender));
    StoppedRig.take(nav, Rez.Strings.StopLater);
    Expect.equal(nav.said(), "open,pop,pop");                    // the menu and the workout, no question
    Test.assert(rig.session.paused);
    Expect.equal((rig.restart() as TrainingSession).setsDone(), 1);
    FakeRunNav.release();
    return true;
}

// "End and save" is one decision: the effort is asked, then it is saved and sent without another key.
(:test)
function endAndSaveOfAWorkoutNeedsNoSecondSave(logger as Logger) as Boolean {
    var nav = FakeRunNav.catchQuestions();
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.setAndRest();
    StoppedRig.back(new TrainingDelegate(rig.session, rig.sender));
    StoppedRig.take(nav, Rez.Strings.StopSave);
    Test.assert(rig.session.isFinished());
    Test.assert(!TrainingEnd.save(rig.session, rig.sender));     // the effort comes first
    Test.assert(TrainingEnd.asks(rig.session));
    rig.session.answerEffort(7);
    Test.assert(TrainingEnd.save(rig.session, rig.sender));
    Test.assert(rig.outbox.contains(rig.session.uuid));
    Expect.equal(rig.transport.sentCount(), 1);
    Test.assert(!TrainingEnd.save(rig.session, rig.sender));     // once
    // a workout that ends by itself waits for START
    var whole = new PlayerRig(false);
    whole.finishDay();
    whole.session.answerEffort(null);
    Test.assert(!TrainingEnd.save(whole.session, whole.sender));
    StoppedRig.open(SummaryScreen.face(whole.session, whole.sender, 0), Rez.Strings.TrFinished);
    FakeRunNav.release();
    return true;
}

(:test)
function discardInTheMenuAsksOnceAndNoComesBackToIt(logger as Logger) as Boolean {
    var nav = FakeRunNav.catchQuestions();
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.setAndRest();
    StoppedRig.back(new TrainingDelegate(rig.session, rig.sender));
    var menu = nav.last();
    StoppedRig.take(nav, Rez.Strings.RunDiscard);
    Expect.equal(nav.last().labels()[0], HomeScreen.text(Rez.Strings.RunNo));
    Expect.equal(nav.last().labels()[1], HomeScreen.text(Rez.Strings.AskYesDiscard));
    nav.choose(0);
    Expect.equal(nav.count("pop"), 1);                           // only the question: the menu is there again
    Test.assert(rig.session.paused && rig.journal.activeId() != null);
    menu.onChoose(menu.labels().indexOf(HomeScreen.text(Rez.Strings.RunDiscard)));
    nav.choose(1);
    Expect.equal(nav.count("pop"), 4);                           // the question, the menu, the workout
    Expect.equal(nav.count("open"), 3);
    Test.assert(rig.journal.activeId() == null);
    // the run says "Yes, discard" as well
    var run = new RunSim(null, 0, false);
    run.seconds(10);
    new RunController(run.session, nav, true, null).onStart();
    StoppedRig.take(nav, Rez.Strings.RunDiscard);
    Expect.equal(nav.last().labels()[1], HomeScreen.text(Rez.Strings.AskYesDiscard));
    FakeRunNav.release();
    return true;
}

(:test)
function changeExerciseHoldsWhatBelongsToTheExercise(logger as Logger) as Boolean {
    var nav = FakeRunNav.catchQuestions();
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.setAndRest();
    var keys = new TrainingDelegate(rig.session, rig.sender);
    keys.onMenu();                                               // UP held: directly, the workout runs on
    Test.assert(!rig.session.paused);
    var change = nav.last();
    Expect.equal(change.title(), HomeScreen.text(Rez.Strings.MenuChange));
    Test.assert(StoppedRig.offers(change, Rez.Strings.MenuLoad));
    Test.assert(change.labels().size() <= 8);
    Test.assert(!StoppedRig.offers(change, Rez.Strings.RunDiscard) && !StoppedRig.offers(change, Rez.Strings.StopSave));
    StoppedRig.take(nav, Rez.Strings.MenuUndo);
    Expect.equal(rig.session.setsDone(), 0);
    keys.onMenu();
    StoppedRig.take(nav, Rez.Strings.MenuAddSet);
    Expect.equal(rig.session.exercise().sets.size(), 4);
    keys.onMenu();
    StoppedRig.take(nav, Rez.Strings.MenuRemoveSet);
    Expect.equal(rig.session.exercise().sets.size(), 3);
    // from "Stopped": the workout goes on, the other menu takes its place
    StoppedRig.back(keys);
    StoppedRig.take(nav, Rez.Strings.StopChange);
    Test.assert(!rig.session.paused);
    Test.assert(nav.replaced instanceof ChangeChoices);
    keys.onMenu();
    StoppedRig.take(nav, Rez.Strings.MenuSkip);
    Expect.equal(rig.session.exercise().name, "Bizeps einarmig");
    FakeRunNav.release();
    return true;
}

(:test)
function theWeightIsChangedForTheSetThatComes(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    Expect.equal(EditLauncher.loadTarget(rig.session), 0);
    rig.session.confirmSet();                                    // rest after set 1: set 2 comes
    Expect.equal(EditLauncher.loadTarget(rig.session), 1);
    var screen = EditLauncher.load(rig.session);
    var keys = screen[1] as EditDelegate;
    keys.pressUp();
    var nav = FakeRunNav.catchQuestions();
    keys.pressStart();                                           // one field, then "for the other sets too?"
    nav.choose(1);
    FakeRunNav.release();
    Expect.equal(rig.session.exercise().sets[1].loadG, 62500);
    Expect.equal(rig.session.exercise().sets[2].loadG, 62500);
    Expect.equal(rig.session.exercise().sets[1].reps, 8);
    Expect.field(rig.session.doneSets()[0], "g", 60000);         // the confirmed one stays
    return true;
}

(:test)
function mobilityEndsOnTheSameCardAndIsSavedFromTheMenu(logger as Logger) as Boolean {
    var nav = FakeRunNav.catchQuestions();
    var rig = new MobPlayRig([[1, 30, null], [1, 30, null]] as Array);
    rig.player.name = "Hüfte";
    var keys = new MobilityDelegate(rig.player);
    rig.go(5 + 30 + 5 + 4);
    keys.pressStart();
    Test.assert(rig.player.isPaused());
    nav.last().onCancel();                                       // BACK goes on
    Test.assert(!rig.player.isPaused());
    keys.pressStart();
    StoppedRig.take(nav, Rez.Strings.StopSave);
    Test.assert(rig.player.isSaved());
    Expect.equal(rig.outbox.count(), 1);
    Expect.field((rig.outbox.get(rig.player.uuid) as Dictionary)["b"] as Dictionary, "ended_early", true);
    var saved = MobilityScreen.end(rig.player) as InstrumentFace;
    Expect.equal(saved.title as String, HomeScreen.text(Rez.Strings.CardSaved));
    Expect.equal(saved.bottom as String, HomeScreen.text(Rez.Strings.CardDoneHint));
    // to the end: START saves, BACK asks
    var whole = new MobPlayRig([[1, 60, null], [1, 60, null]] as Array);
    whole.player.name = "Hüfte";
    whole.go(5 + 60 + 5 + 60);
    var f = MobilityScreen.end(whole.player) as InstrumentFace;
    StoppedRig.open(f, Rez.Strings.MobDone);
    Expect.equal(f.left as String, "2");
    Expect.equal(f.right as String, "2");
    keys = new MobilityDelegate(whole.player);
    StoppedRig.back(keys);
    Expect.equal(nav.last().labels()[0], HomeScreen.text(Rez.Strings.RunSave));
    nav.choose(1);
    nav.choose(1);
    Expect.equal(whole.outbox.count(), 0);
    Test.assert(whole.journal.activeId() == null);
    FakeRunNav.release();
    return true;
}

(:test)
function cardioEndsOnTheSameCard(logger as Logger) as Boolean {
    var nav = FakeRunNav.catchQuestions();
    var rig = new CardioPlayRig();
    var session = rig.session(CardioGoal.free("bike"));
    var keys = new CardioDelegate(session);
    rig.go(session, 30);
    keys.pressStart();
    StoppedRig.check(nav.last(), false);                         // below a minute there is nothing to save
    nav.choose(0);
    Test.assert(!session.isPaused());
    rig.go(session, 95);
    Test.assert(!keys.onBack());                                 // "back" may be a swipe
    Test.assert(keys.swipe(WatchUi.SWIPE_RIGHT));
    Test.assert(!session.isPaused());
    Test.assert(keys.backKey(WatchUi.KEY_ESC));                  // the key stops
    StoppedRig.take(nav, Rez.Strings.StopSave);
    Expect.equal(session.phase, CardioSession.PH_EFFORT);
    Test.assert(!session.isSaved());
    keys.pressStart();                                           // the effort, then it is saved
    Test.assert(session.isSaved());
    Expect.equal(rig.outbox.count(), 1);
    var f = CardioScreen.end(session) as InstrumentFace;
    Expect.equal(f.hero as String, "2");
    Expect.equal(f.title as String, HomeScreen.text(Rez.Strings.CardSaved));
    Instrument.draw(LayoutRig.dc(), f);
    FakeRunNav.release();
    return true;
}

(:test)
function theRunCardFollowsTheSending(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var rig = new EndRig(new RunSim(null, 0, false), 500, 250, true);
    rig.confirmAll();
    var f = RunEndScreens.card(rig.flow);
    Expect.equal(f.left as String, RunText.km(125000));
    Expect.equal(f.right as String, "4");
    Expect.equal(f.title as String, HomeScreen.text(Rez.Strings.CardSaved));
    Expect.equal(f.pages, 3);
    rig.transport.respond(-104, null);
    Expect.equal(RunEndScreens.card(rig.flow).bottom as String, HomeScreen.text(Rez.Strings.CardWaiting));
    rig.clientTimer.fire();
    EndRig.accepted(rig);
    f = RunEndScreens.card(rig.flow);
    Expect.equal(f.title as String, HomeScreen.text(Rez.Strings.CardSent));
    Expect.equal(f.titleColor, Instrument.OK);
    Instrument.draw(dc, f);
    // the watch could not keep its recording: the card says so
    rig.flow.saved = false;
    Expect.equal(RunEndScreens.card(rig.flow).bottom as String, HomeScreen.text(Rez.Strings.RunCardNoFit));
    return true;
}

// 28.12.2026: the card said "Sending" and START did nothing. Saved, it goes out by itself and START leaves.
(:test)
function startLeavesASavedWorkoutThatWaits(logger as Logger) as Boolean {
    var nav = FakeRunNav.catchQuestions();
    var rig = PlayerRig.saved();
    var keys = new TrainingDelegate(rig.session, rig.sender);
    Test.assert((SummaryScreen.face(rig.session, rig.sender, 0) as InstrumentFace).startMark);
    var before = nav.calls.size();
    keys.finish();
    Expect.equal(nav.calls.size(), before + 1);
    Expect.equal(nav.calls[before], "pop");
    Expect.equal(rig.sender.pendingCount(), 1);      // it still waits, nothing is lost
    FakeRunNav.release();
    return true;
}

// The longest lines on the smallest display, in both languages.
(:test)
function theMenusFitTheDisplay(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var nav = FakeRunNav.catchQuestions();
    var rig = new CardioPlayRig();
    var session = rig.session(CardioGoal.free("bike"));
    rig.go(session, 70);
    var menu = new CardioStopped(session, new CardioDelegate(session), nav);
    for (var i = 0; i < 3; i++) {
        var lines = RunChoiceView.lines(menu, i);
        Test.assert(LayoutRig.fits(dc, lines));
        Expect.equal(PairingLayout.wrapAll(dc, lines).size(), 4);     // every line on one line
    }
    var strength = new PlayerRig(false);
    strength.toFirstSet();
    strength.setAndRest();
    strength.session.pause();
    var list = new StrengthStopped(strength.session, nav);
    var view = list.view();
    Test.assert(view instanceof ListChoiceView);
    var long = view as ListChoiceView;
    Expect.equal(long.titleY(), long.TITLE_FIRST_Y);         // "Stopped" close to "Go on", as in the short menus
    long.move(1);
    Expect.equal(long.titleY(), long.TITLE_Y);               // the neighbour stands there now
    long.move(-1);
    for (var k = 0; k < list.labels().size(); k++) {
        view.onUpdate(dc);
        Test.assertMessage(dc.getTextWidthInPixels(list.labels()[k], Graphics.FONT_XTINY) <= PairingLayout.bigWidth(dc), list.labels()[k]);
        view.move(1);
    }
    FakeRunNav.release();
    return true;
}

// A watch without UP and DOWN has what those keys change in "Change exercise".
(:test)
function withoutUpAndDownTheMenuChangesRepetitionsAndRest(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    var nav = FakeRunNav.catchQuestions();
    var keys = new TrainingDelegate(rig.session, rig.sender);
    keys.onMenu();
    Expect.equal(StoppedRig.offers(nav.last(), Rez.Strings.MenuReps), Touch.only());
    Test.assert(!StoppedRig.offers(nav.last(), Rez.Strings.MenuLonger));
    rig.session.confirmSet();
    keys.onMenu();
    Expect.equal(StoppedRig.offers(nav.last(), Rez.Strings.MenuLonger), Touch.only());
    if (Touch.only()) {
        StoppedRig.take(nav, Rez.Strings.MenuLonger);
        Expect.equal(rig.session.restRemaining(), 135);
    }
    FakeRunNav.release();
    return true;
}
