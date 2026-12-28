import Toybox.Lang;
import Toybox.WatchUi;

// Buttons of the pairing screen: START connects (or opens the menu when
// connected), BACK cancels a running pairing, MENU opens the settings.
class PairingDelegate extends TouchDelegate {
    private var _controller as PairingController;

    function initialize(controller as PairingController) {
        TouchDelegate.initialize();
        _controller = controller;
    }

    function pressStart() as Boolean {
        if (_controller.state == PairingController.STATE_UNPAIRED) {
            _controller.start();
        } else if (_controller.state == PairingController.STATE_READY) {
            openMenu();
        }
        return true;
    }

    function onMenu() as Boolean {
        if (_controller.state == PairingController.STATE_READY) {
            openMenu();
        }
        return true;
    }

    // BACK ends a running pairing and stays in the app; otherwise the app closes.
    function onBack() as Boolean {
        if (_controller.state == PairingController.STATE_PAIRING) {
            _controller.cancel();
            return true;
        }
        return false;
    }

    hidden function openMenu() as Void {
        if (_controller.isSigningOut()) {
            return;
        }
        WatchUi.pushView(SettingsMenu.root(_controller.accountLabel), new SettingsRootDelegate(_controller, outboxSender()), WatchUi.SLIDE_LEFT);
    }

    // The outbox, when the screen has one (the start screen does).
    function outboxSender() as OutboxSender or Null {
        return null;
    }
}

// The groups of the settings, and what the account group does.
class SettingsRootDelegate extends WatchUi.Menu2InputDelegate {
    private var _controller as PairingController;
    private var _sender as OutboxSender or Null;

    function initialize(controller as PairingController, sender as OutboxSender or Null) {
        Menu2InputDelegate.initialize();
        _controller = controller;
        _sender = sender;
    }

    function onSelect(item as WatchUi.MenuItem) as Void {
        if (KeyTest.took(item)) {
            return;
        }
        var id = item.getId();
        if (id == :account) {
            var pending = _sender == null ? 0 : Uploads.waiting(_sender as OutboxSender, Session.runSender(), Session.mobilitySender());
            WatchUi.pushView(SettingsMenu.account(pending), new AccountDelegate(_controller, _sender), WatchUi.SLIDE_LEFT);
            return;
        }
        var settings = new Settings(new KeyValueStore());
        var menu = id == :signals ? SettingsMenu.signals(settings) : SettingsMenu.run(settings);
        WatchUi.pushView(menu, new SettingsDelegate(settings), WatchUi.SLIDE_LEFT);
    }
}

// Both leave the settings as a whole: back to the start screen, which shows what happens.
class AccountDelegate extends WatchUi.Menu2InputDelegate {
    private var _controller as PairingController;
    private var _sender as OutboxSender or Null;

    function initialize(controller as PairingController, sender as OutboxSender or Null) {
        Menu2InputDelegate.initialize();
        _controller = controller;
        _sender = sender;
    }

    function onSelect(item as WatchUi.MenuItem) as Void {
        if (item.getId() == :sendNow) {
            if (_sender != null) {
                Uploads.sendNow(_sender as OutboxSender, Session.runSender(), Session.mobilitySender());
            }
            close();
        } else if (item.getId() == :signOut) {
            Ask.yesNo(Rez.Strings.SignOutConfirm, method(:onSignOut));
        }
    }

    function onSignOut(yes as Boolean) as Void {
        if (yes) {
            _controller.signOut();
            close();
        }
    }

    hidden function close() as Void {
        Ask.screens().pop();   // the account
        Ask.screens().pop();   // the groups
    }
}
