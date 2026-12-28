import Toybox.Lang;
import Toybox.WatchUi;

// The two menus of a strength workout. "Stopped" (StoppedChoices) decides about the workout, "Change exercise" about
// the exercise on screen. Each has at most seven lines, and only the ones that work now.
class StrengthStopped extends StoppedChoices {
    private var _session as TrainingSession;

    function initialize(session as TrainingSession, nav as RunNav) {
        StoppedChoices.initialize(nav, Rez.Strings.PromptDiscard);
        _session = session;
        addEnds(session.setsDone() > 0);
        add(:later, Rez.Strings.StopLater);
        add(:discard, Rez.Strings.RunDiscard);
        add(:change, Rez.Strings.StopChange);
        if (TrainingMenu.recentExercises().size() > 0) {
            add(:addExercise, Rez.Strings.MenuAddExercise);
        }
    }

    function pick(id as Symbol) as Void {
        if (id == :later) {
            _nav.pop();                    // the workout is paused already: it stays open and stands on top of the start screen
            _nav.pop();
        } else if (id == :change) {
            _session.goOn(false);
            _nav.replaceChoices(new ChangeChoices(_session, _nav));
        } else if (id == :addExercise) {
            _session.goOn(true);
            var recent = TrainingMenu.recentExercises();
            _nav.replaceMenu(TrainingMenu.addList(_session, recent), new AddExerciseDelegate(_session, recent));
        } else {
            StoppedChoices.pick(id);
        }
    }

    function goOn() as Void {
        _session.goOn(true);
    }

    // What was done so far is the workout. The effort is asked, then it is saved (TrainingEnd).
    function save() as Void {
        _session.goOn(true);
        _session.finishEarly();
        _session.saveWhenDone = true;
    }

    function discard() as Void {
        _session.discard();
    }
}

class ChangeChoices extends RunChoices {
    private var _session as TrainingSession;
    private var _ids as Array<Symbol> = [] as Array<Symbol>;
    private var _labels as Array<String> = [] as Array<String>;

    function initialize(session as TrainingSession, nav as RunNav) {
        RunChoices.initialize(nav);
        _session = session;
        // What UP and DOWN change directly, for watches without them.
        if (Touch.only() && session.state == TrainingSession.STATE_REST) {
            add(:longer, Rez.Strings.MenuLonger);
        }
        if (Touch.only() && session.state == TrainingSession.STATE_SET) {
            add(:reps, Rez.Strings.MenuReps);
        }
        if (Touch.only() && session.state == TrainingSession.STATE_WARMUP) {
            add(:noWarmup, Rez.Strings.MenuNoWarmup);
        }
        if (EditLauncher.loadTarget(session) >= 0) {
            add(:load, Rez.Strings.MenuLoad);
        }
        if (session.canUndo()) {
            add(:undo, Rez.Strings.MenuUndo);
        }
        if (session.canSwap()) {
            add(:swap, Rez.Strings.MenuSwap);
        }
        if (session.canSkipExercise()) {
            add(:skip, Rez.Strings.MenuSkip);
        }
        if (session.canAddSet()) {
            add(:addSet, Rez.Strings.MenuAddSet);
        }
        if (session.canRemoveSet()) {
            add(:removeSet, Rez.Strings.MenuRemoveSet);
        }
        if (session.hasDoneSetHere()) {
            add(:sets, Rez.Strings.MenuSets);
        }
        add(:hints, Rez.Strings.MenuHints);
        // Before the workout begins there is no "Stopped", so the exercise is added here.
        if (session.isDraft() && TrainingMenu.recentExercises().size() > 0) {
            add(:addExercise, Rez.Strings.MenuAddExercise);
        }
    }

    hidden function add(id as Symbol, label as ResourceId) as Void {
        _ids.add(id);
        _labels.add(HomeScreen.text(label));
    }

    function title() as String {
        return HomeScreen.text(Rez.Strings.MenuChange);
    }

    function labels() as Array<String> {
        return _labels;
    }

    function ids() as Array<Symbol> {
        return _ids;
    }

    function view() as RunChoiceView {
        return _labels.size() > 4 ? new ListChoiceView(self) : new RunChoiceView(self);
    }

    function onChoose(index as Number) as Void {
        pick(_ids[index]);
    }

    function pick(id as Symbol) as Void {
        if (id == :load) {
            _nav.replaceView(EditLauncher.load(_session));
        } else if (id == :reps) {
            _nav.replaceView(EditLauncher.reps(_session));
        } else if (id == :sets) {
            _nav.replaceMenu(SetList.build(_session), new SetListDelegate(_session));
        } else if (id == :swap) {
            _nav.replaceMenu(TrainingMenu.swapList(_session), new SwapDelegate(_session));
        } else if (id == :hints) {
            _nav.replaceView([new HintsView(_session), new HintsDelegate()]);
        } else if (id == :addExercise) {
            var recent = TrainingMenu.recentExercises();
            _nav.replaceMenu(TrainingMenu.addList(_session, recent), new AddExerciseDelegate(_session, recent));
        } else {
            if (id == :undo) {
                _session.undoLastSet();
            } else if (id == :addSet) {
                _session.addSet();
            } else if (id == :removeSet) {
                _session.removeLastSet();
            } else if (id == :skip) {
                _session.skipExercise();
            } else if (id == :longer) {
                _session.adjustRest(_session.REST_STEP_S);
            } else if (id == :noWarmup) {
                _session.skipWarmup();
            }
            _nav.pop();
        }
    }
}

// What follows the end of a workout: the effort question once, then, after "End and save", the saving.
module TrainingEnd {
    // True if the effort is to be asked now.
    function asks(session as TrainingSession) as Boolean {
        return session.needsEffort();
    }

    // Saves and sends a workout that was ended with "End and save". True if it did.
    function save(session as TrainingSession, sender as OutboxSender) as Boolean {
        if (!session.saveWhenDone || !session.isFinished() || session.needsEffort()) {
            return false;
        }
        session.saveWhenDone = false;
        if (sender.phaseOf(session.uuid) != OutboxSender.PHASE_NONE || !session.save(sender.outbox())) {
            return false;
        }
        sender.sendAll();
        return true;
    }
}
