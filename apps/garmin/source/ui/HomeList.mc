import Toybox.Lang;

// The list behind the card of the start screen (RunHome.list). START opens the selected entry and closes the list, so
// BACK leads from there to the card. "Strength: other day" takes the place of the list; BACK there returns to it.
class HomeList extends RunChoices {
    private var _home as HomeDelegate;
    private var _rows as Array<HomeStop>;
    private var _first as Number;

    // `last`: opened with UP, the last entry is selected.
    function initialize(home as HomeDelegate, rows as Array<HomeStop>, nav as RunNav, last as Boolean) {
        RunChoices.initialize(nav);
        _home = home;
        _rows = rows;
        _first = last ? rows.size() - 1 : 0;
    }

    function view() as RunChoiceView {
        return new ListChoiceView(self);
    }

    function first() as Number {
        return _first;
    }

    function labels() as Array<String> {
        var out = [] as Array<String>;
        for (var i = 0; i < _rows.size(); i++) {
            out.add(_rows[i].text);
        }
        return out;
    }

    function ticked(index as Number) as Boolean {
        return _rows[index].done;
    }

    function onChoose(index as Number) as Void {
        _first = index;
        if (_rows[index].kind == HomeStop.STOP_DAYS) {
            _nav.replaceChoices(new HomeDays(_home, self, _nav));
            return;
        }
        _nav.pop();
        _home.openStop(_rows[index]);
    }
}

// The strength days of the plan, the next one selected.
class HomeDays extends RunChoices {
    private var _home as HomeDelegate;
    private var _back as RunChoices;
    private var _days as Array;

    function initialize(home as HomeDelegate, back as RunChoices, nav as RunNav) {
        RunChoices.initialize(nav);
        _home = home;
        _back = back;
        _days = home.days();
    }

    function view() as RunChoiceView {
        return new ListChoiceView(self);
    }

    function title() as String {
        return HomeScreen.text(Rez.Strings.CardStrength);
    }

    function first() as Number {
        return _home.nextDay();
    }

    function labels() as Array<String> {
        var out = [] as Array<String>;
        for (var i = 0; i < _days.size(); i++) {
            out.add(_home.dayLabel(_days[i] as Dictionary));
        }
        return out;
    }

    function onChoose(index as Number) as Void {
        _nav.pop();
        _home.openDay(_days[index] as Dictionary);
    }

    function onCancel() as Void {
        _nav.replaceChoices(_back);
    }
}
