import Toybox.Graphics;
import Toybox.Lang;
import Toybox.WatchUi;

// A short list the user chooses from on the run display: the pause menu, the questions (discard, skip, interrupted
// run), the run settings. One small view for all of them; the handler knows what each choice does.
class RunChoices {
    hidden var _nav as RunNav;

    function initialize(nav as RunNav) {
        _nav = nav;
    }

    function title() as String {
        return "";
    }

    // The choices as they read now (the settings change their words when switched).
    function labels() as Array<String> {
        return [] as Array<String>;
    }

    // The choice that is selected when the list opens.
    function first() as Number {
        return 0;
    }

    function onChoose(index as Number) as Void {
    }

    // BACK: by default the list closes and nothing else happens.
    function onCancel() as Void {
        _nav.pop();
    }
}

class RunChoiceView extends WatchUi.View {
    private var _choices as RunChoices;
    private var _selected as Number;
    private var _rows as Array<Number> = [] as Array<Number>;   // where the choices were drawn last

    function initialize(choices as RunChoices) {
        View.initialize();
        _choices = choices;
        _selected = choices.first();
    }

    function selected() as Number {
        return _selected;
    }

    // delta = +1 for DOWN, -1 for UP; wraps around.
    function move(delta as Number) as Void {
        var count = _choices.labels().size();
        if (count > 0) {
            _selected = ((_selected + delta) % count + count) % count;
        }
    }

    function onUpdate(dc as Dc) as Void {
        PairingLayout.draw(dc, RunChoiceView.lines(_choices, _selected));
        Instrument.keyArc(dc, false);
        _rows = RunChoiceView.rowEnds(dc, _choices, _selected);
    }

    // The choice drawn at this height, or -1. A tap means the line under the finger, not the selected one.
    function choiceAt(y as Number) as Number {
        for (var i = 0; i + 1 < _rows.size(); i++) {
            if (y >= _rows[i] && y < _rows[i + 1]) {
                return i;
            }
        }
        return -1;
    }

    function select(index as Number) as Void {
        _selected = index;
    }

    // The upper edge of every choice and the lower edge of the last one, as PairingLayout.draw places them.
    static function rowEnds(dc as Dc, choices as RunChoices, selected as Number) as Array<Number> {
        var all = lines(choices, selected);
        var y = (dc.getHeight() - PairingLayout.blockHeight(dc, PairingLayout.wrapAll(dc, all))) / 2;
        var titles = all.size() - choices.labels().size();
        var out = [] as Array<Number>;
        for (var i = 0; i < all.size(); i++) {
            if (i >= titles) {
                out.add(y);
            }
            y += PairingLayout.blockHeight(dc, PairingLayout.wrapAll(dc, [all[i]] as Array<PairingLine>));
        }
        out.add(y);
        return out;
    }

    // The question or title, then the choices: the selected one big and white, the others small and grey.
    static function lines(choices as RunChoices, selected as Number) as Array<PairingLine> {
        var out = [] as Array<PairingLine>;
        var title = choices.title();
        if (title.length() > 0) {
            out.add(new PairingLine(title, Graphics.FONT_TINY, Graphics.COLOR_ORANGE));
        }
        var labels = choices.labels();
        for (var i = 0; i < labels.size(); i++) {
            if (i == selected) {
                out.add(new PairingLine(labels[i], Graphics.FONT_MEDIUM, Graphics.COLOR_WHITE));
            } else {
                out.add(new PairingLine(labels[i], Graphics.FONT_SMALL, Graphics.COLOR_LT_GRAY));
            }
        }
        return out;
    }
}

class RunChoiceDelegate extends TouchDelegate {
    private var _choices as RunChoices;
    private var _view as RunChoiceView;

    function initialize(choices as RunChoices, view as RunChoiceView) {
        TouchDelegate.initialize();
        _choices = choices;
        _view = view;
    }

    function pressDown() as Boolean {
        _view.move(1);
        WatchUi.requestUpdate();
        return true;
    }

    function pressUp() as Boolean {
        _view.move(-1);
        WatchUi.requestUpdate();
        return true;
    }

    function pressStart() as Boolean {
        _choices.onChoose(_view.selected());
        WatchUi.requestUpdate();
        return true;
    }

    function onBack() as Boolean {
        _choices.onCancel();
        return true;
    }

    // The line under the finger, not the selected one; beside the choices nothing happens.
    function touch(x as Number, y as Number) as Boolean {
        var index = _view.choiceAt(y);
        if (index >= 0) {
            _view.select(index);
            pressStart();
        }
        return true;
    }
}

// Where the run display goes next. The real one drives WatchUi; tests record the calls instead.
class RunNav {
    function initialize() {
    }

    // Closes the view on top.
    function pop() as Void {
        WatchUi.popView(WatchUi.SLIDE_IMMEDIATE);
    }

    function openChoices(choices as RunChoices) as Void {
        var view = new RunChoiceView(choices);
        WatchUi.pushView(view, new RunChoiceDelegate(choices, view), WatchUi.SLIDE_UP);
    }

    // The same place on the screen stack, the next question.
    function replaceChoices(choices as RunChoices) as Void {
        var view = new RunChoiceView(choices);
        WatchUi.switchToView(view, new RunChoiceDelegate(choices, view), WatchUi.SLIDE_LEFT);
    }

    // The guided warm-up or drills take the place of the list on top. In a run `ticker` gives the beat; `done` says it is over.
    function guide(part as Dictionary, done as Method() as Void, ticker as RunTicker or Null, muted as Boolean) as Void {
        var store = new KeyValueStore();
        var signals = new MobilitySignals(new Signals(store), new Settings(store));
        signals.muted = muted;
        var player = RunRoutine.player(part, new PairingClock(), signals);
        var view = new RunGuideView(player, done, ticker == null);
        if (ticker != null) {
            (ticker as RunTicker).follow(view);
        }
        player.begin();
        WatchUi.switchToView(view, new RunGuideDelegate(view), WatchUi.SLIDE_LEFT);
    }

    function preStart(model as PreStartModel, sensors as RunSensors) as Void {
        WatchUi.switchToView(new PreStartView(model, sensors), new PreStartDelegate(model, sensors, new RunStarter(sensors)), WatchUi.SLIDE_LEFT);
    }

    // After SAVE: the run display gives way to the next step of the end (distance, effort, summary; RUN-018).
    function show(flow as RunEndFlow) as Void {
        WatchUi.switchToView(new RunEndView(flow), new RunEndDelegate(flow, self), WatchUi.SLIDE_IMMEDIATE);
    }

    // Closes the view on top and what was opened before the run display (the pre-start screen), back to the start screen.
    function leave(afterPreStart as Boolean) as Void {
        pop();
        if (afterPreStart) {
            pop();
        }
    }
}
