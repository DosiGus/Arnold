import Toybox.Lang;

// One step of the ramp before the first working set: the same two values as a set, named as warm-up in the
// line above the exercise, a ring of one segment per step. START goes on, DOWN ("Change exercise" on a
// watch without it) goes straight to the working sets.
module WarmupScreen {

    function face(session as TrainingSession) as InstrumentFace {
        var f = new InstrumentFace();
        var ex = session.exercise();
        var step = session.warmupSet() as PlannedSet;
        f.ring = InstrumentFace.RING_SEGMENTS;
        f.segments = ex.warmup.size();
        f.done = session.warmupIndex();
        f.goal = Lang.format(TrainingText.text(Rez.Strings.WarmupOf), [session.warmupIndex() + 1, ex.warmup.size()]);
        f.top = SetScreen.wrap(ex.name, SetScreen.LINE_CHARS);
        if (f.top.size() == 1 && ex.loadSuffix != null) {
            f.top.add(ex.loadSuffix as String);
        }
        f.left = TrainingText.kg(step.loadG as Number, TrainingText.separator());
        f.leftUnit = TrainingText.text(Rez.Strings.TrKg);
        f.right = (step.reps as Number).toString();
        f.rightUnit = TrainingText.text(Rez.Strings.TrRepsUnit);
        StrengthKeys.mark(f, session, Rez.Strings.WordNext);
        f.more = Touch.only() ? null : TrainingText.text(Rez.Strings.WarmupSkip);
        return f;
    }
}
