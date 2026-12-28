import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// The switch "Set done on BACK". The first test runs in every build but the key test's, the others only there.

(:keyStandard, :test)
function noOtherBuildHasTheSwitch(logger as Logger) as Boolean {
    Test.assert(SettingsMenu.root("x").getItem(3) == null);
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    Test.assert(!StrengthKeys.nextOnBack(rig.session));
    var nav = FakeRunNav.catchQuestions();
    StoppedRig.back(new TrainingDelegate(rig.session, rig.sender));
    Expect.equal(rig.session.setsDone(), 0);                     // BACK stops, it confirms nothing
    Expect.equal(nav.last().title(), HomeScreen.text(Rez.Strings.RunPaused));
    FakeRunNav.release();
    return true;
}

(:keyTest, :test)
module KeyTestRig {
    function switched(on as Boolean) as Void {
        KeyTest.store = new MemoryStore();
        if (on) {
            KeyTest.set(true);
        }
    }

    // The tests never read the switch in the storage of the watch or the simulator.
    function offUnlessSet() as Void {
        if (KeyTest.store == null) {
            switched(false);
        }
    }

    function end() as Void {
        switched(false);
        FakeRunNav.release();
    }
}

(:keyStandard, :test)
module KeyTestRig {
    function offUnlessSet() as Void {
    }
}

(:keyTest, :test)
function theSwitchIsOffUntilItIsPressed(logger as Logger) as Boolean {
    KeyTestRig.switched(false);
    Test.assert(!KeyTest.isOn());
    KeyTest.values().setValue(KeyTest.KEY, "x");                 // damaged: off
    Test.assert(!KeyTest.isOn());
    var item = SettingsMenu.root("x").getItem(3) as WatchUi.ToggleMenuItem;
    Test.assert(!item.isEnabled());
    item.setEnabled(true);
    Test.assert(KeyTest.took(item));
    Test.assert(KeyTest.isOn());
    Test.assert((SettingsMenu.root("x").getItem(3) as WatchUi.ToggleMenuItem).isEnabled());
    Test.assert(!KeyTest.took(SettingsMenu.root("x").getItem(0) as WatchUi.MenuItem));
    KeyTestRig.end();
    return true;
}

(:keyTest, :test)
function withTheSwitchBackGoesOnAndStartLeaves(logger as Logger) as Boolean {
    KeyTestRig.switched(true);
    var nav = FakeRunNav.catchQuestions();
    var rig = new PlayerRig(false);
    var keys = new TrainingDelegate(rig.session, rig.sender);
    // only looked at: START begins, BACK goes back, as without the switch
    Test.assert(!keys.backKey(WatchUi.KEY_ESC));
    Test.assert(rig.session.isDraft());
    Test.assert(keys.pressStart());
    while (rig.session.state == TrainingSession.STATE_WARMUP) {
        Test.assert(keys.backKey(WatchUi.KEY_ESC));
    }
    Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    // "back" itself is refused and does nothing: it may be a swipe
    Test.assert(!keys.onBack());
    Expect.equal(rig.session.setsDone(), 0);
    Expect.equal(nav.calls.size(), 0);
    // the swipe that follows is taken and does nothing, never a set, never the end of the app
    Test.assert(keys.swipe(WatchUi.SWIPE_RIGHT));
    Test.assert(keys.swipe(WatchUi.SWIPE_RIGHT));
    Expect.equal(rig.session.setsDone(), 0);
    var face = SetScreen.face(rig.session);
    Test.assert(face.backMark && !face.startMark);
    Test.assert((face.bottom as String).find("BACK: ") == 0);
    // the key: set done, rest over
    Test.assert(keys.backKey(WatchUi.KEY_ESC));
    Expect.equal(rig.session.setsDone(), 1);
    Expect.equal(rig.session.state, TrainingSession.STATE_REST);
    Test.assert(keys.swipe(WatchUi.SWIPE_RIGHT));
    Expect.equal(rig.session.state, TrainingSession.STATE_REST);
    Test.assert(keys.backKey(WatchUi.KEY_ESC));
    Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    // START stops: the menu, confirms nothing
    Test.assert(keys.pressStart());
    Expect.equal(rig.session.setsDone(), 1);
    Expect.equal(nav.last().title(), HomeScreen.text(Rez.Strings.RunPaused));
    nav.choose(0);
    // at the end both keys mean what they always do
    rig.finishDay();
    Test.assert(!keys.backKey(WatchUi.KEY_ESC));
    Test.assert(!StrengthKeys.nextOnBack(rig.session));
    KeyTestRig.end();
    return true;
}

(:keyTest, :test)
function theSwitchOffChangesNothing(logger as Logger) as Boolean {
    KeyTestRig.switched(false);
    var nav = FakeRunNav.catchQuestions();
    var rig = new PlayerRig(false);
    rig.toFirstSet();
    var keys = new TrainingDelegate(rig.session, rig.sender);
    StoppedRig.back(keys);
    Expect.equal(rig.session.setsDone(), 0);
    Expect.equal(nav.last().title(), HomeScreen.text(Rez.Strings.RunPaused));
    nav.choose(0);
    Test.assert(keys.pressStart());
    Expect.equal(rig.session.setsDone(), 1);
    KeyTestRig.end();
    return true;
}
