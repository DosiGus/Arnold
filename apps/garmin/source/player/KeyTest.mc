import Toybox.Lang;
import Toybox.WatchUi;

// The key test: "Set done on BACK" as a switch, off by default. It exists only in the build of keytest.jungle, which
// talks to the real server; every other build has the empty half below and not even the text of the switch.
(:keyTest)
module KeyTest {
    const KEY as String = "keytest";

    var store as KeyValueStore or Null = null;   // tests

    function isOn() as Boolean {
        var stored = values().getValue(KEY);
        return stored instanceof Boolean && stored as Boolean;   // damaged or missing: off
    }

    function set(on as Boolean) as Void {
        values().setValue(KEY, on);
    }

    // The switch below the groups of the settings.
    function addTo(menu as WatchUi.Menu2) as Void {
        var words = { :enabled => HomeScreen.text(Rez.Strings.KeyTestBack), :disabled => HomeScreen.text(Rez.Strings.KeyTestStart) };
        menu.addItem(new WatchUi.ToggleMenuItem(HomeScreen.text(Rez.Strings.KeyTest), words, KEY, isOn(), null));
    }

    // True if the pressed item was the switch.
    function took(item as WatchUi.MenuItem) as Boolean {
        if (!(item instanceof WatchUi.ToggleMenuItem)) {
            return false;
        }
        set((item as WatchUi.ToggleMenuItem).isEnabled());
        return true;
    }

    function values() as KeyValueStore {
        if (store == null) {
            store = new KeyValueStore();
        }
        return store as KeyValueStore;
    }
}

(:keyStandard)
module KeyTest {
    function isOn() as Boolean {
        return false;
    }

    function addTo(menu as WatchUi.Menu2) as Void {
    }

    function took(item as WatchUi.MenuItem) as Boolean {
        return false;
    }
}
