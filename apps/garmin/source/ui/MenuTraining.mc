import Toybox.Graphics;
import Toybox.Lang;
import Toybox.WatchUi;

// The lists behind the menus of a workout (TrainingMenus.mc): exercises to swap for, exercises to add.
module TrainingMenu {
    // The recently trained exercises the plan loaded for "add exercise" (up to 10), from the storage.
    function recentExercises() as Array {
        var recent = new PlanCache(new KeyValueStore()).recent();
        var out = [] as Array;
        if (recent == null) {
            return out;
        }
        for (var i = 0; i < (recent as Array).size(); i++) {
            var entry = (recent as Array)[i];
            if (entry instanceof Dictionary && (entry as Dictionary)["id"] instanceof String && (entry as Dictionary)["n"] instanceof String) {
                out.add(entry);
            }
        }
        return out;
    }

    // "3 sets · 60 kg × 8": what an exercise proposes; "" when it proposes nothing.
    function proposal(plan as TrainingPlan, entry as Dictionary) as String {
        var sets = plan.expand(entry["s"] as Object or Null);
        if (sets.size() == 0) {
            return "";
        }
        var count = Lang.format(TrainingText.text(sets.size() == 1 ? Rez.Strings.TrSetOne : Rez.Strings.TrSets), [sets.size()]);
        return count + " · " + TrainingText.repsAndLoad(sets[0]);
    }

    // The list to swap the exercise on screen: each alternative with its own proposal.
    function swapList(session as TrainingSession) as WatchUi.Menu2 {
        var menu = new WatchUi.Menu2({ :title => TrainingText.text(Rez.Strings.MenuSwap) });
        var options = session.swapOptions();
        for (var i = 0; i < options.size(); i++) {
            var entry = session.plan.catalog[options[i]] as Dictionary;
            menu.addItem(new WatchUi.MenuItem(entry["n"] as String, proposal(session.plan, entry), options[i], null));
        }
        return menu;
    }

    function addList(session as TrainingSession, recent as Array) as WatchUi.Menu2 {
        var menu = new WatchUi.Menu2({ :title => TrainingText.text(Rez.Strings.MenuAddExercise) });
        for (var i = 0; i < recent.size(); i++) {
            var entry = recent[i] as Dictionary;
            menu.addItem(new WatchUi.MenuItem(TrainingText.shortName(entry["n"] as String, 20), proposal(session.plan, entry), i, null));
        }
        return menu;
    }
}

// A picked alternative replaces the exercise on screen.
class SwapDelegate extends WatchUi.Menu2InputDelegate {
    private var _session as TrainingSession;

    function initialize(session as TrainingSession) {
        Menu2InputDelegate.initialize();
        _session = session;
    }

    function onSelect(item as WatchUi.MenuItem) as Void {
        _session.swapTo(item.getId() as Number);
        WatchUi.popView(WatchUi.SLIDE_IMMEDIATE);
    }
}

// A picked recent exercise is added at the end of the day.
class AddExerciseDelegate extends WatchUi.Menu2InputDelegate {
    private var _session as TrainingSession;
    private var _recent as Array;

    function initialize(session as TrainingSession, recent as Array) {
        Menu2InputDelegate.initialize();
        _session = session;
        _recent = recent;
    }

    function onSelect(item as WatchUi.MenuItem) as Void {
        _session.addExercise(_recent[item.getId() as Number] as Dictionary);
        WatchUi.popView(WatchUi.SLIDE_IMMEDIATE);
    }
}

// The notes of the exercise on screen: the progression hint, the goal, last time, the plan's own note.
class HintsView extends WatchUi.View {
    private var _session as TrainingSession;

    function initialize(session as TrainingSession) {
        View.initialize();
        _session = session;
    }

    function onUpdate(dc as Dc) as Void {
        PairingLayout.draw(dc, HintsScreen.lines(_session.exercise()));
    }
}

module HintsScreen {
    function lines(ex as PlannedExercise) as Array<PairingLine> {
        var out = [] as Array<PairingLine>;
        out.add(new PairingLine(ex.name, Graphics.FONT_XTINY, Instrument.LABEL));
        if (ex.hint != null) {
            out.add(new PairingLine(ex.hint as String, Graphics.FONT_SMALL, Graphics.COLOR_WHITE));
        }
        var goal = TrainingText.goalText(ex);
        if (goal != null) {
            out.add(new PairingLine(goal as String, Graphics.FONT_XTINY, Graphics.COLOR_WHITE));
        }
        if (ex.lastTime != null) {
            out.add(new PairingLine(ex.lastTime as String, Graphics.FONT_XTINY, Graphics.COLOR_WHITE));
        }
        if (ex.note != null) {
            out.add(new PairingLine(ex.note as String, Graphics.FONT_XTINY, Graphics.COLOR_WHITE));
        }
        if (out.size() == 1) {
            out.add(new PairingLine(TrainingText.text(Rez.Strings.HintNone), Graphics.FONT_SMALL, Graphics.COLOR_WHITE));
        }
        return out;
    }
}

// BACK or START closes the notes.
class HintsDelegate extends WatchUi.BehaviorDelegate {
    function initialize() {
        BehaviorDelegate.initialize();
    }

    function onBack() as Boolean {
        WatchUi.popView(WatchUi.SLIDE_RIGHT);
        return true;
    }

    function onSelect() as Boolean {
        WatchUi.popView(WatchUi.SLIDE_RIGHT);
        return true;
    }
}
