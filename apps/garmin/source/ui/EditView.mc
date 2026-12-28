import Toybox.Graphics;
import Toybox.Lang;
import Toybox.WatchUi;

// The adjust screen (PRD T-03, P-03): one field at a time, UP and DOWN change it,
// START goes on, BACK cancels. An unknown value says "choose" until it was chosen.
class EditView extends WatchUi.View {
    private var _session as TrainingSession;
    private var _adjust as SetAdjust;

    function initialize(session as TrainingSession, adjust as SetAdjust) {
        View.initialize();
        _session = session;
        _adjust = adjust;
    }

    function onUpdate(dc as Dc) as Void {
        PairingLayout.draw(dc, EditScreen.lines(dc, _session, _adjust));
        Touch.drawSteps(dc);
    }
}

module EditScreen {

    function lines(dc as Dc, session as TrainingSession, adjust as SetAdjust) as Array<PairingLine> {
        var out = [] as Array<PairingLine>;
        var ex = session.exercise();
        out.add(PairingLayout.nameLine(dc, ex.name, Graphics.COLOR_WHITE));
        out.add(new PairingLine(Lang.format(TrainingText.text(Rez.Strings.TrSetOf), [adjust.setIndex + 1, ex.sets.size()]), Graphics.FONT_XTINY, Instrument.LABEL));
        var onReps = adjust.field == SetAdjust.FIELD_REPS;
        var unknown = onReps ? adjust.repsUnknown : adjust.loadUnknown;
        var label = onReps
            ? (unknown ? Rez.Strings.EditRepsPick : Rez.Strings.EditReps)
            : (unknown ? Rez.Strings.EditLoadPick : Rez.Strings.EditLoad);
        out.add(new PairingLine(TrainingText.text(label), Graphics.FONT_XTINY, unknown ? Instrument.WARN : Instrument.LABEL));
        var value = onReps ? adjust.reps.toString() : TrainingText.kg(adjust.loadG, TrainingText.separator());
        out.add(PairingLayout.stepLine(dc, value, Graphics.COLOR_WHITE));
        out.add(new PairingLine(onReps ? TrainingText.text(Rez.Strings.TrRepsUnit) : TrainingText.text(Rez.Strings.TrKg), Graphics.FONT_SMALL, Graphics.COLOR_WHITE));
        out.add(new PairingLine(TrainingText.text(onReps ? Rez.Strings.EditNextHint : Rez.Strings.EditDoneHint), Graphics.FONT_XTINY, Instrument.LABEL).skippable());
        return out;
    }
}

// Buttons of the adjust screen.
class EditDelegate extends TouchDelegate {
    private var _session as TrainingSession;
    private var _adjust as SetAdjust;

    function initialize(session as TrainingSession, adjust as SetAdjust) {
        TouchDelegate.initialize();
        _session = session;
        _adjust = adjust;
    }

    function pressUp() as Boolean {
        _adjust.up();
        WatchUi.requestUpdate();
        return true;
    }

    function pressDown() as Boolean {
        _adjust.down();
        WatchUi.requestUpdate();
        return true;
    }

    function pressStart() as Boolean {
        if (_adjust.next()) {
            complete();
        }
        WatchUi.requestUpdate();
        return true;
    }

    // BACK: leave without changing anything.
    function onBack() as Boolean {
        WatchUi.popView(WatchUi.SLIDE_RIGHT);
        return true;
    }

    // The choice is complete: ask about the later sets if there are any and the values changed.
    function complete() as Void {
        if (!_adjust.changed()) {
            WatchUi.popView(WatchUi.SLIDE_RIGHT);
        } else if (_session.doneSet(_adjust.setIndex) == null && _session.hasSetsAfter(_adjust.setIndex)) {
            Ask.yesNo(Rez.Strings.PromptApplyRest, method(:onApplyRest));
        } else {
            _session.editSet(_adjust.setIndex, _adjust.reps, _adjust.loadG, false);
            WatchUi.popView(WatchUi.SLIDE_RIGHT);
        }
    }

    // Yes: all later sets of the exercise. No (and BACK): only this set.
    function onApplyRest(yes as Boolean) as Void {
        _session.editSet(_adjust.setIndex, _adjust.reps, _adjust.loadG, yes);
        Ask.screens().pop();   // the adjust screen
    }

    function touch(x as Number, y as Number) as Boolean {
        return touchStep(x, y);
    }

    function swipe(direction as WatchUi.SwipeDirection) as Boolean {
        return swipeStep(direction);
    }
}

// Opens the adjust screen on a set of the exercise on screen: the set on screen (START
// on an open value) or one picked in the list of sets. A confirmed set is corrected.
module EditLauncher {
    function open(session as TrainingSession) as Void {
        if (session.state == TrainingSession.STATE_SET) {
            var screen = reps(session);
            WatchUi.pushView(screen[0], screen[1], WatchUi.SLIDE_LEFT);
        }
    }

    // The set whose weight "Change weight" means: the one on screen, in a rest the next one of this exercise; -1: none.
    function loadTarget(session as TrainingSession) as Number {
        if (session.state == TrainingSession.STATE_SET) {
            return session.holdRunning() ? -1 : session.setIdx;
        }
        var target = session.setIdx + 1;
        return session.state == TrainingSession.STATE_REST && target < session.exercise().sets.size() && session.doneSet(target) == null ? target : -1;
    }

    // The adjust screen on the set on screen, repetitions first.
    function reps(session as TrainingSession) as [WatchUi.Views, WatchUi.InputDelegates] {
        var adjust = make(session, session.setIdx);
        return [new EditView(session, adjust), new EditDelegate(session, adjust)];
    }

    // The adjust screen that starts on the weight (unknown repetitions are still asked for first).
    function load(session as TrainingSession) as [WatchUi.Views, WatchUi.InputDelegates] {
        var index = loadTarget(session);
        var adjust = new SetAdjust(session.exercise().sets[index], session.exercise(), SetAdjust.FIELD_LOAD);
        adjust.setIndex = index;
        return [new EditView(session, adjust), new EditDelegate(session, adjust)];
    }

    // Replaces the screen on top (the list of sets) by the adjust screen of set `index`.
    function switchTo(session as TrainingSession, index as Number) as Void {
        var adjust = make(session, index);
        WatchUi.switchToView(new EditView(session, adjust), new EditDelegate(session, adjust), WatchUi.SLIDE_LEFT);
    }

    function make(session as TrainingSession, index as Number) as SetAdjust {
        var planned = session.exercise().sets[index];
        var done = session.doneSet(index);
        var shown = planned;
        if (done != null) {
            var d = done as Dictionary;
            shown = new PlannedSet(d["r"] as Number, d["g"] instanceof Number ? d["g"] as Number : null, planned.side);
        }
        var adjust = new SetAdjust(shown, session.exercise(), SetAdjust.FIELD_REPS);
        adjust.setIndex = index;
        return adjust;
    }
}
