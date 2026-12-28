import Toybox.Lang;
import Toybox.WatchUi;

// The settings (GAR-B3-08, RUN-025) in groups: signals (vibration, tone, the warning before the end of a rest), run
// (kilometre signal, auto pause, heart rate alarms) and the account (send now, sign out).
// A switch is saved the moment it is pressed.
module SettingsMenu {
    function root(account as String) as WatchUi.Menu2 {
        var menu = new WatchUi.Menu2({ :title => HomeScreen.text(Rez.Strings.MenuSettings) });
        menu.addItem(new WatchUi.MenuItem(HomeScreen.text(Rez.Strings.SetSignals), null, :signals, null));
        menu.addItem(new WatchUi.MenuItem(HomeScreen.text(Rez.Strings.CardRun), null, :run, null));
        menu.addItem(new WatchUi.MenuItem(HomeScreen.text(Rez.Strings.SetAccount), account, :account, null));
        KeyTest.addTo(menu);
        return menu;
    }

    function signals(settings as Settings) as WatchUi.Menu2 {
        var menu = new WatchUi.Menu2({ :title => HomeScreen.text(Rez.Strings.SetSignals) });
        toggle(menu, settings, Rez.Strings.SetVibration, Settings.VIBRATION);
        toggle(menu, settings, Rez.Strings.SetTone, Settings.TONE);
        toggle(menu, settings, Rez.Strings.SetWarning, Settings.WARNING);
        return menu;
    }

    function run(settings as Settings) as WatchUi.Menu2 {
        var menu = new WatchUi.Menu2({ :title => HomeScreen.text(Rez.Strings.CardRun) });
        toggle(menu, settings, Rez.Strings.SetKmSignal, Settings.KM_SIGNAL);
        toggle(menu, settings, Rez.Strings.SetAutoPause, Settings.AUTO_PAUSE);
        toggle(menu, settings, Rez.Strings.SetHrAlarms, Settings.HR_ALARMS);
        return menu;
    }

    function account(pending as Number) as WatchUi.Menu2 {
        var menu = new WatchUi.Menu2({ :title => HomeScreen.text(Rez.Strings.SetAccount) });
        if (pending > 0) {
            menu.addItem(new WatchUi.MenuItem(HomeScreen.text(Rez.Strings.MenuSendNow), null, :sendNow, null));
        }
        menu.addItem(new WatchUi.MenuItem(HomeScreen.text(Rez.Strings.MenuSignOut), null, :signOut, null));
        return menu;
    }

    function toggle(menu as WatchUi.Menu2, settings as Settings, label as ResourceId, id as String) as Void {
        var words = { :enabled => HomeScreen.text(Rez.Strings.SetOn), :disabled => HomeScreen.text(Rez.Strings.SetOff) };
        menu.addItem(new WatchUi.ToggleMenuItem(HomeScreen.text(label), words, id, settings.isOn(id), null));
    }
}

class SettingsDelegate extends WatchUi.Menu2InputDelegate {
    private var _settings as Settings;

    function initialize(settings as Settings) {
        Menu2InputDelegate.initialize();
        _settings = settings;
    }

    function onSelect(item as WatchUi.MenuItem) as Void {
        if (item instanceof WatchUi.ToggleMenuItem) {
            _settings.set(item.getId() as String, (item as WatchUi.ToggleMenuItem).isEnabled());
        }
    }

    function onBack() as Void {
        WatchUi.popView(WatchUi.SLIDE_RIGHT);
    }
}
