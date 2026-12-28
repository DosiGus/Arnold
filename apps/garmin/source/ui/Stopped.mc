import Toybox.Graphics;
import Toybox.Lang;

// What every training has in common when it is stopped and when it is over. Strength, run, mobility and cardio open the
// same menu, end on the same card, and throwing away asks exactly once, with "No" first.

// "Stopped": go on (selected first), end and save, discard. A training adds its own lines and says what each one does.
// The time stands still while the menu is open. BACK goes on.
class StoppedChoices extends RunChoices {
    private var _ids as Array<Symbol> = [] as Array<Symbol>;
    private var _labels as Array<String> = [] as Array<String>;
    private var _question as ResourceId;

    // `question` is asked before anything is thrown away.
    function initialize(nav as RunNav, question as ResourceId) {
        RunChoices.initialize(nav);
        _question = question;
    }

    function add(id as Symbol, label as ResourceId) as Void {
        _ids.add(id);
        _labels.add(HomeScreen.text(label));
    }

    // The first lines of every training. Without anything to save there is no line for it.
    function addEnds(canSave as Boolean) as Void {
        add(:goOn, Rez.Strings.RunContinue);
        if (canSave) {
            add(:save, Rez.Strings.StopSave);
        }
    }

    function title() as String {
        return HomeScreen.text(Rez.Strings.RunPaused);
    }

    function labels() as Array<String> {
        return _labels;
    }

    function ids() as Array<Symbol> {
        return _ids;
    }

    // Three entries at a time once they do not all fit.
    function view() as RunChoiceView {
        return _labels.size() > 4 ? new ListChoiceView(self) : new RunChoiceView(self);
    }

    function onChoose(index as Number) as Void {
        pick(_ids[index]);
    }

    function pick(id as Symbol) as Void {
        if (id == :discard) {
            Ask.discard(_question, method(:onDiscard));   // over this menu: "No" comes back to it
            return;
        }
        _nav.pop();
        if (id == :save) {
            save();
        } else {
            goOn();
        }
    }

    function onCancel() as Void {
        pick(:goOn);
    }

    function onDiscard(yes as Boolean) as Void {
        if (yes) {
            discard();
            _nav.pop();   // the menu
            _nav.pop();   // the training
        }
    }

    function goOn() as Void {
    }

    function save() as Void {
    }

    function discard() as Void {
    }
}

// BACK on the end card: "Workout done" with "Save" selected first. "Discard" asks once, with "No" first.
class EndChoices extends RunChoices {
    private var _title as String;
    private var _question as ResourceId;
    private var _save as Method() as Void;
    private var _discard as Method() as Void;

    function initialize(nav as RunNav, title as ResourceId, question as ResourceId, save as Method() as Void, discard as Method() as Void) {
        RunChoices.initialize(nav);
        _title = HomeScreen.text(title);
        _question = question;
        _save = save;
        _discard = discard;
    }

    function title() as String {
        return _title;
    }

    function labels() as Array<String> {
        return [HomeScreen.text(Rez.Strings.RunSave), HomeScreen.text(Rez.Strings.RunDiscard)] as Array<String>;
    }

    function onChoose(index as Number) as Void {
        _nav.pop();
        if (index == 0) {
            _save.invoke();
        } else {
            Ask.discard(_question, method(:onAnswer));
        }
    }

    function onAnswer(yes as Boolean) as Void {
        if (yes) {
            _discard.invoke();
        }
    }
}

// The card every training ends on: its name grey, "Workout done" below it, the figures, and what START does.
module EndCard {

    function face(name as String, title as ResourceId) as InstrumentFace {
        var f = new InstrumentFace();
        f.top = [name] as Array<String>;
        f.title = HomeScreen.text(title);
        return f;
    }

    // Not saved yet: START saves.
    function open(f as InstrumentFace) as Void {
        due(f, Rez.Strings.SumSave);
    }

    // Saved on the watch; it goes out by itself. START leaves.
    function saved(f as InstrumentFace) as Void {
        f.title = HomeScreen.text(Rez.Strings.CardSaved);
        due(f, Rez.Strings.CardDoneHint);
    }

    function due(f as InstrumentFace, hint as ResourceId) as Void {
        f.bottom = HomeScreen.text(hint);
        f.bottomColor = Graphics.COLOR_WHITE;
        f.startMark = true;
    }

    // The time as [value, unit]: whole minutes, below one minute the seconds.
    function time(seconds as Number) as Array<String> {
        if (seconds < 60) {
            return [seconds.toString(), HomeScreen.text(Rez.Strings.TrHoldUnit)] as Array<String>;
        }
        return [(seconds / 60).toString(), HomeScreen.text(Rez.Strings.CardMinutes)] as Array<String>;
    }

    // "15 | 12" over "min" and "exercises".
    function pair(f as InstrumentFace, seconds as Number, count as Number, unit as ResourceId) as Void {
        var shown = time(seconds);
        f.left = shown[0];
        f.leftUnit = shown[1];
        f.right = count.toString();
        f.rightUnit = HomeScreen.text(unit);
    }
}
