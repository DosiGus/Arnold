import Toybox.Lang;
import Toybox.WatchUi;

// What the keys of the run display do (RUN-016). The logic lives here, without WatchUi, so tests press the keys
// and look at what the session and the navigation did; RunDelegate only passes the keys on.
//
//   START/STOP   pauses the run and opens the pause menu (Continue, Save, Discard with a question); Save leads to RunEndFlow
//   LAP (BACK)   a lap or the next segment; a timed or distance segment is ended only after a question
//   UP, DOWN     pages (RunView)
//   UP long      run settings (alarms muted, auto pause)
class RunController {
    var session as RunSession;
    private var _nav as RunNav;
    private var _afterPreStart as Boolean;
    private var _ticker as RunTicker or Null;
    private var _sender as RunSender or Null;
    private var _consentStore as KeyValueStore or Null;

    function initialize(runSession as RunSession, nav as RunNav, afterPreStart as Boolean, ticker as RunTicker or Null) {
        session = runSession;
        _nav = nav;
        _afterPreStart = afterPreStart;
        _ticker = ticker;
        _sender = null;
        _consentStore = null;
    }

    // The outbox the result goes to and the storage that says whether the heart rate may go with it (RUN-018).
    function useEnd(sender as RunSender or Null, store as KeyValueStore or Null) as RunController {
        _sender = sender;
        _consentStore = store;
        return self;
    }

    function onStart() as Void {
        if (session.isClosed() || session.state == RunSession.STATE_FINISHED) {
            return;
        }
        if (session.state == RunSession.STATE_RUNNING) {
            session.pause();
        }
        _nav.openChoices(new RunPauseChoices(self, _nav));
    }

    function onLap() as Void {
        var action = session.lapAction();
        if (action == RunSession.LAP_SKIP) {
            _nav.openChoices(new RunAskChoices(self, _nav, RunAskChoices.ACTION_SKIP));
        } else if (action != RunSession.LAP_NONE) {
            session.lapKey();
        }
    }

    function onSettings() as Void {
        if (session.isClosed() || session.state == RunSession.STATE_FINISHED) {
            return;
        }
        _nav.openChoices(new RunSettingsChoices(self, _nav));
    }

    // SAVE: the watch saves the activity; then the distance (treadmill), the effort and the summary (RunEndFlow).
    function save() as Void {
        var saved = session.save();
        stopTicker();
        _nav.pop();                                   // the pause menu
        var store = _consentStore;
        var consent = store != null && RunConsent.isOn(store as KeyValueStore);
        new RunEndFlow(session, saved, _afterPreStart, _sender, consent).begin(_nav);
    }

    // Yes to "Discard?": the run and its journal are gone, back to the start screen.
    function discard() as Void {
        session.discard();
        stopTicker();
        _nav.pop();                                   // the question
        _nav.pop();                                   // the pause menu
        _nav.leave(_afterPreStart);                   // the run display (and the pre-start screen)
    }

    // The drills from the pause menu: the run stands still while they are shown, then it goes on by itself.
    function drills() as Void {
        var part = session.drills;
        if (part == null) {
            return;
        }
        session.pause();    // also out of the auto pause, which would end by itself while jogging the drills
        session.takeDrills();
        _nav.guide(part as Dictionary, method(:drillsDone), _ticker, session.isMuted());
    }

    function drillsDone() as Void {
        if (_ticker != null) {
            (_ticker as RunTicker).follow(null);
        }
        session.resume();
        _nav.pop();
    }

    // Yes to "Skip segment?".
    function skip() as Void {
        session.nextSegment();
        _nav.pop();
    }

    hidden function stopTicker() as Void {
        if (_ticker != null) {
            (_ticker as RunTicker).stop();
        }
    }
}

class RunPauseChoices extends RunChoices {
    const CONTINUE as Number = 0;
    const SAVE as Number = 1;
    const DISCARD as Number = 2;
    const SETTINGS as Number = 3;   // only without UP and DOWN: there the settings have no key of their own

    private var _controller as RunController;
    private var _drills as String or Null;   // first line while the drills are due

    function initialize(controller as RunController, nav as RunNav) {
        RunChoices.initialize(nav);
        _controller = controller;
        _drills = controller.session.drillsDue() ? RunRoutine.drillsLabel(controller.session.drills as Dictionary) : null;
    }

    function title() as String {
        return HomeScreen.text(_controller.session.state == RunSession.STATE_AUTO_PAUSED ? Rez.Strings.RunAutoPaused : Rez.Strings.RunPaused);
    }

    function labels() as Array<String> {
        var out = [HomeScreen.text(Rez.Strings.RunContinue), HomeScreen.text(Rez.Strings.RunSave), HomeScreen.text(Rez.Strings.RunDiscard)] as Array<String>;
        if (Touch.only()) {
            out.add(HomeScreen.text(Rez.Strings.RunSettingsTitle));
        }
        return _drills == null ? out : ([_drills as String] as Array<String>).addAll(out);
    }

    function onChoose(line as Number) as Void {
        var index = _drills == null ? line : line - 1;
        if (index < 0) {
            _controller.drills();
        } else if (index == CONTINUE) {
            _controller.session.resume();
            _nav.pop();
        } else if (index == SAVE) {
            _controller.save();
        } else if (index == SETTINGS) {
            _controller.onSettings();
        } else {
            _nav.openChoices(new RunAskChoices(_controller, _nav, RunAskChoices.ACTION_DISCARD));
        }
    }
}

// "Discard this run?" / "Skip this segment?": No is selected first, so a stray press changes nothing.
class RunAskChoices extends RunChoices {
    enum Action {
        ACTION_DISCARD,
        ACTION_SKIP
    }

    private var _controller as RunController;
    private var _action as Number;

    function initialize(controller as RunController, nav as RunNav, action as Number) {
        RunChoices.initialize(nav);
        _controller = controller;
        _action = action;
    }

    function title() as String {
        return HomeScreen.text(_action == ACTION_DISCARD ? Rez.Strings.RunAskDiscard : Rez.Strings.RunAskSkip);
    }

    function labels() as Array<String> {
        return [HomeScreen.text(Rez.Strings.RunNo), HomeScreen.text(Rez.Strings.RunYes)] as Array<String>;
    }

    function onChoose(index as Number) as Void {
        if (index == 0) {
            _nav.pop();
        } else if (_action == ACTION_DISCARD) {
            _controller.discard();
        } else {
            _controller.skip();
        }
    }
}

// Run settings (UP long): alarms muted for this run, auto pause. Choosing a line switches it and the line says so.
class RunSettingsChoices extends RunChoices {
    private var _controller as RunController;

    function initialize(controller as RunController, nav as RunNav) {
        RunChoices.initialize(nav);
        _controller = controller;
    }

    function title() as String {
        return HomeScreen.text(Rez.Strings.RunSettingsTitle);
    }

    function labels() as Array<String> {
        var session = _controller.session;
        return [
            HomeScreen.text(session.isMuted() ? Rez.Strings.RunMuteOn : Rez.Strings.RunMuteOff),
            HomeScreen.text(session.autoPauseOn() ? Rez.Strings.RunAutoOn : Rez.Strings.RunAutoOff)
        ] as Array<String>;
    }

    function onChoose(index as Number) as Void {
        var session = _controller.session;
        if (index == 0) {
            session.setMuted(!session.isMuted());
        } else {
            session.setAutoPause(!session.autoPauseOn());
        }
    }
}

// The keys of the run display, handed to the controller.
class RunDelegate extends TouchDelegate {
    private var _controller as RunController;
    private var _view as RunView;

    function initialize(controller as RunController, view as RunView) {
        TouchDelegate.initialize();
        _controller = controller;
        _view = view;
    }

    function pressStart() as Boolean {
        _controller.onStart();
        return true;
    }

    // The lap key of the Forerunners; the watches without one (fenix) use BACK, as Garmin's own run does.
    function onKey(event as WatchUi.KeyEvent) as Boolean {
        if (event.getKey() == WatchUi.KEY_LAP) {
            _controller.onLap();
            return true;
        }
        return TouchDelegate.onKey(event);
    }

    function onBack() as Boolean {
        _controller.onLap();
        return true;
    }

    function pressDown() as Boolean {
        _view.movePage(1);
        WatchUi.requestUpdate();
        return true;
    }

    function pressUp() as Boolean {
        _view.movePage(-1);
        WatchUi.requestUpdate();
        return true;
    }

    function onMenu() as Boolean {
        _controller.onSettings();
        return true;
    }

    // A tap in the rain or with a sleeve must not pause the run.
    function touch(x as Number, y as Number) as Boolean {
        return true;
    }
}
