import Toybox.Graphics;
import Toybox.Lang;

// The set on screen (PRD 4.3) in the Instrument design: the exercise with "Set 2 of 4" at the top, weight | repetitions,
// at the bottom the key that is due and what it does, a ring of one segment per set. Page 1 holds the heart rate and what was done last time.
// The face is plain data (no dc), so tests read it.
module SetScreen {
    const WARN as Number = 0xFFAA00;
    const DASH as String = "–";       // an unknown value (never 0)
    const HOLD_WARN_S as Number = 5;    // the last seconds of a hold turn orange
    const LINE_CHARS as Number = 16;   // what fits one grey line of the top on 218 px

    // page 0: the set; page 1: heart rate and last time.
    function face(session as TrainingSession, heartRate as Number or Null, page as Number) as InstrumentFace {
        var f = new InstrumentFace();
        var ex = session.exercise();
        var set = session.currentSet() as PlannedSet;
        var extra = extraInfo(ex, set);
        f.ring = InstrumentFace.RING_SEGMENTS;
        f.segments = ex.sets.size();
        f.done = session.setIdx;
        if (page == 1) {
            heartPage(f, heartRate, ex.lastTime);
            if (f.top.size() == 0) {
                f.top = wrap(ex.name, LINE_CHARS);
            }
            showGoal(f, ex);
            due(f, session, ex, set);
            if (extra != null) {
                f.bottom = extra;   // the arc still shows the key
                f.bottomColor = Instrument.LABEL;
            }
            return f;
        }
        heading(f, ex, set, session.setIdx + 1);
        due(f, session, ex, set);
        if (session.holdRunning()) {
            runningHold(f, session);
            return f;
        }
        var dash = DASH;
        f.left = set.loadG == null ? dash : TrainingText.kg(set.loadG as Number, TrainingText.separator());
        f.leftUnit = TrainingText.text(Rez.Strings.TrKg);
        f.right = set.reps == null ? dash : (set.reps as Number).toString();
        f.rightUnit = TrainingText.text(ex.isHold() ? Rez.Strings.TrHoldUnit : Rez.Strings.TrRepsUnit);
        return f;
    }

    // The key that is due on a set and what it does.
    function due(f as InstrumentFace, session as TrainingSession, ex as PlannedExercise, set as PlannedSet) as Void {
        if (session.holdRunning()) {
            StrengthKeys.mark(f, session, Rez.Strings.WordHoldEnd);
        } else if (set.reps == null || set.loadG == null) {
            // An open value: the key opens the choice, never saves the set on its own.
            StrengthKeys.mark(f, session, set.reps == null ? Rez.Strings.EditRepsPick : Rez.Strings.EditLoadPick);
            f.bottomColor = WARN;
        } else {
            StrengthKeys.mark(f, session, ex.isHold() ? Rez.Strings.WordHold : Rez.Strings.WordSetDone);
        }
    }

    // The exercise and which set of it. A short name leaves the second line to the set ("2 of 4 · pro Hantel") and the
    // place above to the goal. A long name needs both lines: the set takes the place of the goal, which the second page
    // shows as well.
    function heading(f as InstrumentFace, ex as PlannedExercise, set as PlannedSet, number as Number) as Void {
        var total = ex.sets.size();
        var line = setLine(set, number, total);
        var extra = extraInfo(ex, set);
        f.top = wrap(ex.name, LINE_CHARS);
        if (f.top.size() > 1) {
            f.goal = line;
            return;
        }
        if (extra != null && sided(set)) {
            f.goal = line;                 // "Left · 1 of 2" above, "pro Hantel" below the name
            f.top.add(extra as String);
            return;
        }
        if (extra != null) {
            line = Lang.format(TrainingText.text(Rez.Strings.RunOfTotal), [number, total]) + " · " + (extra as String);
        }
        f.top.add(line);
        showGoal(f, ex);
    }

    function showGoal(f as InstrumentFace, ex as PlannedExercise) as Void {
        f.goal = TrainingText.goalText(ex);
        if (f.goal != null) {
            f.goalPermille = ex.goalPermille;
        }
    }

    function sided(set as PlannedSet) as Boolean {
        return set.side == PlannedSet.SIDE_LEFT || set.side == PlannedSet.SIDE_RIGHT;
    }

    // A hold that is running: the seconds left as the one big value, a ring that runs down and ends at twelve
    // o'clock (as in a rest); the same key ends it early. The name and the set stay on top.
    function runningHold(f as InstrumentFace, session as TrainingSession) as Void {
        var left = session.holdRemaining();
        var target = session.holdTarget();
        var warn = left <= HOLD_WARN_S;
        f.left = null;
        f.right = null;
        f.leftUnit = "";
        f.rightUnit = "";
        f.hero = TrainingText.clock(left);
        f.heroColor = warn ? WARN : Graphics.COLOR_WHITE;
        f.sub = TrainingText.text(Rez.Strings.TrHold);
        f.ring = InstrumentFace.RING_TIME;
        var length = 0;
        if (target > 0 && left > 0) {
            length = (left > target ? target : left) * 360 / target;
        }
        f.timeLength = length;
        f.timeFrom = 360 - length;
        f.ringColor = warn ? WARN : Graphics.COLOR_WHITE;
    }

    // "Set 2 of 4"; one-sided: "Left · 3 of 5".
    function setLine(set as PlannedSet, number as Number, total as Number) as String {
        if (sided(set)) {
            return Lang.format(TrainingText.text(Rez.Strings.UhrSideOf), [TrainingText.sideText(set.side) as String, number, total]);
        }
        return Lang.format(TrainingText.text(Rez.Strings.TrSetOf), [number, total]);
    }

    // The note that goes with the weight: "per side", "pro Hantel", "Alternating"; null if none.
    function extraInfo(ex as PlannedExercise, set as PlannedSet) as String or Null {
        if (set.side == PlannedSet.SIDE_ALTERNATING) {
            return TrainingText.sideText(set.side);
        }
        if (ex.perSide && set.side == PlannedSet.SIDE_BOTH) {
            return TrainingText.text(Rez.Strings.TrPerSide);
        }
        return ex.loadSuffix;
    }

    // The second page of set and rest: the heart rate as the one big value, "-" without a reading (never 0).
    function heartPage(f as InstrumentFace, heartRate as Number or Null, lastTime as String or Null) as Void {
        f.top = lastTime == null ? [] as Array<String> : wrapLast(lastTime as String);
        f.hero = heartRate == null ? DASH : (heartRate as Number).toString();
        f.sub = TrainingText.text(Rez.Strings.UhrBpm);
    }

    // "HR 132", or "HR --" without a reading (never 0).
    function heartText(heartRate as Number or Null) as String {
        var value = heartRate == null ? TrainingText.text(Rez.Strings.TrNoReading) : (heartRate as Number).toString();
        return Lang.format(TrainingText.text(Rez.Strings.TrHeartRate), [value]);
    }

    // "Letztes Mal 8 · 8 · 7": the words in the first line, the numbers in the second.
    function wrapLast(text as String) as Array<String> {
        for (var i = 1; i < text.length(); i++) {
            var c = text.substring(i, i + 1) as String;
            if ("0123456789".find(c) != null) {
                var head = (text.substring(0, i) as String);
                while (head.length() > 0 && (head.substring(head.length() - 1, head.length()) as String).equals(" ")) {
                    head = head.substring(0, head.length() - 1) as String;
                }
                if (head.length() > 0 && head.length() <= LINE_CHARS) {
                    return [head, ellipsize(text.substring(i, text.length()) as String, LINE_CHARS)] as Array<String>;
                }
                break;
            }
        }
        return wrap(text, LINE_CHARS);
    }

    // A text in at most two lines of `max` characters, broken at a space; too long: the end is cut with "…".
    function wrap(text as String, max as Number) as Array<String> {
        if (text.length() <= max) {
            return [text] as Array<String>;
        }
        var cut = max;
        for (var i = max; i > 0; i--) {
            if ((text.substring(i, i + 1) as String).equals(" ")) {
                cut = i;
                break;
            }
        }
        var first = text.substring(0, cut) as String;
        var rest = text.substring(cut, text.length()) as String;
        while (rest.length() > 0 && (rest.substring(0, 1) as String).equals(" ")) {
            rest = rest.substring(1, rest.length()) as String;
        }
        return [first, ellipsize(rest, max)] as Array<String>;
    }

    function ellipsize(text as String, max as Number) as String {
        if (text.length() <= max) {
            return text;
        }
        return (text.substring(0, max - 1) as String) + "…";
    }
}
