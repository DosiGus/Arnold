import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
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

    // Whether choice `index` carries a tick (a long list only).
    function ticked(index as Number) as Boolean {
        return false;
    }

    // The view that shows the choices; a long list has its own.
    function view() as RunChoiceView {
        return new RunChoiceView(self);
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
    hidden var _choices as RunChoices;
    hidden var _selected as Number;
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
                out.add(new PairingLine(labels[i], Graphics.FONT_MEDIUM, Graphics.COLOR_WHITE).shrinks(Graphics.FONT_TINY).inTheMiddle());
            } else {
                out.add(new PairingLine(labels[i], Graphics.FONT_SMALL, Graphics.COLOR_LT_GRAY).shrinks(Graphics.FONT_TINY).inTheMiddle());
            }
        }
        return out;
    }
}

// A list longer than the display: three entries at a time, the selected one big and white in the middle, its
// neighbours small and grey. The keys go round, so the last entry is one key above the first. A selected entry that is too
// long for one line ("Mobility: Hip and back · 12 min") is taken apart: its kind small above the name, the rest below.
class ListChoiceView extends RunChoiceView {
    const TITLE_Y as Number = 40;
    const TITLE_FIRST_Y as Number = 82; // above the first entry, where no neighbour stands: close to it, as in a short menu
    const STEP as Number = 56;          // from one entry to the next
    const WIDTH as Number = 234;
    const SIDE_WIDTH as Number = 176;
    const TICK as Number = 18;          // the tick and its space

    function initialize(choices as RunChoices) {
        RunChoiceView.initialize(choices);
    }

    // The entry `offset` below the selected one (-1: above), or -1: none there. Nothing stands above the first entry
    // and below the last one, so the list shows where it begins and ends, although the keys go round.
    function neighbour(offset as Number) as Number {
        var index = _selected + offset;
        return index >= 0 && index < _choices.labels().size() ? index : -1;
    }

    function titleY() as Number {
        return neighbour(-1) < 0 ? TITLE_FIRST_Y : TITLE_Y;
    }

    function onUpdate(dc as Dc) as Void {
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_BLACK);
        dc.clear();
        if (dc has :setAntiAlias) {
            dc.setAntiAlias(true);
        }
        var title = _choices.title();
        if (title.length() > 0) {
            Instrument.text(dc, dc.getWidth() / 2, Instrument.scale(dc, titleY()), Graphics.FONT_TINY, Graphics.COLOR_ORANGE, title);
        }
        for (var offset = -1; offset <= 1; offset++) {
            var index = neighbour(offset);
            if (index >= 0) {
                entry(dc, index, offset);
            }
        }
        Instrument.keyArc(dc, false);
    }

    hidden function entry(dc as Dc, index as Number, offset as Number) as Void {
        var width = Instrument.scale(dc, offset == 0 ? WIDTH : SIDE_WIDTH);
        var ticked = _choices.ticked(index);
        var tick = ticked ? Instrument.scale(dc, TICK) : 0;
        var fonts = (offset == 0 ? [Graphics.FONT_MEDIUM, Graphics.FONT_SMALL, Graphics.FONT_TINY, Graphics.FONT_XTINY] : [Graphics.FONT_TINY, Graphics.FONT_XTINY]) as Array<Graphics.FontType>;
        var label = _choices.labels()[index];
        var y = dc.getHeight() / 2 + offset * Instrument.scale(dc, STEP);
        if (dc.getTextWidthInPixels(label, fonts[1]) > width - tick) {
            var parts = ListChoiceView.apart(label);
            label = offset == 0 ? parts[1] : parts[0] + (parts[0].length() > 0 ? ": " : "") + parts[1];
            if (offset == 0) {
                Instrument.text(dc, dc.getWidth() / 2, y - Instrument.scale(dc, 22), Graphics.FONT_XTINY, Instrument.LABEL, parts[0]);
                Instrument.text(dc, dc.getWidth() / 2, y + Instrument.scale(dc, 23), Graphics.FONT_XTINY, Instrument.LABEL, parts[2]);
            }
        }
        var font = PairingLayout.fitFont(dc, label, width - tick, fonts);
        var text = PairingLayout.ellipsize(dc, label, font, width - tick);
        var x = dc.getWidth() / 2 - (dc.getTextWidthInPixels(text, font) + tick) / 2;
        if (ticked) {
            var arm = Instrument.scale(dc, 5);
            dc.setColor(Instrument.OK, Graphics.COLOR_TRANSPARENT);
            dc.setPenWidth(Instrument.scale(dc, 3));
            dc.drawLine(x, y, x + arm, y + arm);
            dc.drawLine(x + arm, y + arm, x + 5 * arm / 2, y - arm);
            dc.setPenWidth(1);
        }
        dc.setColor(offset == 0 ? Graphics.COLOR_WHITE : Instrument.LABEL, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x + tick, y, font, text, Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    // "Kind: Name · Rest" as [Kind, Name, Rest]; what is not there is empty.
    static function apart(label as String) as Array<String> {
        var kind = "";
        var rest = "";
        var at = label.find(": ");
        if (at != null) {
            kind = label.substring(0, at) as String;
            label = label.substring((at as Number) + 2, label.length()) as String;
        }
        at = label.find(" · ");
        if (at != null) {
            rest = label.substring((at as Number) + 3, label.length()) as String;
            label = label.substring(0, at) as String;
        }
        return [kind, label, rest] as Array<String>;
    }

    function choiceAt(y as Number) as Number {
        var settings = System.getDeviceSettings();
        var half = settings.screenHeight * STEP / 520;
        var middle = settings.screenHeight / 2;
        if (y < middle - 3 * half || y > middle + 3 * half) {
            return -1;
        }
        return neighbour(y < middle - half ? -1 : (y > middle + half ? 1 : 0));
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
        var view = choices.view();
        WatchUi.pushView(view, new RunChoiceDelegate(choices, view), WatchUi.SLIDE_UP);
    }

    // The same place on the screen stack, the next question.
    function replaceChoices(choices as RunChoices) as Void {
        var view = choices.view();
        WatchUi.switchToView(view, new RunChoiceDelegate(choices, view), WatchUi.SLIDE_LEFT);
    }

    // The same place on the screen stack: a system list, or a screen with its keys.
    function replaceMenu(menu as WatchUi.Menu2, delegate as WatchUi.Menu2InputDelegate) as Void {
        WatchUi.switchToView(menu, delegate, WatchUi.SLIDE_IMMEDIATE);
    }

    function replaceView(screen as [WatchUi.Views, WatchUi.InputDelegates]) as Void {
        WatchUi.switchToView(screen[0], screen[1], WatchUi.SLIDE_LEFT);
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
