import Toybox.Lang;
import Toybox.WatchUi;

// What belongs around a planned run (server key `rt` of GET /runs/:id, app 0.5.0 on): a warm-up before the start and the
// running drills in it. It travels inside the stored prescription under the key "rt", so the copy of a run in progress
// has it too. Only shown: nothing of it is recorded, sent or counted into the run.
//
//   rt = { "b": { "m", "ex": [...] } or null, "d": { "at": [segment, seconds] or null, "m", "ex": [...] } or null }
//   exercise = { "n" name, "h" cue (may be missing), "s" sides 1|2, "t" seconds per side, "r" repetitions or null }
module RunRoutine {
    const MAX_EXERCISES as Number = 8;

    // The answer's `rt` with the known keys only; null when it is missing or malformed (the run must not fail for it).
    function compact(value as Object or Null) as Dictionary or Null {
        if (!(value instanceof Dictionary)) {
            return null;
        }
        var warmup = compactPart((value as Dictionary)["b"] as Object or Null);
        var drills = compactPart((value as Dictionary)["d"] as Object or Null);
        if (drills != null) {
            var at = ((value as Dictionary)["d"] as Dictionary)["at"] as Object or Null;
            if (at != null) {
                if (!(at instanceof Array) || (at as Array).size() != 2 || !((at as Array)[0] instanceof Number) || !((at as Array)[1] instanceof Number)) {
                    return null;
                }
                (drills as Dictionary)["at"] = [(at as Array)[0], (at as Array)[1]];
            } else {
                (drills as Dictionary)["at"] = null;
            }
        }
        return warmup == null && drills == null ? null : { "b" => warmup, "d" => drills } as Dictionary;
    }

    function compactPart(value as Object or Null) as Dictionary or Null {
        if (!(value instanceof Dictionary)) {
            return null;
        }
        var part = value as Dictionary;
        if (!(part["m"] instanceof Number) || !(part["ex"] instanceof Array)) {
            return null;
        }
        var all = part["ex"] as Array;
        if (all.size() == 0 || all.size() > MAX_EXERCISES) {
            return null;
        }
        var kept = [] as Array<Dictionary>;
        for (var i = 0; i < all.size(); i++) {
            if (!(all[i] instanceof Dictionary)) {
                return null;
            }
            var ex = all[i] as Dictionary;
            var sides = ex["s"];
            var seconds = ex["t"];
            if (!(ex["n"] instanceof String) || !(sides instanceof Number) || (sides as Number) < 1 || (sides as Number) > 2
                || !(seconds instanceof Number) || (seconds as Number) < 1) {
                return null;
            }
            kept.add({ "n" => ex["n"], "h" => ex["h"] instanceof String ? ex["h"] : null, "s" => sides, "t" => seconds,
                "r" => ex["r"] instanceof Number ? ex["r"] : null } as Dictionary);
        }
        return { "m" => part["m"], "ex" => kept } as Dictionary;
    }

    // "b" (warm-up) or "d" (drills) of a stored prescription, or null.
    function part(prescription as Dictionary or Null, key as String) as Dictionary or Null {
        if (prescription == null) {
            return null;
        }
        var routine = (prescription as Dictionary)["rt"];
        if (!(routine instanceof Dictionary)) {
            return null;
        }
        var found = (routine as Dictionary)[key];
        return found instanceof Dictionary ? found as Dictionary : null;
    }

    // What comes before the start: the warm-up, and the drills when they have no place inside the run (a race).
    function beforeStart(prescription as Dictionary or Null) as Array<String> {
        var out = [] as Array<String>;
        if (part(prescription, "b") != null) {
            out.add("b");
        }
        var drills = part(prescription, "d");
        if (drills != null && (drills as Dictionary)["at"] == null) {
            out.add("d");
        }
        return out;
    }

    // The guided part: the player of the mobility routines, without a recording and without a journal.
    function player(part as Dictionary, clock as PairingClock, signals as MobilitySignals) as MobilityPlayer {
        return new MobilityPlayer("", "session", part, clock, signals, new Recorder("", new RecorderBackend()));
    }
}

// The guided warm-up or drills on the display. When the last exercise is over (or the user leaves), `done` is called once;
// there is no summary. In a run the beat of the run drives it (RunTicker), so it needs no timer of its own.
class RunGuideView extends MobilityView {
    private var _done as Method() as Void;
    private var _ownTimer as Boolean;
    private var _told as Boolean;

    function initialize(guidePlayer as MobilityPlayer, done as Method() as Void, ownTimer as Boolean) {
        MobilityView.initialize(guidePlayer);
        _done = done;
        _ownTimer = ownTimer;
        _told = false;
    }

    function onShow() as Void {
        if (_ownTimer) {
            MobilityView.onShow();
        }
    }

    function onTick() as Void {
        player.tick();
        if (player.phase == MobilityPlayer.PH_END) {
            finish();
            return;
        }
        WatchUi.requestUpdate();
    }

    // Leaves the guide: over, or left from the menu.
    function finish() as Void {
        if (!_told) {
            _told = true;
            _done.invoke();
        }
    }

    function onUpdate(dc as Toybox.Graphics.Dc) as Void {
        if (player.phase != MobilityPlayer.PH_END) {
            MobilityView.onUpdate(dc);
        }
    }
}

// The keys of a mobility routine. "Stopped" has a line that leaves for the run; after the last exercise the run comes.
class RunGuideDelegate extends MobilityDelegate {
    private var _view as RunGuideView;

    function initialize(view as RunGuideView) {
        MobilityDelegate.initialize(view.player);
        _view = view;
    }

    hidden function menu() as RunChoices {
        return new GuideStopped(_view, Ask.screens());
    }

    hidden function next() as Void {
        MobilityDelegate.next();
        leaveAtTheEnd();
    }

    hidden function adjust(direction as Number) as Boolean {
        MobilityDelegate.adjust(direction);
        leaveAtTheEnd();
        return true;
    }

    hidden function leaveAtTheEnd() as Void {
        if (_view.player.phase == MobilityPlayer.PH_END) {
            _view.finish();
        }
    }
}

// Nothing of the warm-up is kept, so there is nothing to save and nothing to throw away.
class GuideStopped extends StoppedChoices {
    private var _view as RunGuideView;

    function initialize(view as RunGuideView, nav as RunNav) {
        StoppedChoices.initialize(nav, Rez.Strings.RunAskDiscard);
        _view = view;
        addEnds(false);
        add(:leave, Rez.Strings.RunGuideSkip);
    }

    function pick(id as Symbol) as Void {
        if (id == :leave) {
            _nav.pop();
            _view.finish();
        } else {
            StoppedChoices.pick(id);
        }
    }

    function goOn() as Void {
        _view.player.resume();
    }
}

// Before the pre-start screen: "Warm-up · 3 min", start it or skip it. START twice from the start screen begins it, and when it
// is over the pre-start screen is there by itself. The position is searched for in the meantime.
class RunWarmupChoices extends RunChoices {
    private var _model as PreStartModel;
    private var _sensors as RunSensors;
    private var _steps as Array<String>;
    private var _step as Number;

    function initialize(model as PreStartModel, sensors as RunSensors, nav as RunNav) {
        RunChoices.initialize(nav);
        _model = model;
        _sensors = sensors;
        _steps = RunRoutine.beforeStart(model.request.prescription);
        _step = 0;
    }

    function hasSteps() as Boolean {
        return _step < _steps.size();
    }

    // The sensors run from here on, so the position is there when the warm-up is over.
    function open() as Void {
        _sensors.keep = true;
        _sensors.start(_model.usesGps());
        _nav.openChoices(self);
    }

    hidden function part() as Dictionary {
        return RunRoutine.part(_model.request.prescription, _steps[_step]) as Dictionary;
    }

    function title() as String {
        if (!hasSteps()) {
            return "";
        }
        var text = _steps[_step].equals("b") ? Rez.Strings.RunWarmup : Rez.Strings.RunDrillsFirst;
        return Lang.format(HomeScreen.text(text), [part()["m"] as Number]);
    }

    function labels() as Array<String> {
        return [HomeScreen.text(Rez.Strings.RunGuideStart), HomeScreen.text(Rez.Strings.RunGuideSkip)] as Array<String>;
    }

    function onChoose(index as Number) as Void {
        if (index == 0) {
            _nav.guide(part(), method(:next), null, false);
        } else {
            next();
        }
    }

    // The part is over or skipped: the next one, else the pre-start screen.
    function next() as Void {
        _step++;
        if (hasSteps()) {
            _nav.replaceChoices(self);
        } else {
            _nav.preStart(_model, _sensors);
        }
    }

    function onCancel() as Void {
        _sensors.keep = false;
        _sensors.stop();
        _nav.pop();
    }
}
