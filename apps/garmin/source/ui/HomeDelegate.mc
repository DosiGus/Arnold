import Toybox.Lang;
import Toybox.WatchUi;

// Buttons of the start screen. Not connected: as the pairing screen. Connected: START opens what the card recommends,
// DOWN the list with everything else, UP the same list at its end (the settings), UP held the settings at once.
class HomeDelegate extends PairingDelegate {
    private var _controller as PairingController;
    private var _sync as PlanSync;
    private var _picker as SessionPicker;
    private var _launcher as TrainingLauncher;
    private var _run as RunHome;

    function initialize(controller as PairingController, sync as PlanSync, picker as SessionPicker, launcher as TrainingLauncher, run as RunHome) {
        PairingDelegate.initialize(controller);
        _controller = controller;
        _sync = sync;
        _picker = picker;
        _launcher = launcher;
        _run = run;
        _run.training = launcher;
    }

    function pressStart() as Boolean {
        if (!_controller.isPaired()) {
            return PairingDelegate.pressStart();
        }
        openStop(_run.recommended(_sync, _picker));
        return true;
    }

    // Opens the thing on the card or an entry of the list.
    function openStop(stop as HomeStop) as Void {
        if (stop.kind == HomeStop.STOP_OPEN) {
            _launcher.begin(null);
        } else if (stop.kind == HomeStop.STOP_SETTINGS) {
            openMenu();
        } else if (stop.kind == HomeStop.STOP_STRENGTH) {
            var days = days();
            for (var i = 0; i < days.size(); i++) {
                if (((days[i] as Dictionary)["id"] as String).equals(stop.id)) {
                    openDay(days[i] as Dictionary);
                    return;
                }
            }
            _sync.start();   // no plan on the watch: ask for it again
        } else {
            startRun(stop);
        }
    }

    // The training days of the plan (entries of the directory), and which of them is next.
    function days() as Array {
        var dir = _sync.cache.directory();
        return dir == null ? [] as Array : (dir as Dictionary)["days"] as Array;
    }

    function nextDay() as Number {
        var index = _picker.selectedIndex(_sync.cache.directory());
        return index < 0 ? 0 : index;
    }

    // "Push A · 55 min"; a day that is not on the watch yet says so.
    function dayLabel(day as Dictionary) as String {
        var name = day["n"] as String;
        if (_sync.cache.dayState(day) == PlanCache.DAY_MISSING) {
            return name + " · " + HomeScreen.text(Rez.Strings.HomeDayNotLoaded);
        }
        return _run.withMinutes(name, day["m"] as Object or Null);
    }

    // Shows a training day from the stored copy; without one the plan is loaded again.
    function openDay(day as Dictionary) as Void {
        var body = _sync.cache.day(day["id"] as String);
        if (body == null) {
            _sync.start();
        } else if (_launcher.activeName() != null) {
            // One workout at a time: what happens to the open one is asked, never decided here.
            Ask.screens().openChoices(new OpenTrainingChoices(_launcher, body as Dictionary, Ask.screens()));
        } else {
            _launcher.begin(body);
        }
    }

    // A free run opens the pre-start screen at once; a planned run from its stored
    // prescription (without it the runs are loaded again).
    hidden function startRun(stop as HomeStop) as Void {
        if (stop.kind == HomeStop.STOP_CARDIO) {
            // Without a goal a note card (W5-07): the server does not take a recording, so none is made.
            if (stop.goal != null) {
                _run.cardioOpener.start(stop.goal as CardioGoal);
            }
        } else if (stop.kind == HomeStop.STOP_CARDIO_PICK) {
            _run.cardioOpener.pick(_run.openCardio(_sync));
        } else if (stop.kind == HomeStop.STOP_MOBILITY || stop.kind == HomeStop.STOP_MOBILITY_PICK) {
            startMobility(stop);
        } else if (stop.kind == HomeStop.STOP_RUN_RESUME) {
            _run.opener().resume();
        } else if (stop.kind == HomeStop.STOP_FREE) {
            _run.opener().open(new PreStartRequest(PreStartRequest.MODE_FREE, "", null).with(null, _run.sync.cache.healthConsent()));
        } else if (stop.kind == HomeStop.STOP_ZONE2) {
            _run.opener().open(new PreStartRequest(PreStartRequest.MODE_ZONE2, "", null).with(null, _run.sync.cache.healthConsent()));
        } else {
            var body = _run.sync.cache.prescription(stop.id);
            if (body != null) {
                var entry = _run.sync.cache.entry(stop.id);
                var minutes = entry == null ? null : (entry as Dictionary)["m"] as Object or Null;
                _run.opener().open(new PreStartRequest(PreStartRequest.MODE_PLANNED, stop.id, body).with(minutes instanceof Number ? minutes as Number : null, _run.sync.cache.healthConsent()));
            } else {
                _run.sync.start();
            }
        }
    }

    // MOB-008: a mobility row opens the preview of its routine (the player follows in MOB-009), the row
    // "Mobility" the short choice of all entries.
    hidden function startMobility(stop as HomeStop) as Void {
        var loader = _run.mobility;
        if (loader == null) {
            return;
        }
        var cache = (loader as MobilitySync).cache;
        if (stop.kind == HomeStop.STOP_MOBILITY_PICK) {
            _run.mobilityOpener.pick(cache);
        } else {
            _run.mobilityOpener.preview(cache, stop.id);
        }
    }

    function outboxSender() as OutboxSender or Null {
        return _launcher.sender();
    }

    function pressDown() as Boolean {
        return openList(false);
    }

    function pressUp() as Boolean {
        return openList(true);
    }

    hidden function openList(last as Boolean) as Boolean {
        if (!_controller.isPaired()) {
            return false;
        }
        var nav = Ask.screens();
        nav.openChoices(new HomeList(self, _run.list(_sync, _picker), nav, last));
        return true;
    }

    // The dots at the right edge open the settings on a watch without UP and DOWN; a tap at the bottom ("Other") opens
    // the list, any other tap is START.
    function touch(x as Number, y as Number) as Boolean {
        if (_controller.isPaired() && Touch.isMenuTap(x, y)) {
            return onMenu();
        }
        return _controller.isPaired() && Touch.isMoreTap(y) ? pressDown() : TouchDelegate.touch(x, y);
    }
}
