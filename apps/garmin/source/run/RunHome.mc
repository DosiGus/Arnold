import Toybox.Lang;
import Toybox.WatchUi;

// One thing the start screen offers: the training of the plan, a planned run of today,
// or a free run (open, or in zone 2). UP and DOWN move between them, START opens one.
class HomeStop {
    enum Kind {
        STOP_RUN_RESUME,   // a run that was interrupted (crash, forced exit): "Resume run"
        STOP_STRENGTH,
        STOP_RUN,
        STOP_FREE,
        STOP_ZONE2,
        STOP_MOBILITY,       // a mobility routine of today (id = session id); the open morning routine comes first
        STOP_MOBILITY_PICK,  // the row "Mobility": a short choice of all entries of the plan
        STOP_CARDIO,         // W5-07: a cardio session of the plan; START records it (`goal`), without `goal` it is a note
        STOP_CARDIO_PICK,    // free cardio: the open sessions of the week and the devices
        STOP_OPEN            // a strength workout that is still open: "Continue: Push A"
    }

    enum Due {
        DUE_TODAY,    // its weekday is today, or the plan names no weekday
        DUE_OPEN,     // its weekday has passed this week and it was not done
        DUE_LATER     // another day comes first: this is a rest day for strength
    }

    var kind as Number;
    var id as String;      // id of the planned run, else ""
    var text as String;    // the row as shown
    var labeled as Boolean; // the row names itself ("Free run · Zone 2"), so it sits under no section header
    var morning as Boolean; // the open morning routine: on top and preselected (MOB-008)
    var name as String or Null;      // for the card: the name alone ("Zone 2"), without the minutes
    var minutes as Number or Null;   // planned minutes, null when unknown (never 0)
    var due as Number = DUE_TODAY;   // the strength day: when it is due
    var today as Boolean = false;    // a cardio session of the plan with today as its day
    var detail as String = "";       // W5-07: the intensity word of a cardio card
    var head as String = "";         // the grey line of a cardio card: "Today · Cardio", "This week", "After training"
    var goal as CardioGoal or Null = null;   // what START records; null: nothing (a server that does not take it)

    function initialize(stopKind as Number, runId as String, rowText as String) {
        kind = stopKind;
        id = runId;
        text = rowText;
        labeled = false;
        morning = false;
        name = null;
        minutes = null;
    }

    // The same stop with its name and minutes for the card.
    function with(stopName as String or Null, stopMinutes as Object or Null) as HomeStop {
        name = stopName;
        minutes = stopMinutes instanceof Number ? stopMinutes as Number : null;
        return self;
    }

    // Stable name of the stop, so the selection stays on it when the screen refreshes.
    function key() as String {
        return kind.toString() + ":" + id;
    }
}

// What the start screen shows below "Today" and "Free run", and which row is selected.
// Free runs are always there, also without a plan and without a connection. A workout that is still open stands on
// top and is selected, but locks nothing: every other row can be started.
// Default selection: the open morning routine (MOB-008), otherwise the first run planned today, otherwise the
// training, otherwise "Open". What the user chose with UP and DOWN stays.
class RunHome {
    var sync as RunSync;
    var journal as RunJournal or Null;   // set when the app opens; without it no interrupted run is offered
    var training as TrainingLauncher or Null = null;   // set with the start screen; without it no open workout is offered
    var mobility as MobilitySync or Null;   // MOB-008: set when the app opens; without it the screen is as it was before mobility
    var mobilityOpener as MobilityOpener;
    var cardioOpener as CardioOpener;
    private var _clock as PairingClock;
    private var _opener as PreStartLauncher;
    private var _selected as String or Null;

    function initialize(runSync as RunSync, clock as PairingClock, opener as PreStartLauncher) {
        sync = runSync;
        journal = null;
        mobility = null;
        mobilityOpener = new MobilityOpener();
        cardioOpener = new CardioOpener();
        _clock = clock;
        _opener = opener;
        _selected = null;
    }

    function opener() as PreStartLauncher {
        return _opener;
    }

    // Whether a run waits to be continued: the journal knows an active run that is not saved and whose head is intact.
    function hasInterruptedRun() as Boolean {
        var runJournal = journal;
        return runJournal != null && (runJournal as RunJournal).hasInterrupted();
    }

    // The rows in order: an interrupted run, training, free run, runs of today, zone 2.
    // Without a run today: training, then the section "Free run" with free run and zone 2.
    // With a run today the free runs flank the first planned run, so that from the selected
    // row every free run is one key away (UP: free run, DOWN: zone 2) and starts in three keys;
    // the planned run stays one key and the training moves to two keys away. The free rows then
    // carry their own label instead of a section header.
    function stops(plan as PlanSync, picker as SessionPicker) as Array<HomeStop> {
        var out = [] as Array<HomeStop>;
        if (hasInterruptedRun()) {
            out.add(new HomeStop(HomeStop.STOP_RUN_RESUME, "", HomeScreen.text(Rez.Strings.HomeRunResume)));
        }
        var open = training == null ? null : (training as TrainingLauncher).activeName();
        if (open != null) {
            out.add(new HomeStop(HomeStop.STOP_OPEN, "", open as String).with(open as String, null));
        }
        var mobilityRows = mobilityStops(plan);
        var morningRow = mobilityRows.size() > 0 && mobilityRows[0].morning ? mobilityRows[0] : null;
        if (morningRow != null) {
            out.add(morningRow as HomeStop);
            mobilityRows.remove(morningRow as HomeStop);
        }
        var finisher = finisherStop(plan);
        if (finisher != null) {
            out.add(finisher as HomeStop);
        }
        var training = new HomeStop(HomeStop.STOP_STRENGTH, "", strengthText(plan, picker)).with(strengthName(plan, picker), strengthMinutes(plan, picker));
        var dir = plan.cache.directory();
        if (dir != null) {
            var day = picker.selectedDay(dir) as Dictionary;
            var saved = new CardioNotes(plan.cache.store()).strengthDay(day["id"] as String);
            training.due = StrengthDay.due(day, localDay(), saved);
            training.head = StrengthDay.head(day, localDay(), training.due);
        }
        out.add(training);
        var cardioRows = cardioStops(plan);
        for (var c = 0; c < cardioRows.size(); c++) {
            out.add(cardioRows[c]);
        }
        var runs = sync.cache.todayRuns(_clock.nowSeconds(), _clock.utcOffsetMinutes());
        var free = new HomeStop(HomeStop.STOP_FREE, "", HomeScreen.text(Rez.Strings.HomeFreeOpen));
        var zone2 = new HomeStop(HomeStop.STOP_ZONE2, "", HomeScreen.text(Rez.Strings.HomeFreeZone2));
        if (runs.size() > 0) {
            free.text = HomeScreen.text(Rez.Strings.HomeFreeRun) + " · " + free.text;
            zone2.text = HomeScreen.text(Rez.Strings.HomeFreeRun) + " · " + zone2.text;
            free.labeled = true;
            zone2.labeled = true;
            out.add(free);
        }
        for (var i = 0; i < runs.size(); i++) {
            var run = runs[i];
            var row = Lang.format(HomeScreen.text(Rez.Strings.HomeRunRow), [withMinutes(run["n"] as String, run["m"] as Object or Null)]);
            out.add(new HomeStop(HomeStop.STOP_RUN, run["id"] as String, row).with(run["n"] as String, run["m"] as Object or Null));
        }
        for (var m = 0; m < mobilityRows.size(); m++) {
            out.add(mobilityRows[m]);
        }
        if (runs.size() == 0) {
            out.add(free);
        }
        out.add(zone2);
        if (plan.cache.takesCardio()) {
            out.add(new HomeStop(HomeStop.STOP_CARDIO_PICK, "", HomeScreen.text(Rez.Strings.CardioFree)));
        }
        return out;
    }

    // What the user chose before no longer counts: a training was started, afterwards the next thing comes first.
    function forgetSelection() as Void {
        _selected = null;
    }

    hidden function localDay() as Number {
        return RunDate.localDay(_clock.nowSeconds(), _clock.utcOffsetMinutes());
    }

    // The easy cardio after the strength training that was saved on this watch today, until it is done; else null.
    function finisherStop(plan as PlanSync) as HomeStop or Null {
        if (!plan.cache.takesCardio()) {
            return null;
        }
        var dayId = new CardioNotes(plan.cache.store()).openAfter(localDay());
        var minutes = dayId == null ? null : plan.cache.cardioAfter(dayId as String);
        if (minutes == null) {
            return null;
        }
        var label = HomeScreen.text(Rez.Strings.CardCardio);
        var row = new HomeStop(HomeStop.STOP_CARDIO, "after", withMinutes(label, minutes)).with(label, minutes);
        row.detail = HomeScreen.text(Rez.Strings.CardioEasy);
        row.head = HomeScreen.text(Rez.Strings.CardioAfter);
        row.goal = CardioGoal.finisher(minutes as Number);
        return row;
    }

    // The sessions of the plan that are still open this week, whatever their day (the choice behind free cardio).
    function openCardio(plan as PlanSync) as Array<CardioGoal> {
        var out = [] as Array<CardioGoal>;
        var dir = plan.cache.directory();
        var all = plan.cache.cardio();
        var notes = new CardioNotes(plan.cache.store());
        for (var i = 0; i < all.size(); i++) {
            var version = (dir as Dictionary)["p"] as String;
            if (all[i]["o"] instanceof Number && !notes.doneThisWeek(all[i], version, localDay())) {
                out.add(CardioGoal.planned(all[i], version));
            }
        }
        return out;
    }

    // W5-07: the own cardio sessions of the plan: those of today (wd = ISO weekday of the local date) and those without
    // a fixed day ("This week"), until they are done this week. START records one; with a server that does not take
    // it (no `cr`) the card stays the note it was.
    function cardioStops(plan as PlanSync) as Array<HomeStop> {
        var out = [] as Array<HomeStop>;
        var all = plan.cache.cardio();
        if (all.size() == 0) {
            return out;
        }
        var today = localDay();
        var version = (plan.cache.directory() as Dictionary)["p"] as String;
        var notes = new CardioNotes(plan.cache.store());
        for (var i = 0; i < all.size(); i++) {
            var entry = all[i];
            var wd = entry["wd"];
            if ((wd != null && (wd as Number) != CardioWeek.weekday(today)) || notes.doneThisWeek(entry, version, today)) {
                continue;
            }
            var minutes = entry["m"] as Number;
            var label = CardioText.modality(entry["mod"] as String);
            var intensity = CardioText.intensity(entry["int"] as String);
            var words = intensity.equals("") ? label : label + " " + intensity;
            var row = new HomeStop(HomeStop.STOP_CARDIO, i.toString(), Lang.format(HomeScreen.text(Rez.Strings.HomeCardioRow), [withMinutes(words, minutes)]));
            row.with(label, minutes);
            row.detail = intensity;
            if (wd != null) {
                row.today = true;
            }
            row.head = wd == null ? HomeScreen.text(Rez.Strings.CardioWeekHead) : HomeCards.today(Rez.Strings.CardCardio);
            if (plan.cache.takesCardio() && entry["o"] instanceof Number) {
                row.goal = CardioGoal.planned(entry, version);
            }
            out.add(row);
        }
        return out;
    }

    // The mobility rows of today (MOB-008), the open morning routine first (marked `morning`), then today's
    // routines, then one row "Mobility" when the plan has entries that are not on today. Morning: 04:00 to 11:59
    // local time, on a day of the routine, not done (by the server or noted on this watch). A routine that
    // follows a strength session is on today only when that session is the next one of the plan.
    // Without mobility (no loader, no list, an older server) there are none.
    function mobilityStops(plan as PlanSync) as Array<HomeStop> {
        var out = [] as Array<HomeStop>;
        var loader = mobility;
        if (loader == null) {
            return out;
        }
        var cache = (loader as MobilitySync).cache;
        var now = _clock.nowSeconds();
        var offset = _clock.utcOffsetMinutes();
        var date = MobilityDay.localDate(now, offset);
        var dir = plan.cache.directory();
        var next = dir == null ? null : (dir as Dictionary)["next"] as String;
        var all = cache.items();
        var more = false;
        var morning = null;
        var later = [] as Array<HomeStop>;
        for (var i = 0; i < all.size(); i++) {
            var item = all[i] as Dictionary;
            var after = item["a"];
            var onToday = MobilityDay.onToday(item, now, offset) && (after == null || (next != null && (after as String).equals(next as String)));
            if (!onToday) {
                more = true;
            } else if (morning == null && (item["k"] as String).equals("m") && MobilityDay.isMorning(now, offset) && !cache.isDone(item, date)) {
                var row = new HomeStop(HomeStop.STOP_MOBILITY, item["id"] as String, Lang.format(HomeScreen.text(Rez.Strings.HomeMobMorning), [minutesText(item["m"] as Number)])).with(item["n"] as String, item["m"] as Number);
                row.morning = true;
                morning = row;
            } else {
                later.add(new HomeStop(HomeStop.STOP_MOBILITY, item["id"] as String, Lang.format(HomeScreen.text(Rez.Strings.HomeMobRow), [withMinutes(item["n"] as String, item["m"] as Number)])).with(item["n"] as String, item["m"] as Number));
            }
        }
        if (morning != null) {
            out.add(morning as HomeStop);
        }
        out.addAll(later);
        if (more) {
            out.add(new HomeStop(HomeStop.STOP_MOBILITY_PICK, "", HomeScreen.text(Rez.Strings.HomeMobPick)));
        }
        return out;
    }

    hidden function minutesText(minutes as Number) as String {
        return Lang.format(HomeScreen.text(Rez.Strings.HomeMinutes), [minutes]);
    }

    // Index of the selected row.
    function selectedIndex(rows as Array<HomeStop>, plan as PlanSync) as Number {
        if (_selected != null) {
            for (var i = 0; i < rows.size(); i++) {
                if (rows[i].key().equals(_selected as String)) {
                    return i;
                }
            }
        }
        if (rows[0].kind == HomeStop.STOP_RUN_RESUME || rows[0].kind == HomeStop.STOP_OPEN) {
            return 0;    // what was cut off comes first: it is the one thing that must not be lost
        }
        for (var f = 0; f < rows.size(); f++) {
            if (rows[f].goal != null && (rows[f].goal as CardioGoal).afterStrength) {
                return f;    // the strength training is just over: its cardio is what comes now
            }
        }
        for (var q = 0; q < rows.size(); q++) {
            if (rows[q].morning) {
                return q;    // MOB-008: the open morning routine comes before the first run
            }
        }
        for (var j = 0; j < rows.size(); j++) {
            if (rows[j].kind == HomeStop.STOP_RUN) {
                return j;
            }
        }
        if (plan.cache.directory() != null) {
            var strength = 0;
            var cardio = -1;
            for (var s = 0; s < rows.size(); s++) {
                if (rows[s].kind == HomeStop.STOP_STRENGTH) {
                    strength = s;
                } else if (rows[s].today && cardio < 0) {
                    cardio = s;
                }
            }
            // The training, except on a day that has only cardio.
            return cardio >= 0 && rows[strength].due == HomeStop.DUE_LATER ? cardio : strength;
        }
        for (var k = 0; k < rows.size(); k++) {
            if (rows[k].kind == HomeStop.STOP_FREE) {
                return k;
            }
        }
        return 0;
    }

    function selectedStop(rows as Array<HomeStop>, plan as PlanSync) as HomeStop {
        return rows[selectedIndex(rows, plan)];
    }

    // delta = +1 for DOWN, -1 for UP; wraps around.
    function move(rows as Array<HomeStop>, plan as PlanSync, delta as Number) as Void {
        var count = rows.size();
        var target = ((selectedIndex(rows, plan) + delta) % count + count) % count;
        _selected = rows[target].key();
    }

    // "Strength: Push A · 55 min", or why there is no plan (START loads it again).
    hidden function strengthText(plan as PlanSync, picker as SessionPicker) as String {
        var dir = plan.cache.directory();
        if (dir == null) {
            if (plan.state == PlanSync.SYNC_FAILED || plan.state == PlanSync.SYNC_DONE) {
                if (plan.problem == PlanSync.PROBLEM_NO_PLAN) {
                    return HomeScreen.text(Rez.Strings.HomeNoPlan);
                }
                if (plan.problem == PlanSync.PROBLEM_SETUP) {
                    return HomeScreen.text(Rez.Strings.HomeSetup);
                }
                return HomeScreen.text(Rez.Strings.HomeNoPlanLoaded);
            }
            return HomeScreen.text(Rez.Strings.HomeLoading);
        }
        var day = picker.selectedDay(dir) as Dictionary;
        return Lang.format(HomeScreen.text(Rez.Strings.HomeStrengthRow), [withMinutes(day["n"] as String, day["m"] as Object or Null)]);
    }

    // The name of the next training day and its minutes; null without a stored plan.
    hidden function strengthName(plan as PlanSync, picker as SessionPicker) as String or Null {
        var dir = plan.cache.directory();
        return dir == null ? null : (picker.selectedDay(dir) as Dictionary)["n"] as String;
    }

    hidden function strengthMinutes(plan as PlanSync, picker as SessionPicker) as Object or Null {
        var dir = plan.cache.directory();
        return dir == null ? null : (picker.selectedDay(dir) as Dictionary)["m"] as Object or Null;
    }

    // "Zone 2 · 45 min"; unknown minutes are left out, not shown as 0.
    hidden function withMinutes(name as String, minutes as Object or Null) as String {
        if (minutes instanceof Number) {
            return name + " · " + Lang.format(HomeScreen.text(Rez.Strings.HomeMinutes), [minutes as Number]);
        }
        return name;
    }
}

// What START on a run row asks for: a planned run (its stored prescription) or a free run.
class PreStartRequest {
    enum Mode {
        MODE_PLANNED,
        MODE_FREE,
        MODE_ZONE2
    }

    var mode as Number;
    var runId as String;               // planned run, else ""
    var prescription as Dictionary or Null;
    var minutes as Number or Null;     // planned duration from the list ("m"), null if the plan names none
    var consent as Boolean or Null;    // heart rate consent as the server last said it, null before the first list

    function initialize(requestMode as Number, id as String, body as Dictionary or Null) {
        mode = requestMode;
        runId = id;
        prescription = body;
        minutes = null;
        consent = null;
    }

    // The same request with the facts the pre-start screen shows besides the prescription.
    function with(plannedMinutes as Number or Null, heartConsent as Boolean or Null) as PreStartRequest {
        minutes = plannedMinutes;
        consent = heartConsent;
        return self;
    }
}

// Opens the pre-start screen (RUN-025); tests record the request instead.
class PreStartLauncher {

    function initialize() {
    }

    function open(request as PreStartRequest) as Void {
        var model = new PreStartModel(request);
        var sensors = new RunSensors(new GpsCapability());
        var warmup = new RunWarmupChoices(model, sensors, new RunNav());
        if (warmup.hasSteps()) {
            warmup.open();    // the pre-start screen takes its place afterwards
            return;
        }
        var view = new PreStartView(model, sensors);
        WatchUi.pushView(view, new PreStartDelegate(model, sensors, new RunStarter(sensors)), WatchUi.SLIDE_LEFT);
    }

    // "Resume run?": YES takes the run up again from the journal (paused, the user starts it with START).
    function resume() as Void {
        WatchUi.pushView(new WatchUi.Confirmation(HomeScreen.text(Rez.Strings.RunResumeAsk)), new RunResumeQuestion(self), WatchUi.SLIDE_UP);
    }

    // RunLater needs a method without a result.
    function resumeNow() as Void {
        resumed();
    }

    // The answer was yes: the run from the journal on the run screen. Without a run (damaged, refused) nothing opens.
    function resumed() as Boolean {
        var starter = new RunStarter(new RunSensors(new GpsCapability()));
        var session = RunSession.restore(starter.parts());
        if (session == null) {
            return false;
        }
        starter.open(session as RunSession, false);
        return true;
    }
}

class RunResumeQuestion extends WatchUi.ConfirmationDelegate {
    private var _launcher as PreStartLauncher;

    function initialize(launcher as PreStartLauncher) {
        ConfirmationDelegate.initialize();
        _launcher = launcher;
    }

    function onResponse(response as WatchUi.Confirm) as Boolean {
        if (response == WatchUi.CONFIRM_YES) {
            // After the question has closed itself (see RunLater).
            RunLater.call(_launcher.method(:resumeNow));
        }
        return true;
    }
}
