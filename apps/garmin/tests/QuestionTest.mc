import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// The questions and the words of the app (28.12.2026): one kind of question everywhere, the key that is due on every
// screen of a workout, one way to write a set.

// Every question that used the system dialog before: "No" first, BACK changes nothing.
(:test)
function backInAQuestionMeansNo(logger as Logger) as Boolean {
    var nav = FakeRunNav.catchQuestions();
    var no = HomeScreen.text(Rez.Strings.RunNo);
    // continue later?
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    var keys = new TrainingDelegate(rig.session, rig.sender);
    keys.onBack();
    Expect.equal(nav.last().title(), HomeScreen.text(Rez.Strings.TrPausePrompt));
    Expect.equal(nav.last().labels()[nav.last().first()], no);
    nav.last().onCancel();
    Expect.equal(nav.count("pop"), 1);                           // only the question closed
    keys.onBack();
    nav.choose(1);
    Expect.equal(nav.count("pop"), 3);                           // the question and the workout
    Test.assert(rig.journal.activeId() != null);
    // end workout?
    nav = FakeRunNav.catchQuestions();
    rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.setAndRest();
    var menu = new TrainingMenuDelegate(rig.session);
    menu.onSelect(new WatchUi.MenuItem("", null, :end, null));
    Expect.equal(nav.last().labels()[0], no);
    nav.last().onCancel();
    Test.assert(!rig.session.isFinished());
    menu.onSelect(new WatchUi.MenuItem("", null, :end, null));
    nav.choose(1);
    Test.assert(rig.session.isFinished());
    FakeRunNav.release();
    return true;
}

(:test)
function noOnTheRemainingSetsChangesOnlyThisOne(logger as Logger) as Boolean {
    for (var answer = 0; answer < 3; answer++) {
        var nav = FakeRunNav.catchQuestions();
        var rig = new PlayerRig(false);
        rig.toFirstSet();
        var adjust = EditLauncher.make(rig.session, 0);
        adjust.down();
        new EditDelegate(rig.session, adjust).complete();
        if (answer == 2) {
            nav.last().onCancel();
        } else {
            nav.choose(answer);
        }
        FakeRunNav.release();
        Expect.equal(rig.session.exercise().sets[0].reps, 7);
        Expect.equal(rig.session.exercise().sets[1].reps, answer == 1 ? 7 : 8);
        Expect.equal(nav.count("pop"), 2);                       // the question and the adjust screen
    }
    return true;
}

// "Save anyway?" and "Send older workouts?" cannot be taken back: BACK decides nothing.
(:test)
function backNeverThrowsAWaitingWorkoutAway(logger as Logger) as Boolean {
    var nav = FakeRunNav.catchQuestions();
    var rig = PlayerRig.saved();
    var question = new SyncAnswer(rig.sender, rig.session.uuid, SyncAnswer.KIND_DUPLICATE);
    question.ask();
    Expect.equal(nav.last().labels()[0], HomeScreen.text(Rez.Strings.RunDiscard));   // the line says what it does
    nav.last().onCancel();
    Test.assert(rig.outbox.contains(rig.session.uuid));
    question.ask();
    nav.choose(0);
    Test.assert(!rig.outbox.contains(rig.session.uuid));
    var stale = PlayerRig.saved();
    new SyncAnswer(stale.sender, stale.session.uuid, SyncAnswer.KIND_STALE).ask();
    nav.last().onCancel();
    Test.assert(stale.outbox.contains(stale.session.uuid));
    FakeRunNav.release();
    return true;
}

(:test)
function cardioAsksInTheSameWay(logger as Logger) as Boolean {
    var nav = FakeRunNav.catchQuestions();
    var session = new CardioPlayRig().session(CardioGoal.free("bike"));
    var keys = new CardioDelegate(session);
    keys.onBack();
    nav.last().onCancel();
    Expect.equal(session.phase, CardioSession.PH_RUN);
    keys.onBack();
    nav.choose(1);
    Test.assert(session.phase != CardioSession.PH_RUN);
    FakeRunNav.release();
    return true;
}

(:test)
function everyScreenOfAWorkoutNamesItsKey(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var names = ["Dips", NameRig.LONG] as Array<String>;
    for (var i = 0; i < names.size(); i++) {
        var rig = NameRig.rig(names[i], "Rudern");
        var lines = PairingLayout.arrange(dc, PreviewScreen.lines(dc, rig.session));
        Expect.equal(lines[lines.size() - 1].text, StrengthKeys.hint(rig.session, Rez.Strings.WordGo));
        rig.toFirstSet();
        Due.named(dc, SetScreen.face(rig.session, null, 0));
        rig.session.confirmSet();
        Due.named(dc, RestScreen.face(rig.session, null, 0));
        Due.named(dc, RestScreen.face(rig.session, 120, 1));
    }
    return true;
}

(:test)
module Due {
    function named(dc as Dc, face as InstrumentFace) as Void {
        var bottom = face.bottom as String;
        Test.assertMessage(face.startMark && bottom.find("START: ") == 0, bottom);
        Test.assertMessage(dc.getTextWidthInPixels(bottom, Graphics.FONT_XTINY) <= Instrument.scale(dc, Instrument.BOTTOM_WIDTH), bottom);
        Instrument.draw(dc, face);
    }
}

(:test)
function aSetIsWrittenTheSameEverywhere(logger as Logger) as Boolean {
    var kg = TrainingText.repsAndLoad(new PlannedSet(8, 62500, PlannedSet.SIDE_BOTH));
    Expect.equal(kg, "62" + TrainingText.separator() + "5 kg × 8");
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.session.confirmSet();
    Expect.equal(RestScreen.lastSet(rig.session), TrainingText.repsAndLoad(rig.session.exercise().sets[0]));
    // unknown stays unknown
    Test.assert(TrainingText.repsAndLoad(new PlannedSet(null, 60000, PlannedSet.SIDE_BOTH)).find("?") != null);
    Test.assert(TrainingText.repsAndLoad(new PlannedSet(8, null, PlannedSet.SIDE_BOTH)).find("kg") == null);
    return true;
}

(:test)
function oneSetIsOneSet(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    rig.session.confirmSet();
    rig.session.finishEarly();
    var f = SummaryScreen.workoutFace(rig.session, "");
    Expect.equal(f.right, "1");
    Expect.equal(f.rightUnit, TrainingText.text(Rez.Strings.CardSetOne));
    return true;
}
