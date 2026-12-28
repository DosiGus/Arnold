import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// Writes down what the signals would have done.
(:test)
class ProbeSignals extends Signals {
    var vibrations as Number = 0;
    var tones as Number = 0;
    var outputs as Number = 0;

    function initialize(store as KeyValueStore or Null) {
        Signals.initialize(store);
    }

    function output(durationMs as Number, loud as Boolean, vibrate as Boolean, tone as Boolean) as Void {
        outputs++;
        if (vibrate) {
            vibrations++;
        }
        if (tone) {
            tones++;
        }
    }
}

(:test)
function settingsAreAllOnByDefault(logger as Logger) as Boolean {
    var settings = new Settings(new MemoryStore());
    Test.assert(settings.isOn(Settings.VIBRATION));
    Test.assert(settings.isOn(Settings.TONE));
    Test.assert(settings.isOn(Settings.WARNING));
    Test.assert(new Settings(null).isOn(Settings.TONE));
    return true;
}

(:test)
function settingsKeepEachSwitchOnItsOwn(logger as Logger) as Boolean {
    var store = new MemoryStore();
    var settings = new Settings(store);
    settings.set(Settings.TONE, false);
    Test.assert(settings.isOn(Settings.VIBRATION));
    Test.assert(!settings.isOn(Settings.TONE));
    Test.assert(settings.isOn(Settings.WARNING));
    settings.set(Settings.WARNING, false);
    settings.set(Settings.TONE, true);
    Test.assert(settings.isOn(Settings.TONE));
    Test.assert(!settings.isOn(Settings.WARNING));
    Test.assert(new Settings(store).isOn(Settings.VIBRATION));   // read again from the storage
    Test.assert(!new Settings(store).isOn(Settings.WARNING));    // still off after a "restart"
    return true;
}

(:test)
function settingsIgnoreDamagedValues(logger as Logger) as Boolean {
    var store = new MemoryStore();
    store.setValue(StoreKeys.SETTINGS, "kaputt");
    var settings = new Settings(store);
    Test.assert(settings.isOn(Settings.VIBRATION));
    settings.set(Settings.TONE, false);                          // the damaged entry is replaced
    Test.assert(!settings.isOn(Settings.TONE));
    store.setValue(StoreKeys.SETTINGS, { "vib" => 0, "tone" => "no", "warn" => false });
    Test.assert(settings.isOn(Settings.VIBRATION));              // not a Boolean: stays on
    Test.assert(settings.isOn(Settings.TONE));
    Test.assert(!settings.isOn(Settings.WARNING));
    return true;
}

(:test)
function signalsFollowTheSwitchesOneByOne(logger as Logger) as Boolean {
    var store = new MemoryStore();
    var signals = new ProbeSignals(store);
    signals.restOver();
    Test.assertEqual(1, signals.vibrations);
    Test.assertEqual(1, signals.tones);
    new Settings(store).set(Settings.VIBRATION, false);          // takes effect at once
    signals.restOver();
    Test.assertEqual(1, signals.vibrations);
    Test.assertEqual(2, signals.tones);
    new Settings(store).set(Settings.TONE, false);
    signals.restOver();
    Test.assertEqual(1, signals.vibrations);
    Test.assertEqual(2, signals.tones);
    Test.assertEqual(3, signals.outputs);                        // the call still happens, with both off
    return true;
}

(:test)
function signalsWarningHasItsOwnSwitch(logger as Logger) as Boolean {
    var store = new MemoryStore();
    var signals = new ProbeSignals(store);
    signals.warn();
    Test.assertEqual(1, signals.outputs);
    new Settings(store).set(Settings.WARNING, false);
    signals.warn();
    Test.assertEqual(1, signals.outputs);                        // warning gone
    signals.restOver();
    Test.assertEqual(2, signals.outputs);                        // end of rest still signals
    new Settings(store).set(Settings.WARNING, true);
    new Settings(store).set(Settings.VIBRATION, false);
    signals.warn();
    Test.assertEqual(3, signals.outputs);
    Test.assertEqual(2, signals.vibrations);                     // warn + first end: not the third
    return true;
}

(:test)
function settingsMenuShowsTheStoredSwitches(logger as Logger) as Boolean {
    var store = new MemoryStore();
    var settings = new Settings(store);
    settings.set(Settings.TONE, false);
    var menu = SettingsMenu.signals(settings);
    Test.assertEqual(0, menu.findItemById(Settings.VIBRATION));
    Test.assertEqual(1, menu.findItemById(Settings.TONE));
    Test.assertEqual(2, menu.findItemById(Settings.WARNING));
    var run = SettingsMenu.run(settings);
    Test.assertEqual(0, run.findItemById(Settings.KM_SIGNAL));
    Test.assertEqual(1, run.findItemById(Settings.AUTO_PAUSE));
    Test.assertEqual(2, run.findItemById(Settings.HR_ALARMS));
    var vib = menu.getItem(0) as WatchUi.ToggleMenuItem;
    var tone = menu.getItem(1) as WatchUi.ToggleMenuItem;
    var warn = menu.getItem(2) as WatchUi.ToggleMenuItem;
    Test.assert(vib.isEnabled());
    Test.assert(!tone.isEnabled());
    Test.assert(warn.isEnabled());
    return true;
}

(:test)
function settingsDelegateSavesAPressedSwitch(logger as Logger) as Boolean {
    var store = new MemoryStore();
    var settings = new Settings(store);
    var menu = SettingsMenu.signals(settings);
    var tone = menu.getItem(1) as WatchUi.ToggleMenuItem;
    tone.setEnabled(false);                                      // what the watch does on press
    new SettingsDelegate(settings).onSelect(tone);
    Test.assert(!new Settings(store).isOn(Settings.TONE));
    Test.assert(new Settings(store).isOn(Settings.VIBRATION));
    tone.setEnabled(true);
    new SettingsDelegate(settings).onSelect(tone);
    Test.assert(new Settings(store).isOn(Settings.TONE));
    return true;
}

(:test)
function runSettingsHaveTheirOwnDefaults(logger as Logger) as Boolean {
    // kilometre signal on, auto pause off, heart rate alarms on: without any stored entry, with none at all, and in the menu
    var settings = new Settings(new MemoryStore());
    Test.assert(settings.isOn(Settings.KM_SIGNAL));
    Test.assert(!settings.isOn(Settings.AUTO_PAUSE));
    Test.assert(settings.isOn(Settings.HR_ALARMS));
    Test.assert(!new Settings(null).isOn(Settings.AUTO_PAUSE));
    Test.assert(new Settings(null).isOn(Settings.KM_SIGNAL));
    var menu = SettingsMenu.run(settings);
    Test.assert((menu.getItem(0) as WatchUi.ToggleMenuItem).isEnabled());
    Test.assert(!(menu.getItem(1) as WatchUi.ToggleMenuItem).isEnabled());
    Test.assert((menu.getItem(2) as WatchUi.ToggleMenuItem).isEnabled());
    return true;
}

(:test)
function runSettingsAreSavedAndReadAgain(logger as Logger) as Boolean {
    var store = new MemoryStore();
    var settings = new Settings(store);
    settings.set(Settings.AUTO_PAUSE, true);
    settings.set(Settings.KM_SIGNAL, false);
    settings.set(Settings.HR_ALARMS, false);
    var again = new Settings(store);                             // read from the storage, as after a restart
    Test.assert(again.isOn(Settings.AUTO_PAUSE));
    Test.assert(!again.isOn(Settings.KM_SIGNAL));
    Test.assert(!again.isOn(Settings.HR_ALARMS));
    Test.assert(again.isOn(Settings.VIBRATION));                  // the strength switches stay as they were
    Test.assert(again.isOn(Settings.TONE));
    Test.assert(again.isOn(Settings.WARNING));
    settings.set(Settings.TONE, false);                           // a strength switch keeps the run switches
    Test.assert(new Settings(store).isOn(Settings.AUTO_PAUSE));
    Test.assert(!new Settings(store).isOn(Settings.KM_SIGNAL));
    settings.set(Settings.AUTO_PAUSE, false);
    Test.assert(!new Settings(store).isOn(Settings.AUTO_PAUSE));
    return true;
}

(:test)
function runSettingsFallBackToTheirDefaultWhenDamaged(logger as Logger) as Boolean {
    var store = new MemoryStore();
    store.setValue(StoreKeys.SETTINGS, { "vib" => false, "km" => "x", "ap" => 1, "hra" => null });
    var settings = new Settings(store);
    Test.assert(!settings.isOn(Settings.VIBRATION));
    Test.assert(settings.isOn(Settings.KM_SIGNAL));               // damaged: on
    Test.assert(!settings.isOn(Settings.AUTO_PAUSE));             // damaged: off, its default
    Test.assert(settings.isOn(Settings.HR_ALARMS));
    store.setValue(StoreKeys.SETTINGS, "kaputt");
    Test.assert(!settings.isOn(Settings.AUTO_PAUSE));
    return true;
}

(:test)
function settingsDelegateSavesAPressedRunSwitch(logger as Logger) as Boolean {
    var store = new MemoryStore();
    var settings = new Settings(store);
    var menu = SettingsMenu.run(settings);
    var pause = menu.getItem(1) as WatchUi.ToggleMenuItem;
    pause.setEnabled(true);
    new SettingsDelegate(settings).onSelect(pause);
    Test.assert(new Settings(store).isOn(Settings.AUTO_PAUSE));
    Test.assert(new Settings(store).isOn(Settings.KM_SIGNAL));
    return true;
}

// The groups: signals, run, account with its label. "Send now" is only there while something waits.
(:test)
function settingsHaveThreeGroups(logger as Logger) as Boolean {
    var root = SettingsMenu.root("Arnold · aaaa");
    Test.assertEqual(0, root.findItemById(:signals));
    Test.assertEqual(1, root.findItemById(:run));
    Test.assertEqual(2, root.findItemById(:account));
    Test.assert(root.getItem(3) == null);
    Expect.equal((root.getItem(2) as WatchUi.MenuItem).getSubLabel(), "Arnold · aaaa");
    Test.assertEqual(-1, SettingsMenu.account(0).findItemById(:sendNow));
    Test.assertEqual(0, SettingsMenu.account(0).findItemById(:signOut));
    Test.assertEqual(0, SettingsMenu.account(2).findItemById(:sendNow));
    Test.assertEqual(1, SettingsMenu.account(2).findItemById(:signOut));
    return true;
}

// Signing out asks, "No" leaves everything as it is; the yes signs out and closes the settings as a whole.
(:test)
function signingOutClosesTheSettings(logger as Logger) as Boolean {
    var rig = new PairingRig(false);
    rig.restartPaired();
    var nav = FakeRunNav.catchQuestions();
    var keys = new AccountDelegate(rig.controller, null);
    var item = new WatchUi.MenuItem("", null, :signOut, null);
    keys.onSelect(item);
    nav.choose(0);
    Test.assert(rig.controller.isPaired());
    Expect.equal(nav.count("pop"), 1);
    keys.onSelect(item);
    nav.choose(1);
    Expect.equal(nav.count("pop"), 4);
    rig.transport.respond(200, { "unpaired" => true });
    Test.assert(!rig.controller.isPaired());
    FakeRunNav.release();
    return true;
}
