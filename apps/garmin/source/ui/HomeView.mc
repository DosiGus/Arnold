import Toybox.Graphics;
import Toybox.Lang;
import Toybox.WatchUi;

// Start screen (UMSETZUNG 7.3, PRD P-01 to P-06): the next training day with
// its exercise count, estimated duration and the age of the plan. Before the
// watch is connected it shows the pairing screens. The plan is shown from the
// stored copy at once and refreshed in the background.
class HomeView extends WatchUi.View {
    private var _controller as PairingController;
    private var _sync as PlanSync;
    private var _picker as SessionPicker;
    private var _clock as PairingClock;
    private var _launcher as TrainingLauncher;
    private var _run as RunHome;
    private var _held as Number = 0;   // trainings on the watch that belong to another account (not sent)

    function initialize(controller as PairingController, sync as PlanSync, picker as SessionPicker, launcher as TrainingLauncher, run as RunHome) {
        View.initialize();
        _controller = controller;
        _sync = sync;
        _picker = picker;
        _launcher = launcher;
        _run = run;
        _clock = new PairingClock();
    }

    function onShow() as Void {
        _controller.setObserver(method(:onChanged));
        _sync.setObserver(method(:onChanged));
        _run.sync.setObserver(method(:onChanged));
        var mobility = _run.mobility;
        if (mobility != null) {
            (mobility as MobilitySync).setObserver(method(:onChanged));
        }
        _launcher.sender().setObserver(method(:onSendChanged));
        Session.mobilitySender().setObserver(method(:onChanged));   // a sent routine leaves the top of the start screen
        syncIfNeeded();
        _held = 0;
        if (_controller.isPaired()) {
            var store = new KeyValueStore();
            OwnerPrompts.check(store, _controller.accountLabel, _clock.nowSeconds());
            _held = HeldTrainings.count(store, Owners.OWNER_FOREIGN) + HeldTrainings.count(store, Owners.OWNER_UNKNOWN);
            CardioHandover.recoverOnOpen();   // a cardio session the app lost goes into the outbox first
            _launcher.sender().sendAll();   // workouts that are still waiting go out when the app opens
            RunHandover.recoverOnOpen();    // runs that are still waiting go out too (RUN-018)
            MobilityHandover.recoverOnOpen();   // a routine the app lost, and the results that are still waiting (MOB-010)
            SyncPrompts.check(_launcher.sender());
            SyncPrompts.checkStale(_launcher.sender(), _clock.nowSeconds());
        }
    }

    function onSendChanged() as Void {
        WatchUi.requestUpdate();
        SyncPrompts.check(_launcher.sender());
    }

    function onHide() as Void {
        _controller.setObserver(null);
        _sync.setObserver(null);
        _run.sync.setObserver(null);
        var mobility = _run.mobility;
        if (mobility != null) {
            (mobility as MobilitySync).setObserver(null);
        }
        _launcher.sender().setObserver(null);
        Session.mobilitySender().setObserver(null);
    }

    function onChanged() as Void {
        syncIfNeeded();
        WatchUi.requestUpdate();
    }

    function onUpdate(dc as Dc) as Void {
        var running = _launcher.activeName();
        var pending = _launcher.sender().pendingCount();
        if (_controller.isPaired() && running != null) {
            Instrument.draw(dc, HomeCards.heldLine(HomeCards.resume(running as String, pending), pending, _held));
        } else if (_controller.isPaired()) {
            Instrument.draw(dc, HomeCards.heldLine(HomeCards.selected(_sync, _run, _picker, _clock.nowSeconds(), pending), pending, _held));
        } else {
            PairingLayout.draw(dc, PairingScreen.lines(dc, _controller));
        }
        if (_controller.isPaired()) {
            Touch.drawMenuDots(dc);
        }
    }

    // Loads the plan when the app opens and after connecting (again).
    hidden function syncIfNeeded() as Void {
        if (!_controller.isPaired()) {
            return;
        }
        if (_sync.state == PlanSync.SYNC_IDLE || (_sync.state == PlanSync.SYNC_FAILED && _sync.problem == PlanSync.PROBLEM_AUTH)) {
            _sync.start();
        }
        if (_run.sync.state == RunSync.RUN_IDLE || (_run.sync.state == RunSync.RUN_FAILED && _run.sync.problem == RunSync.RUN_PROBLEM_AUTH)) {
            _run.sync.start();
        }
        // MOB-008: also when the server has no mobility (404), the state is then DONE and it is not asked again.
        var mobility = _run.mobility;
        if (mobility != null) {
            var loader = mobility as MobilitySync;
            if (loader.state == MobilitySync.MOB_IDLE || (loader.state == MobilitySync.MOB_FAILED && loader.problem == MobilitySync.MOB_PROBLEM_AUTH)) {
                loader.start();
            }
        }
    }
}

// Texts of the start screen and the screens while the plan is missing. Texts come from the string resources.
module HomeScreen {

    function text(id as ResourceId) as String {
        return WatchUi.loadResource(id) as String;
    }

    // How current the plan is, or what the watch is doing about it.
    function statusLine(sync as PlanSync, now as Number) as PairingLine {
        var gray = Instrument.LABEL;
        var alert = Instrument.WARN;
        if (sync.isPhoneMissing()) {
            return new PairingLine(text(Rez.Strings.HomeNoPhone), Graphics.FONT_XTINY, alert);
        }
        if (sync.state == PlanSync.SYNC_LOADING) {
            return new PairingLine(text(Rez.Strings.HomeUpdating), Graphics.FONT_XTINY, gray);
        }
        var fetched = sync.cache.fetchedAt();
        var age = ageText(fetched == null ? 0 : now - (fetched as Number));
        var offline = sync.state == PlanSync.SYNC_FAILED && sync.problem == PlanSync.PROBLEM_UNREACHABLE;
        var template = text(offline ? Rez.Strings.HomePlanAgeOffline : Rez.Strings.HomePlanAge);
        return new PairingLine(Lang.format(template, [age]), Graphics.FONT_XTINY, offline ? alert : gray);
    }

    function lines(dc as Dc, sync as PlanSync, picker as SessionPicker, now as Number) as Array<PairingLine> {
        var white = Graphics.COLOR_WHITE;
        var gray = Instrument.LABEL;
        var alert = Instrument.WARN;
        var out = [] as Array<PairingLine>;
        var dir = sync.cache.directory();
        if (dir == null) {
            return noPlanLines(sync);
        }
        var day = picker.selectedDay(dir) as Dictionary;
        out.add(statusLine(sync, now));
        var index = picker.selectedIndex(dir);
        var count = ((dir as Dictionary)["days"] as Array).size();
        out.add(new PairingLine(day["n"] as String, Graphics.FONT_MEDIUM, white));
        out.add(new PairingLine(exercisesText(day), Graphics.FONT_SMALL, gray));
        var minutes = minutesText(day);
        if (minutes != null) {
            out.add(new PairingLine(minutes as String, Graphics.FONT_SMALL, gray));
        }
        if (sync.cache.dayState(day) == PlanCache.DAY_MISSING) {
            out.add(new PairingLine(text(Rez.Strings.HomeDayNotLoaded), Graphics.FONT_XTINY, alert));
        } else if (picker.isNextDay(dir)) {
            out.add(new PairingLine(text(Rez.Strings.HomeNext), Graphics.FONT_XTINY, white));
            out.add(new PairingLine(text(Rez.Strings.HomeStartHint), Graphics.FONT_XTINY, gray));
        } else {
            out.add(new PairingLine(Lang.format(text(Rez.Strings.HomeDayOf), [index + 1, count]), Graphics.FONT_XTINY, gray));
            out.add(new PairingLine(text(Rez.Strings.HomeStartHint), Graphics.FONT_XTINY, gray));
        }
        return out;
    }

    // "1 workout waiting": workouts saved on the watch that the server has not confirmed yet (PRD S-05).
    function withPending(lines as Array<PairingLine>, pending as Number) as Array<PairingLine> {
        if (pending > 0) {
            lines.add(new PairingLine(Lang.format(text(pending == 1 ? Rez.Strings.HomePending : Rez.Strings.HomePendingMany), [pending]), Graphics.FONT_XTINY, Instrument.WARN));
        }
        return lines;
    }

    // Nothing stored: loading, or why there is no plan.
    function noPlanLines(sync as PlanSync) as Array<PairingLine> {
        var white = Graphics.COLOR_WHITE;
        var gray = Instrument.LABEL;
        var alert = Instrument.WARN;
        var out = [] as Array<PairingLine>;
        if (sync.state == PlanSync.SYNC_FAILED || sync.state == PlanSync.SYNC_DONE) {
            if (sync.problem == PlanSync.PROBLEM_NO_PLAN) {
                out.add(new PairingLine(text(Rez.Strings.HomeNoPlan), Graphics.FONT_MEDIUM, alert));
                out.add(new PairingLine(text(Rez.Strings.HomeNoPlanHint), Graphics.FONT_XTINY, gray));
            } else if (sync.problem == PlanSync.PROBLEM_SETUP) {
                out.add(new PairingLine(text(Rez.Strings.HomeSetup), Graphics.FONT_MEDIUM, alert));
                out.add(new PairingLine(text(Rez.Strings.HomeSetupHint), Graphics.FONT_XTINY, gray));
            } else if (sync.problem == PlanSync.PROBLEM_UPGRADE) {
                out.add(new PairingLine(text(Rez.Strings.PairUpgrade), Graphics.FONT_MEDIUM, alert));
                out.add(new PairingLine(text(Rez.Strings.PairUpgradeHint), Graphics.FONT_XTINY, gray));
            } else {
                out.add(new PairingLine(text(Rez.Strings.HomeNoPlanLoaded), Graphics.FONT_MEDIUM, alert));
                out.add(new PairingLine(text(Rez.Strings.PairPhone), Graphics.FONT_XTINY, gray));
                out.add(new PairingLine(text(Rez.Strings.PairRetry), Graphics.FONT_SMALL, white));
            }
            return out;
        }
        out.add(new PairingLine(text(sync.isPhoneMissing() ? Rez.Strings.HomeNoPhone : Rez.Strings.HomeLoading), Graphics.FONT_SMALL, sync.isPhoneMissing() ? alert : white));
        return out;
    }

    // "6 exercises"
    function exercisesText(day as Dictionary) as String {
        var count = day["c"] as Number;
        return Lang.format(text(count == 1 ? Rez.Strings.HomeExerciseOne : Rez.Strings.HomeExercises), [count]);
    }

    // "55 min"; null when the server does not know the duration (unknown stays unknown).
    function minutesText(day as Dictionary) as String or Null {
        var minutes = day["m"];
        if (minutes instanceof Number) {
            return Lang.format(text(Rez.Strings.HomeMinutes), [minutes as Number]);
        }
        return null;
    }

    // "2 h ago", "3 d ago"
    function ageText(seconds as Number) as String {
        var age = seconds > 0 ? seconds : 0;
        if (age < 60) {
            return text(Rez.Strings.AgeNow);
        }
        if (age < 3600) {
            return Lang.format(text(Rez.Strings.AgeMinutes), [age / 60]);
        }
        if (age < 172800) {
            return Lang.format(text(Rez.Strings.AgeHours), [age / 3600]);
        }
        return Lang.format(text(Rez.Strings.AgeDays), [age / 86400]);
    }
}

// The start screen in the Instrument design: one card per row of RunHome, UP and DOWN turn them,
// dots at the left edge say which one is shown. START opens the card; the short arc points at the button.
// The cards are plain data (no dc), so tests read them.
module HomeCards {

    // The card of the selected row.
    function selected(sync as PlanSync, run as RunHome, picker as SessionPicker, now as Number, pending as Number) as InstrumentFace {
        var rows = run.stops(sync, picker);
        var index = run.selectedIndex(rows, sync);
        var f = face(rows[index], sync, picker, now, pending);
        f.pages = rows.size();
        f.page = index;
        return f;
    }

    function face(stop as HomeStop, sync as PlanSync, picker as SessionPicker, now as Number, pending as Number) as InstrumentFace {
        var f = new InstrumentFace();
        f.startMark = true;
        var kind = stop.kind;
        if (kind == HomeStop.STOP_STRENGTH) {
            strength(f, stop, sync, picker, now);
        } else if (kind == HomeStop.STOP_RUN) {
            timed(f, today(Rez.Strings.CardRun), stop);
        } else if (kind == HomeStop.STOP_CARDIO) {
            cardio(f, stop);
        } else if (kind == HomeStop.STOP_CARDIO_PICK) {
            word(f, HomeScreen.text(Rez.Strings.CardioFree), HomeScreen.text(Rez.Strings.CardCardio));
        } else if (kind == HomeStop.STOP_MOBILITY) {
            timed(f, HomeScreen.text(stop.morning ? Rez.Strings.CardMorning : Rez.Strings.HomeMobPick), stop);
        } else if (kind == HomeStop.STOP_MOBILITY_PICK) {
            word(f, HomeScreen.text(Rez.Strings.CardMore), HomeScreen.text(Rez.Strings.HomeMobPick));
        } else if (kind == HomeStop.STOP_FREE) {
            word(f, HomeScreen.text(Rez.Strings.HomeFreeRun), HomeScreen.text(Rez.Strings.HomeFreeOpen));
        } else if (kind == HomeStop.STOP_ZONE2) {
            word(f, HomeScreen.text(Rez.Strings.HomeFreeRun), HomeScreen.text(Rez.Strings.HomeFreeZone2));
        } else {
            word(f, HomeScreen.text(Rez.Strings.CardRun), HomeScreen.text(Rez.Strings.HomeRunResume));
        }
        pendingLine(f, pending);
        return f;
    }

    // A workout is running (or was interrupted): its card, START continues it.
    function resume(name as String, pending as Number) as InstrumentFace {
        var f = new InstrumentFace();
        f.startMark = true;
        word(f, HomeScreen.text(Rez.Strings.HomeResume), name);
        f.bottom = HomeScreen.text(Rez.Strings.HomeResumeHint);
        f.bottomColor = Graphics.COLOR_WHITE;
        pendingLine(f, pending);
        return f;
    }

    // "Today · Strength" (on a rest day the day it is planned for), the day's name, exercises | minutes, a ring of one dark segment per exercise,
    // how current the plan is at the bottom. Without a stored plan: why, and what to do.
    function strength(f as InstrumentFace, stop as HomeStop, sync as PlanSync, picker as SessionPicker, now as Number) as Void {
        var dir = sync.cache.directory();
        if (dir == null) {
            missing(f, sync);
            return;
        }
        var day = picker.selectedDay(dir) as Dictionary;
        training(f, stop.name, day["c"] as Number, stop.minutes);
        if (!stop.head.equals("")) {
            f.top = [stop.head] as Array<String>;
        }
        if (sync.cache.dayState(day) == PlanCache.DAY_MISSING) {
            f.bottom = HomeScreen.text(Rez.Strings.HomeDayNotLoaded);
            f.bottomColor = Instrument.WARN;
        } else {
            var status = HomeScreen.statusLine(sync, now);
            f.bottom = status.text;
            f.bottomColor = status.color;
        }
    }

    // The training's face without the bottom line: its name, exercises | minutes ("–" when unknown), a dark ring.
    function training(f as InstrumentFace, name as String or Null, count as Number, minutes as Number or Null) as Void {
        f.top = [today(Rez.Strings.CardStrength)] as Array<String>;
        f.title = name;
        f.left = count.toString();
        f.leftUnit = HomeScreen.text(count == 1 ? Rez.Strings.CardExerciseOne : Rez.Strings.CardExercises);
        f.right = minutes == null ? SetScreen.DASH : (minutes as Number).toString();
        f.rightUnit = HomeScreen.text(Rez.Strings.CardMinutes);
        f.ring = InstrumentFace.RING_SEGMENTS;
        f.segments = count;
        f.done = -1;   // all still to come: dark
    }

    // No plan stored: loading, no plan, setup open, a newer app needed, or not loaded (START tries again).
    function missing(f as InstrumentFace, sync as PlanSync) as Void {
        f.top = [HomeScreen.text(Rez.Strings.CardStrength)] as Array<String>;
        var lines = HomeScreen.noPlanLines(sync);
        f.center = lines[0].text;
        f.centerColor = lines[0].color;
        if (lines.size() > 1) {
            f.bottom = lines[1].text;
            f.bottomColor = lines[1].color;
        }
    }

    // A run or a routine: the minutes as the one big value and the name under it; unknown minutes: the name alone.
    function timed(f as InstrumentFace, head as String, stop as HomeStop) as Void {
        f.top = [head] as Array<String>;
        var name = stop.name == null ? stop.text : stop.name as String;
        if (stop.minutes == null) {
            f.center = name;
        } else {
            f.hero = (stop.minutes as Number).toString();
            f.sub = name;
            f.bottom = HomeScreen.text(Rez.Strings.CardGo);
        }
        f.ring = InstrumentFace.RING_TIME;   // the dark track alone: nothing has run yet
    }

    // W5-07: a cardio session: the minutes as the one big value, "min · Bike" under it and the intensity at the bottom.
    // The START arc only when START records it.
    function cardio(f as InstrumentFace, stop as HomeStop) as Void {
        f.top = [stop.head] as Array<String>;
        f.startMark = stop.goal != null;
        f.hero = (stop.minutes as Number).toString();
        f.sub = HomeScreen.text(Rez.Strings.CardMinutes) + " · " + (stop.name as String);
        if (!stop.detail.equals("")) {
            f.bottom = stop.detail;
        }
        f.ring = InstrumentFace.RING_TIME;
    }

    // A card that names itself: a grey line and one word in the middle.
    function word(f as InstrumentFace, head as String, name as String) as Void {
        f.top = [head] as Array<String>;
        f.center = name;
    }

    // "Today · Run"
    function today(id as ResourceId) as String {
        return HomeScreen.text(Rez.Strings.HomeToday) + " · " + HomeScreen.text(id);
    }

    // Workouts waiting to be sent take the bottom line, in the colour of attention.
    function pendingLine(f as InstrumentFace, pending as Number) as Void {
        if (pending > 0) {
            f.bottom = Lang.format(HomeScreen.text(pending == 1 ? Rez.Strings.HomePending : Rez.Strings.HomePendingMany), [pending]);
            f.bottomColor = Instrument.WARN;
        }
    }

    // Trainings of another account wait on the watch and are not sent: said at the bottom when nothing of the
    // connected account waits.
    function heldLine(f as InstrumentFace, pending as Number, held as Number) as InstrumentFace {
        if (pending == 0 && held > 0) {
            f.bottom = Lang.format(HomeScreen.text(Rez.Strings.HomeHeld), [held]);
            f.bottomColor = Instrument.WARN;
        }
        return f;
    }

    // All texts of a card in one string (tests and the debug log).
    function joined(f as InstrumentFace) as String {
        var out = "";
        for (var i = 0; i < f.top.size(); i++) {
            out += f.top[i] + "|";
        }
        var parts = [f.title, f.center, f.left, f.leftUnit, f.right, f.rightUnit, f.hero, f.sub, f.bottom] as Array<String or Null>;
        for (var j = 0; j < parts.size(); j++) {
            if (parts[j] != null && !(parts[j] as String).equals("")) {
                out += (parts[j] as String) + "|";
            }
        }
        for (var k = 0; k < f.body.size(); k++) {
            out += f.body[k] + "|";
        }
        return out;
    }
}

// W5-07: the words of a cardio card, from the string resources. A value this app does not know is shown
// as the plain word "Cardio" (modality) or left out (intensity), never as the raw code.
module CardioText {

    function modality(code as String) as String {
        if (code.equals("bike")) {
            return HomeScreen.text(Rez.Strings.CardioBike);
        } else if (code.equals("cross_trainer")) {
            return HomeScreen.text(Rez.Strings.CardioCross);
        } else if (code.equals("rowing")) {
            return HomeScreen.text(Rez.Strings.CardioRowing);
        } else if (code.equals("walking")) {
            return HomeScreen.text(Rez.Strings.CardioWalking);
        }
        return HomeScreen.text(Rez.Strings.CardCardio);
    }

    function intensity(code as String) as String {
        if (code.equals("easy")) {
            return HomeScreen.text(Rez.Strings.CardioEasy);
        } else if (code.equals("moderate")) {
            return HomeScreen.text(Rez.Strings.CardioModerate);
        } else if (code.equals("hard")) {
            return HomeScreen.text(Rez.Strings.CardioHard);
        }
        return "";
    }
}

// The views of the app: the start screen and its buttons, sharing one day picker.
module HomeFlow {
    function views() as [WatchUi.Views, WatchUi.InputDelegates] {
        var picker = new SessionPicker();
        var sync = Session.planSync();
        var launcher = Session.launcher();
        var run = new RunHome(Session.runSync(), new PairingClock(), new PreStartLauncher());
        run.journal = new RunJournal(new KeyValueStore());
        run.mobility = Session.mobilitySync();
        return [new HomeView(Session.pairing(), sync, picker, launcher, run), new HomeDelegate(Session.pairing(), sync, picker, launcher, run)];
    }
}
