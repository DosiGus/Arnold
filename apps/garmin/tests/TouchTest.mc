import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.Test;
import Toybox.WatchUi;

// Fingers instead of keys (Touch.mc): what a tap means, that it never confirms a set, and that every
// function has a way without UP, DOWN and the menu key. `Touch.forced` plays both kinds of watch.

(:test)
module TouchRig {
    // Runs the check as a watch without UP and DOWN, then with them; the real answer is back afterwards.
    function both(check as Method(only as Boolean) as Void) as Void {
        try {
            Touch.forced = true;
            check.invoke(true);
            Touch.forced = false;
            check.invoke(false);
        } finally {
            Touch.forced = null;
        }
    }
}

(:test)
function tapZonesOnARoundDisplay(logger as Logger) as Boolean {
    Expect.equal(Touch.zone(38, 195, 390, 390), Touch.ZONE_MINUS);
    Expect.equal(Touch.zone(352, 195, 390, 390), Touch.ZONE_PLUS);
    Expect.equal(Touch.zone(195, 195, 390, 390), Touch.ZONE_NONE);   // on the number
    Expect.equal(Touch.zone(195, 330, 390, 390), Touch.ZONE_OK);
    Expect.equal(Touch.zone(195, 40, 390, 390), Touch.ZONE_NONE);
    Test.assert(Touch.onMenuDots(362, 195, 390, 390));
    Test.assert(!Touch.onMenuDots(195, 195, 390, 390));
    Test.assert(!Touch.onMenuDots(362, 330, 390, 390));
    return true;
}

(:test)
function aTapNeverConfirmsASetOrEndsARest(logger as Logger) as Boolean {
    TouchRig.both(new Lang.Method(TouchChecks, :training));
    return true;
}

// The watch asks onSelect and onNextPage first, for a finger as for a key. On a touch display they must be refused,
// or onKey, onTap and onSwipe are never called (found in the simulator: a tap confirmed the set).
(:test)
function aTouchDisplayIsAskedWhatReallyHappened(logger as Logger) as Boolean {
    try {
        var rig = new PlayerRig(false);
        var delegate = new TrainingDelegate(rig.session, rig.sender);
        rig.session.confirmPreview();
        Touch.forcedScreen = true;
        Test.assert(!delegate.onSelect() && !delegate.onNextPage() && !delegate.onPreviousPage());
        Expect.equal(rig.session.state, TrainingSession.STATE_SET);
        Test.assert(delegate.key(WatchUi.KEY_ENTER));        // the key still confirms
        Expect.equal(rig.session.state, TrainingSession.STATE_REST);
        Test.assert(delegate.key(WatchUi.KEY_UP));
        Expect.equal(rig.session.restRemaining(), 135);
        Test.assert(delegate.key(WatchUi.KEY_DOWN));
        Expect.equal(rig.session.restRemaining(), 120);
        Touch.forcedScreen = false;
        Test.assert(delegate.onSelect());                    // without touch as before
        Expect.equal(rig.session.state, TrainingSession.STATE_SET);
    } finally {
        Touch.forcedScreen = null;
    }
    return true;
}

(:test)
function valuesChangeWithMinusPlusAndSwipes(logger as Logger) as Boolean {
    TouchRig.both(new Lang.Method(TouchChecks, :values));
    return true;
}

(:test)
function valueScreensLeaveRoomForMinusAndPlus(logger as Logger) as Boolean {
    TouchRig.both(new Lang.Method(TouchChecks, :room));
    return true;
}

(:test)
function theRunSettingsAreInThePauseMenuWithoutKeys(logger as Logger) as Boolean {
    TouchRig.both(new Lang.Method(TouchChecks, :runMenu));
    return true;
}

(:test)
function aTapInAListMeansTheLineUnderTheFinger(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    var rig = new RunSim(null, 0, false);
    var nav = new FakeRunNav();
    var keys = new RunController(rig.session, nav, true, null);
    keys.onStart();
    var menu = nav.last();
    var view = new RunChoiceView(menu);
    view.onUpdate(dc);
    var rows = RunChoiceView.rowEnds(dc, menu, 0);
    Expect.equal(rows.size(), menu.labels().size() + 1);
    for (var i = 0; i + 1 < rows.size(); i++) {
        Expect.equal(view.choiceAt((rows[i] + rows[i + 1]) / 2), i);
    }
    var delegate = new RunChoiceDelegate(menu, view);
    Test.assert(delegate.touch(0, 0));                       // above the list: nothing
    Expect.equal(rig.session.state, RunSession.STATE_PAUSED);
    Expect.equal(nav.choices.size(), 1);
    Test.assert(delegate.touch(0, (rows[2] + rows[3]) / 2)); // "Discard" asks, although "Continue" was selected
    Expect.equal(nav.choices.size(), 2);
    Expect.equal(rig.session.state, RunSession.STATE_PAUSED);
    return true;
}

(:test)
module TouchChecks {
    function training(only as Boolean) as Void {
        var c = System.getDeviceSettings().screenWidth / 2;
        var rig = new PlayerRig(false);
        var delegate = new TrainingDelegate(rig.session, rig.sender);
        Test.assert(delegate.touch(c, c));                   // the preview: a tap is START
        Expect.equal(rig.session.state, TrainingSession.STATE_SET);
        Test.assert(delegate.touch(c, c));                   // swallowed
        Expect.equal(rig.session.state, TrainingSession.STATE_SET);
        Test.assert(!delegate.held());
        Expect.equal(rig.journal.events(rig.session.uuid).size(), 0);
        delegate.pressStart();
        Expect.equal(rig.session.state, TrainingSession.STATE_REST);
        Test.assert(delegate.touch(c, c));
        Expect.equal(rig.session.state, TrainingSession.STATE_REST);
        TouchChecks.swipesDoNothing(rig, delegate);
        Expect.equal(rig.session.restRemaining(), 120);
        rig.session.endRest();
        TouchChecks.swipesDoNothing(rig, delegate);
        Expect.equal((rig.session.currentSet() as PlannedSet).reps, 8);
        Expect.equal(rig.session.setsDone(), 1);
    }

    // Taken, so the watch does not act on them, and nothing happens: no page, no value, no menu.
    function swipesDoNothing(rig as PlayerRig, delegate as TrainingDelegate) as Void {
        var state = rig.session.state;
        var nav = FakeRunNav.catchQuestions();
        var all = [WatchUi.SWIPE_UP, WatchUi.SWIPE_DOWN, WatchUi.SWIPE_LEFT, WatchUi.SWIPE_RIGHT] as Array<WatchUi.SwipeDirection>;
        for (var i = 0; i < all.size(); i++) {
            Test.assert(delegate.swipe(all[i]));
        }
        Expect.equal(rig.session.state, state);
        Expect.equal(nav.calls.size(), 0);
        FakeRunNav.release();
    }

    function values(only as Boolean) as Void {
        var rig = new PlayerRig(false);
        rig.toFirstSet();
        var adjust = new SetAdjust(rig.session.currentSet() as PlannedSet, rig.session.exercise(), SetAdjust.FIELD_REPS);
        var edit = new EditDelegate(rig.session, adjust);
        var reps = adjust.reps;
        var w = System.getDeviceSettings().screenWidth;
        if (only) {
            Test.assert(edit.touch(w - 20, w / 2));
            Expect.equal(adjust.reps, reps + 1);
            Test.assert(edit.touch(20, w / 2));
            Expect.equal(adjust.reps, reps);
            Test.assert(edit.touch(w / 2, w / 2));           // on the number: nothing
            Expect.equal(adjust.reps, reps);
            Expect.equal(adjust.field, SetAdjust.FIELD_REPS);
        }
        Test.assert(edit.swipe(WatchUi.SWIPE_UP));
        Expect.equal(adjust.reps, reps + 1);
        Test.assert(edit.swipe(WatchUi.SWIPE_DOWN));
        Expect.equal(adjust.reps, reps);
        Test.assert(!edit.swipe(WatchUi.SWIPE_RIGHT));      // stays BACK
        Test.assert(edit.touch(w / 2, w * 85 / 100));        // the bottom line: on to the weight
        Expect.equal(adjust.field, SetAdjust.FIELD_LOAD);
    }

    // The widest numbers do not reach the signs, and the screens still fit.
    function room(only as Boolean) as Void {
        var dc = LayoutRig.dc();
        var values = ["12", "102,5", "247,5", "12,34"] as Array<String>;
        for (var i = 0; i < values.size(); i++) {
            var line = PairingLayout.stepLine(dc, values[i], Graphics.COLOR_WHITE);
            var width = dc.getTextWidthInPixels(values[i], line.font);
            Test.assertMessage(width <= Touch.numberWidth(dc), values[i] + ": " + width);
            if (only) {
                Test.assertMessage((dc.getWidth() - width) / 2 >= Instrument.scale(dc, 25 + 17), values[i] + " touches the signs");
            }
        }
        var rig = new PlayerRig(true);
        rig.toFirstSet();
        var adjust = new SetAdjust(rig.session.currentSet() as PlannedSet, rig.session.exercise(), SetAdjust.FIELD_REPS);
        Test.assert(LayoutRig.fits(dc, EditScreen.lines(dc, rig.session, adjust)));
        Touch.drawSteps(dc);
        Touch.drawMenuDots(dc);
    }

    function runMenu(only as Boolean) as Void {
        var rig = new RunSim(null, 0, false);
        var nav = new FakeRunNav();
        var keys = new RunController(rig.session, nav, true, null);
        keys.onStart();
        var menu = nav.last();
        Expect.equal(menu.labels().size(), only ? 4 : 3);
        if (only) {
            Test.assert(LayoutRig.fits(LayoutRig.dc(), RunChoiceView.lines(menu, 3)));
            menu.onChoose(3);
            Test.assert(nav.last().title().equals(HomeScreen.text(Rez.Strings.RunSettingsTitle)));
        }
    }
}
