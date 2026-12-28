import Toybox.Graphics;
import Toybox.Lang;

// The rest (PRD 4.3) in the Instrument design: the last set at the top, the countdown as the one big value,
// what comes next below it, at the bottom the key that ends the rest, a ring that runs down and ends at twelve o'clock.
// Page 1 shows the heart rate instead of the countdown.
module RestScreen {
    const WARN_COLOR_S as Number = 10;

    function face(session as TrainingSession, heartRate as Number or Null, page as Number) as InstrumentFace {
        var f = new InstrumentFace();
        var left = session.restRemaining();
        var warn = left <= WARN_COLOR_S;
        f.top = [TrainingText.text(Rez.Strings.TrRest)] as Array<String>;
        StrengthKeys.mark(f, session, Rez.Strings.WordNext);
        if (page == 1) {
            f.hero = heartRate == null ? SetScreen.DASH : (heartRate as Number).toString();
            f.sub = TrainingText.text(Rez.Strings.UhrBpm);
        } else {
            f.hero = TrainingText.clock(left);
            f.heroColor = warn ? SetScreen.WARN : Graphics.COLOR_WHITE;
            f.sub = nextText(session);
            var last = lastSet(session);
            if (last != null) {
                f.top.add(last as String);
            }
        }
        // The time ring runs down: it ends at twelve o'clock, its length is what is left of the whole rest.
        f.ring = InstrumentFace.RING_TIME;
        var total = session.restLength();
        var length = 0;
        if (total > 0 && left > 0) {
            length = (left > total ? total : left) * 360 / total;
        }
        f.timeLength = length;
        f.timeFrom = 360 - length;
        f.ringColor = warn ? SetScreen.WARN : Graphics.COLOR_WHITE;
        return f;
    }

    // "Then set 3", or the name of the exercise that follows (in a superset, or after the last set); null at the end.
    function nextText(session as TrainingSession) as String or Null {
        var following = session.nextPosition();
        if (following != null && (following as Array<Number>)[0] == session.exIdx) {
            return Lang.format(TrainingText.text(Rez.Strings.UhrThenSet), [session.setIdx + 2]);
        }
        var next = following != null ? (following as Array<Number>)[0] : session.nextExerciseIndex();
        return next < 0 ? null : Lang.format(TrainingText.text(Rez.Strings.UhrThenExercise), [session.plan.exercises[next].name]);
    }

    // "62,5 kg × 8", without a weight "8 reps"; null if the set is not known.
    function lastSet(session as TrainingSession) as String or Null {
        var done = session.doneSet(session.setIdx);
        if (done == null || !((done as Dictionary)["r"] instanceof Number)) {
            return null;
        }
        var reps = (done as Dictionary)["r"] as Number;
        var load = (done as Dictionary)["g"];
        // A hold: the seconds held, with their unit (the number alone read as repetitions).
        var held = (done as Dictionary)["h"] instanceof Number;
        var unit = TrainingText.text(held ? Rez.Strings.TrHoldUnit : Rez.Strings.TrRepsUnit);
        if (load instanceof Number) {
            var text = Lang.format(TrainingText.text(Rez.Strings.UhrLast), [TrainingText.kg(load as Number, TrainingText.separator()), reps]);
            return held ? text + " " + unit : text;
        }
        return reps.toString() + " " + unit;
    }
}
