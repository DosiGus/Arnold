import Toybox.Lang;
import Toybox.WatchUi;

// One thing the start screen offers: the recommendation of the day on its card, or an entry of the list behind it.
class HomeStop {
    enum Kind {
        STOP_RUN_RESUME,   // a run that was interrupted (crash, forced exit): "Resume run"
        STOP_STRENGTH,
        STOP_RUN,
        STOP_FREE,
        STOP_ZONE2,
        STOP_MOBILITY,       // a mobility routine of today (id = session id); the open morning routine comes first
        STOP_MOBILITY_PICK,  // the entry "Mobility": all routines of the plan
        STOP_CARDIO,         // W5-07: a cardio session of the plan; START records it (`goal`), without `goal` it is a note
        STOP_CARDIO_PICK,    // free cardio: the open sessions of the week and the devices
        STOP_OPEN,           // a strength workout that is still open: "Continue: Push A"
        STOP_DAYS,           // the other strength days of the plan
        STOP_SETTINGS
    }

    enum Due {
        DUE_TODAY,    // its weekday is today, or the plan names no weekday
        DUE_OPEN,     // its weekday has passed this week and it was not done
        DUE_LATER     // another day comes first: this is a rest day for strength
    }

    var kind as Number;
    var id as String;      // id of the planned run, else ""
    var text as String;    // the row as shown
    var morning as Boolean; // the open morning routine (MOB-008)
    var done as Boolean = false;     // finished today: a tick in the list, never the recommendation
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
}

// What the start screen offers. One thing is recommended and stands on the card, START opens it. Everything else is in
// the list behind it (DOWN), always in the same order: a workout still open, what else belongs to today, then the
// entries that never move: another strength day, free run, run in zone 2, mobility, cardio, settings.
// Free runs are always there, also without a plan and without a connection. An open workout locks nothing.
class RunHome {
    var sync as RunSync;
    var journal as RunJournal or Null;   // set when the app opens; without it no interrupted run is offered
    var training as TrainingLauncher or Null = null;   // set with the start screen; without it no open workout is offered
    var mobility as MobilitySync or Null;   // MOB-008: set when the app opens; without it the screen is as it was before mobility
    var mobilityOpener as MobilityOpener;
    var cardioOpener as CardioOpener;
    private var _clock as PairingClock;
    private var _opener as PreStartLauncher;

    function initialize(runSync as RunSync, clock as PairingClock, opener as PreStartLauncher) {
        sync = runSync;
        journal = null;
        mobility = null;
        mobilityOpener = new MobilityOpener();
        cardioOpener = new CardioOpener();
        _clock = clock;
        _opener = opener;
    }

    function opener() as PreStartLauncher {
        return _opener;
    }

    // Whether a run waits to be continued: the journal knows an active run that is not saved and whose head is intact.
    function hasInterruptedRun() as Boolean {
        var runJournal = journal;
        return runJournal != null && (runJournal as RunJournal).hasInterrupted();
    }

    // What comes next: a run that was cut off, the cardio right after the strength training, the open morning routine
    // (MOB-008), the first run of today, the training. On a rest day with cardio of its own the cardio; on any other
    // rest day the card names the day of the next training. Nothing done today is recommended again.
    function recommended(plan as PlanSync, picker as SessionPicker) as HomeStop {
        if (hasInterruptedRun()) {
            return new HomeStop(HomeStop.STOP_RUN_RESUME, "", HomeScreen.text(Rez.Strings.HomeRunResume));
        }
        var rows = today(plan, picker);
        for (var i = 0; i < rows.size(); i++) {
            if (rows[i].goal != null && (rows[i].goal as CardioGoal).afterStrength) {
                return rows[i];
            }
        }
        for (var i = 0; i < rows.size(); i++) {
            if (rows[i].morning) {
                return rows[i];
            }
        }
        for (var i = 0; i < rows.size(); i++) {
            if (rows[i].kind == HomeStop.STOP_RUN && !rows[i].done) {
                return rows[i];
            }
        }
        var strength = strengthStop(plan, picker);
        if (strength.due == HomeStop.DUE_LATER) {
            for (var i = 0; i < rows.size(); i++) {
                if (rows[i].today && !rows[i].done) {
                    return rows[i];
                }
            }
        }
        return strength;
    }

    // The list behind the card.
    function list(plan as PlanSync, picker as SessionPicker) as Array<HomeStop> {
        var out = [] as Array<HomeStop>;
        var open = openName();
        if (open != null) {
            out.add(new HomeStop(HomeStop.STOP_OPEN, "", Lang.format(HomeScreen.text(Rez.Strings.HomeContinue), [open as String])));
        }
        var card = recommended(plan, picker);
        var rows = today(plan, picker);
        for (var i = 0; i < rows.size(); i++) {
            if (rows[i].kind != card.kind || !rows[i].id.equals(card.id)) {
                out.add(rows[i]);
            }
        }
        if (plan.cache.directory() != null) {
            out.add(new HomeStop(HomeStop.STOP_DAYS, "", HomeScreen.text(Rez.Strings.HomeOtherDay)));
        }
        out.add(new HomeStop(HomeStop.STOP_FREE, "", HomeScreen.text(Rez.Strings.HomeRowFree)));
        out.add(new HomeStop(HomeStop.STOP_ZONE2, "", Lang.format(HomeScreen.text(Rez.Strings.HomeRunRow), [HomeScreen.text(Rez.Strings.HomeFreeZone2)])));
        if (mobility != null && (mobility as MobilitySync).cache.items().size() > 0) {
            out.add(new HomeStop(HomeStop.STOP_MOBILITY_PICK, "", HomeScreen.text(Rez.Strings.HomeMobPick)));
        }
        if (plan.cache.takesCardio()) {
            out.add(new HomeStop(HomeStop.STOP_CARDIO_PICK, "", HomeScreen.text(Rez.Strings.CardCardio)));
        }
        out.add(new HomeStop(HomeStop.STOP_SETTINGS, "", HomeScreen.text(Rez.Strings.MenuSettings)));
        return out;
    }

    // The name of a strength workout that is still open, or null.
    function openName() as String or Null {
        return training == null ? null : (training as TrainingLauncher).activeName();
    }

    // What belongs to today, in the order of the list: training, runs, mobility, cardio. What is done stays, ticked.
    function today(plan as PlanSync, picker as SessionPicker) as Array<HomeStop> {
        var out = strengthToday(plan, picker);
        var now = _clock.nowSeconds();
        var offset = _clock.utcOffsetMinutes();
        var runs = sync.cache.todayRuns(now, offset);
        for (var i = 0; i < runs.size(); i++) {
            var run = runs[i];
            var id = run["id"] as String;
            var text = Lang.format(HomeScreen.text(Rez.Strings.HomeRunRow), [withMinutes(run["n"] as String, run["m"] as Object or Null)]);
            var row = new HomeStop(HomeStop.STOP_RUN, id, text).with(run["n"] as String, run["m"] as Object or Null);
            row.done = sync.cache.isRunDone(id, localDay());
            out.add(row);
        }
        out.addAll(mobilityStops(plan));
        var finisher = finisherStop(plan);
        if (finisher != null) {
            out.add(finisher as HomeStop);
        }
        out.addAll(cardioStops(plan));
        return out;
    }

    // The training day the plan says is next.
    function strengthStop(plan as PlanSync, picker as SessionPicker) as HomeStop {
        var dir = plan.cache.directory();
        if (dir == null) {
            return new HomeStop(HomeStop.STOP_STRENGTH, "", "");   // the card says why there is no plan
        }
        var day = picker.selectedDay(dir) as Dictionary;
        var row = strengthRow(day);
        row.due = StrengthDay.due(day, localDay(), savedDay(plan, day));
        row.head = StrengthDay.head(day, localDay(), row.due);
        if (!(day["wd"] instanceof Number) && trainedToday(plan, dir as Dictionary)) {
            // A plan without weekdays: today's training is done, the next one is not for today.
            row.due = HomeStop.DUE_LATER;
            row.head = HomeScreen.text(Rez.Strings.HomeNext);
        }
        return row;
    }

    hidden function trainedToday(plan as PlanSync, dir as Dictionary) as Boolean {
        var days = dir["days"] as Array;
        for (var i = 0; i < days.size(); i++) {
            var saved = savedDay(plan, days[i] as Dictionary);
            if (saved != null && (saved as Number) == localDay()) {
                return true;
            }
        }
        return false;
    }

    // Today's training, and the training days that were finished today (with a tick).
    hidden function strengthToday(plan as PlanSync, picker as SessionPicker) as Array<HomeStop> {
        var out = [] as Array<HomeStop>;
        var dir = plan.cache.directory();
        if (dir == null) {
            return out;
        }
        var days = (dir as Dictionary)["days"] as Array;
        for (var i = 0; i < days.size(); i++) {
            var day = days[i] as Dictionary;
            var saved = savedDay(plan, day);
            if (saved != null && (saved as Number) == localDay()) {
                var row = strengthRow(day);
                row.done = true;
                out.add(row);
            }
        }
        var next = strengthStop(plan, picker);
        for (var k = 0; k < out.size(); k++) {
            if (out[k].id.equals(next.id)) {
                return out;
            }
        }
        if (next.due != HomeStop.DUE_LATER) {
            out.add(next);
        }
        return out;
    }

    hidden function strengthRow(day as Dictionary) as HomeStop {
        var text = Lang.format(HomeScreen.text(Rez.Strings.HomeStrengthRow), [withMinutes(day["n"] as String, day["m"] as Object or Null)]);
        return new HomeStop(HomeStop.STOP_STRENGTH, day["id"] as String, text).with(day["n"] as String, day["m"] as Object or Null);
    }

    // The local day this training day was last done, by the server's word or this watch's; null: not known.
    hidden function savedDay(plan as PlanSync, day as Dictionary) as Number or Null {
        var saved = new CardioNotes(plan.cache.store()).strengthDay(day["id"] as String);
        var told = day["ld"] instanceof String ? RunDate.dayNumber(day["ld"] as String) : null;
        return told != null && (saved == null || (told as Number) > (saved as Number)) ? told : saved;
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
        var row = new HomeStop(HomeStop.STOP_CARDIO, "after", Lang.format(HomeScreen.text(Rez.Strings.HomeCardioRow), [withMinutes(HomeScreen.text(Rez.Strings.CardioAfter), minutes)])).with(label, minutes);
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

    // W5-07: the own cardio sessions of the plan: those of today (wd = ISO weekday of the local date; done: with a tick)
    // and those without a fixed day ("This week"), until they are done this week. START records one; with a server that does not take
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
            var done = notes.doneThisWeek(entry, version, today);
            if (wd == null ? done : (wd as Number) != CardioWeek.weekday(today)) {
                continue;
            }
            var minutes = entry["m"] as Number;
            var label = CardioText.modality(entry["mod"] as String);
            var intensity = CardioText.intensity(entry["int"] as String);
            var words = intensity.equals("") ? label : label + " " + intensity;
            var row = new HomeStop(HomeStop.STOP_CARDIO, i.toString(), Lang.format(HomeScreen.text(Rez.Strings.HomeCardioRow), [withMinutes(words, minutes)]));
            row.with(label, minutes);
            row.detail = intensity;
            row.done = done;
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

    // The mobility routines of today (MOB-008). `morning` marks the open morning routine: 04:00 to 11:59 local time, on
    // a day of the routine, not done (by the server or noted on this watch). A routine that follows a strength session
    // is on today only when that session is the next one of the plan. Without mobility there are none.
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
        var morning = false;
        for (var i = 0; i < all.size(); i++) {
            var item = all[i] as Dictionary;
            var after = item["a"];
            if (!MobilityDay.onToday(item, now, offset) || (after != null && (next == null || !(after as String).equals(next as String)))) {
                continue;
            }
            var text = Lang.format(HomeScreen.text(Rez.Strings.HomeMobRow), [withMinutes(item["n"] as String, item["m"] as Number)]);
            var row = new HomeStop(HomeStop.STOP_MOBILITY, item["id"] as String, text).with(item["n"] as String, item["m"] as Number);
            row.done = cache.isDone(item, date);
            row.morning = !morning && !row.done && (item["k"] as String).equals("m") && MobilityDay.isMorning(now, offset);
            morning = morning || row.morning;
            out.add(row);
        }
        return out;
    }

    // "Zone 2 · 45 min"; unknown minutes are left out, not shown as 0.
    function withMinutes(name as String, minutes as Object or Null) as String {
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

    // Takes the interrupted run up again from the journal. No question: it opens paused, START goes on, and its menu
    // offers to save or to discard it. Without a run (damaged, refused) nothing opens.
    function resume() as Void {
        var starter = new RunStarter(new RunSensors(new GpsCapability()));
        var session = RunSession.restore(starter.parts());
        if (session != null) {
            starter.open(session as RunSession, false);
        }
    }
}
