import Toybox.Activity;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.Test;

// Cardio recorded on the watch (0.4.0): the session, its request, the journal, and the cards of the start screen.

(:test)
class RecordingCardioOpener extends CardioOpener {
    var started as Array<CardioGoal> = [] as Array<CardioGoal>;
    var picked as Array<CardioGoal> or Null = null;

    function initialize() {
        CardioOpener.initialize();
    }

    function start(goal as CardioGoal) as Void {
        started.add(goal);
    }

    function pick(open as Array<CardioGoal>) as Void {
        picked = open;
    }
}

// A session on a fake clock with a fake recording, next to a paired start screen (RunRig: Saturday, 2026-11-14).
(:test)
class CardioPlayRig {
    static const TODAY as String = "2026-11-14";
    var run as RunRig;
    var store as MemoryStore;
    var clock as FakeClock;
    var backend as FakeBackend;
    var signals as RunPatternSignals;
    var outbox as Outbox;
    var journal as CardioJournal;
    var opener as RecordingCardioOpener;

    function initialize() {
        run = new RunRig();
        run.plan.loadAll();
        store = run.plan.pairing.store;
        clock = run.plan.pairing.clock;
        backend = new FakeBackend();
        signals = new RunPatternSignals(store);
        outbox = new Outbox(store);
        journal = new CardioJournal(store);
        opener = new RecordingCardioOpener();
        run.home.cardioOpener = opener;
        put(null);
    }

    // The directory of a server that takes cardio: bike today, rowing on Sunday, walking without a day; d2 ends with
    // 15 easy minutes. `last`: when the bike session was last done.
    function put(last as String or Null) as Void {
        var dir = run.plan.directory(["d1", "d2", "d3"], "d2", 1);
        dir["cr"] = 1;
        (((dir["days"] as Array)[1]) as Dictionary).put("cf", 15);
        var bike = { "wd" => 6, "m" => 30, "int" => "easy", "mod" => "bike", "o" => 4 } as Dictionary;
        if (last != null) {
            bike["ld"] = last;
        }
        dir["cardio"] = [bike, { "wd" => 7, "m" => 40, "int" => "hard", "mod" => "rowing", "o" => 5 }, { "m" => 20, "int" => "easy", "mod" => "walking", "o" => 6 }] as Array;
        Test.assert(run.plan.cache.putDirectory(dir, clock.now));
    }

    function session(goal as CardioGoal) as CardioSession {
        var s = new CardioSession(goal, clock, new MobilitySignals(signals, new Settings(store)), new Recorder(Uuid.v4(), backend), journal, outbox, null);
        s.begin();
        return s;
    }

    function go(s as CardioSession, seconds as Number) as Void {
        for (var i = 0; i < seconds; i++) {
            clock.now++;
            s.tick();
        }
    }

    function body(uuid as String) as Dictionary {
        return (outbox.get(uuid) as Dictionary)["b"] as Dictionary;
    }

    function rows() as Array<HomeStop> {
        return run.home.stops(run.plan.sync, new SessionPicker());
    }

    function cardio() as Array<HomeStop> {
        var out = [] as Array<HomeStop>;
        var all = rows();
        for (var i = 0; i < all.size(); i++) {
            if (all[i].kind == HomeStop.STOP_CARDIO) {
                out.add(all[i]);
            }
        }
        return out;
    }

    function selected() as HomeStop {
        return run.home.selectedStop(rows(), run.plan.sync);
    }
}

(:test)
function aPlannedCardioSessionIsRecordedAndSentWithWhatIsKnown(logger as Logger) as Boolean {
    var rig = new CardioPlayRig();
    var goal = rig.cardio()[0].goal as CardioGoal;
    var s = rig.session(goal);
    rig.go(s, 600);
    s.toggle();                                            // pause: nothing counts
    rig.go(s, 120);
    Expect.equal(s.seconds(), 600);
    s.toggle();
    rig.go(s, 1190);
    Expect.equal(rig.signals.patterns.size(), 0);
    rig.go(s, 10);                                         // 30 minutes: one buzz, and it goes on
    Expect.equal(rig.signals.patterns.size(), 1);
    rig.go(s, 60);
    Expect.equal(rig.signals.patterns.size(), 1);
    s.finish();
    Expect.equal(s.phase, CardioSession.PH_EFFORT);        // asked once
    s.effort.up();
    s.answerEffort(s.effort.value);
    Test.assert(s.save());
    Test.assert(!s.save());
    var body = rig.body(s.uuid);
    Expect.field(body, "session_uuid", s.uuid);
    Expect.field(body, "order", 4);
    Expect.equal(Expect.valueOf(body, "plan_version_id"), (rig.run.plan.cache.directory() as Dictionary)["p"] as Object or Null);
    Expect.field(body, "mod", "bike");
    Expect.field(body, "timer_s", 1860);
    Expect.field(body, "srpe", 6);
    Expect.field(body, "workout_date_local", CardioPlayRig.TODAY);
    Test.assert(!body.hasKey("after_strength") && !body.hasKey("int") && !body.hasKey("exercises"));
    Expect.equal(OutboxSender.pathOf(body), "/cardio");
    Expect.equal(OutboxSender.pathOf({ "exercises" => [] } as Dictionary), "/workouts");
    Expect.equal(rig.backend.count("save"), 1);
    Test.assert(rig.journal.activeId() == null);
    logger.debug("WORKPAYLOAD cardio " + RunJson.write(body));
    // done: its card is gone for this week, also before the directory is loaded again
    Expect.equal(rig.cardio().size(), 1);
    Expect.equal(rig.cardio()[0].name, CardioText.modality("walking"));
    return true;
}

(:test)
function lessThanAMinuteIsNotSavedAndAClockJumpIsNotTraining(logger as Logger) as Boolean {
    var rig = new CardioPlayRig();
    var s = rig.session(CardioGoal.free("rowing"));
    rig.go(s, 59);
    s.finish();
    Expect.equal(s.phase, CardioSession.PH_END);           // no question about nothing
    Test.assert(!s.save());
    s.discard();
    Expect.equal(rig.backend.count("discard"), 1);
    Expect.equal(rig.outbox.count(), 0);
    var jump = rig.session(CardioGoal.free(null));
    rig.clock.now += 7200;
    jump.tick();
    Expect.equal(jump.seconds(), CardioSession.MAX_GAP_S);
    jump.finish();
    jump.answerEffort(null);
    Test.assert(jump.save());
    var body = rig.body(jump.uuid);
    Test.assert(!body.hasKey("srpe") && !body.hasKey("mod") && !body.hasKey("order"));   // unknown is left out
    return true;
}

(:test)
function theCardioAfterStrengthComesUpByItselfUntilItIsDone(logger as Logger) as Boolean {
    var rig = new CardioPlayRig();
    Expect.equal(rig.selected().kind, HomeStop.STOP_STRENGTH);
    Expect.equal(rig.cardio().size(), 2);
    var day = RunDate.dayNumber(CardioPlayRig.TODAY) as Number;
    new CardioNotes(rig.store).strengthSaved("d1", day);   // a day without cardio at the end
    Expect.equal(rig.cardio().size(), 2);
    new CardioNotes(rig.store).strengthSaved("d2", day);
    var row = rig.selected();
    Expect.equal(row.kind, HomeStop.STOP_CARDIO);
    Expect.equal(row.minutes, 15);
    var face = HomeCards.face(row, rig.run.plan.sync, new SessionPicker(), 0, 0);
    var german = HomeScreen.text(Rez.Strings.CardioBike).equals("Rad");
    Expect.equal(HomeCards.joined(face), german ? "Nach dem Training|15|Min. · Cardio|locker|" : "After training|15|min · Cardio|easy|");
    Test.assert(face.startMark);
    Instrument.draw(LayoutRig.dc(), face);
    var s = rig.session(row.goal as CardioGoal);
    rig.go(s, 900);
    s.finish();
    Expect.equal(s.phase, CardioSession.PH_END);           // the strength training was asked already
    Test.assert(s.save());
    Expect.field(rig.body(s.uuid), "after_strength", true);
    Test.assert(!rig.body(s.uuid).hasKey("order") && !rig.body(s.uuid).hasKey("mod"));
    Expect.equal(rig.selected().kind, HomeStop.STOP_STRENGTH);
    Expect.equal(rig.cardio().size(), 2);                  // the planned sessions are not ticked off by it
    // the next day nothing is left over
    new CardioNotes(rig.store).strengthSaved("d2", day);
    rig.clock.now += 86400;
    Test.assert(rig.run.home.finisherStop(rig.run.plan.sync) == null);
    return true;
}

(:test)
function savingAStrengthTrainingLeavesTheNoteForItsCardio(logger as Logger) as Boolean {
    var rig = new PlayerRig(false);
    rig.finishDay();
    Test.assert(rig.session.save(rig.outbox));
    var today = RunDate.localDay(rig.clock.now, rig.clock.utcOffsetMinutes());
    Expect.equal(new CardioNotes(rig.store).openAfter(today), rig.session.plan.dayId);
    Test.assert(new CardioNotes(rig.store).openAfter(today + 1) == null);
    return true;
}

(:test)
function whatTheServerCallsDoneIsNotOfferedAgainThisWeek(logger as Logger) as Boolean {
    var rig = new CardioPlayRig();
    rig.put("2026-11-09");                                 // Monday of this week
    Expect.equal(rig.cardio().size(), 1);
    Expect.equal(rig.run.home.openCardio(rig.run.plan.sync).size(), 2);
    rig.put("2026-11-08");                                 // Sunday: last week
    Expect.equal(rig.cardio().size(), 2);
    // a note counts for its plan version only, and only this week
    var notes = new CardioNotes(rig.store);
    var goal = rig.cardio()[0].goal as CardioGoal;
    var day = RunDate.dayNumber(CardioPlayRig.TODAY) as Number;
    notes.done(goal, day - 7);
    Expect.equal(rig.cardio().size(), 2);
    goal.planVersion = "plv_other";
    notes.done(goal, day);
    Expect.equal(rig.cardio().size(), 2);
    // another account: plan and notes are wiped together
    rig.run.plan.cache.clear();
    Test.assert(rig.store.getValue(StoreKeys.CARDIO_NOTES) == null);
    return true;
}

(:test)
function freeCardioOffersTheOpenSessionsAndTheDevices(logger as Logger) as Boolean {
    var rig = new CardioPlayRig();
    var all = rig.rows();
    Expect.equal(all[all.size() - 1].kind, HomeStop.STOP_CARDIO_PICK);
    Instrument.draw(LayoutRig.dc(), HomeCards.face(all[all.size() - 1], rig.run.plan.sync, new SessionPicker(), 0, 0));
    var keys = new RunKeys(rig.run);
    var home = new RunHome(rig.run.sync, rig.clock, rig.run.opener);
    home.cardioOpener = rig.opener;
    keys.delegate = new HomeDelegate(rig.run.plan.pairing.controller, rig.run.plan.sync, new SessionPicker(), keys.launcher, home);
    keys.up();                                             // the last card
    keys.start();
    Expect.equal((rig.opener.picked as Array<CardioGoal>).size(), 3);   // also Sunday's
    keys.down();
    keys.down();                                           // training -> bike
    keys.start();
    Expect.equal(rig.opener.started.size(), 1);
    Expect.equal(rig.opener.started[0].order, 4);
    Test.assert(CardioPick.build(rig.opener.picked as Array<CardioGoal>) != null);
    return true;
}

(:test)
function aCardioSessionTheAppLostIsSentOnceAndBelongsToItsAccount(logger as Logger) as Boolean {
    var rig = new CardioPlayRig();
    var s = rig.session(rig.cardio()[0].goal as CardioGoal);
    rig.go(s, 700);
    Test.assert(!CardioHandover.recover(rig.journal, rig.outbox, rig.clock.now));   // it is running, not lost
    CardioHandover.live = null;                            // the app was killed
    rig.store.setValue(StoreKeys.heartRateBlock(s.uuid, 0), [100, 101] as Array<Toybox.Application.Storage.ValueType>);
    Test.assert(CardioHandover.recover(rig.journal, rig.outbox, rig.clock.now + 5000));
    Test.assert(!CardioHandover.recover(rig.journal, rig.outbox, rig.clock.now + 5000));
    Expect.field(rig.body(s.uuid), "timer_s", 690);        // up to the last note
    Expect.field(rig.body(s.uuid), "order", 4);
    Test.assert(rig.store.getValue(StoreKeys.heartRateBlock(s.uuid, 0)) == null);
    Test.assert(rig.store.getValue(StoreKeys.owner(s.uuid)) == null);
    Expect.equal(rig.outbox.count(), 1);
    // begun for one account, found under another: held, not sent, and no note for the new plan
    var foreign = rig.session(CardioGoal.finisher(15));
    rig.go(foreign, 100);
    CardioHandover.live = null;
    rig.store.setValue(StoreKeys.owner(foreign.uuid), "0123456789abcdef01234567");
    new CardioNotes(rig.store).strengthSaved("d2", RunDate.dayNumber(CardioPlayRig.TODAY) as Number);
    Test.assert(CardioHandover.recover(rig.journal, rig.outbox, rig.clock.now));
    Expect.equal(rig.outbox.count(), 1);
    Expect.equal(rig.outbox.held().size(), 1);
    Test.assert(rig.run.home.finisherStop(rig.run.plan.sync) != null);
    // a damaged head is dropped, not sent
    var broken = rig.session(CardioGoal.free("bike"));
    rig.go(broken, 100);
    CardioHandover.live = null;
    var head = rig.store.getValue(StoreKeys.cardioHead(broken.uuid)) as Dictionary;
    head["tm"] = 99999;
    rig.store.setValue(StoreKeys.cardioHead(broken.uuid), head as Toybox.Application.Storage.ValueType);
    Test.assert(!CardioHandover.recover(rig.journal, rig.outbox, rig.clock.now));
    Test.assert(rig.journal.activeId() == null);
    return true;
}

(:test)
function theCardioScreensFitTheDisplay(logger as Logger) as Boolean {
    var rig = new CardioPlayRig();
    var dc = LayoutRig.dc();
    var goal = CardioGoal.free("cross_trainer");
    goal.minutes = 120;
    var s = rig.session(goal);
    var f = CardioScreen.face(s, null);
    Expect.equal(f.hero, "0:00");
    Test.assert((f.bottom as String).find("--") != null);  // no reading is no 0
    for (var i = 0; i < 13; i++) {                         // over an hour, the ring at half
        rig.clock.now += 300;
        s.tick();
    }
    f = CardioScreen.face(s, 128);
    Expect.equal(f.timeLength, 195);
    Expect.equal(f.hero, "65:00");
    for (var k = 0; k < 7; k++) {                          // 100 minutes: hours, with their unit
        rig.clock.now += 300;
        s.tick();
    }
    f = CardioScreen.face(s, 128);
    Expect.equal(f.hero, "1:40");
    Expect.equal(f.sub, HomeScreen.text(Rez.Strings.CardioHours) + " · " + Lang.format(HomeScreen.text(Rez.Strings.CardioOf), [120]));
    Instrument.draw(dc, f);
    s.pause();
    Instrument.draw(dc, CardioScreen.face(s, 128));
    s.finish();
    PairingLayout.draw(dc, EffortScreen.named(dc, s.goal.name(), s.effort));
    s.answerEffort(null);
    PairingLayout.draw(dc, CardioScreen.summary(s));
    Test.assert(s.save());
    PairingLayout.draw(dc, CardioScreen.summary(s));
    Expect.equal(new CardioBackend("bike").sessionOptions()[:subSport], Activity.SUB_SPORT_INDOOR_CYCLING);
    Expect.equal(new CardioBackend(null).sessionOptions()[:subSport], Activity.SUB_SPORT_CARDIO_TRAINING);
    return true;
}

(:test)
function theHeartRateOfCardioIsKeptOnlyWithConsent(logger as Logger) as Boolean {
    for (var on = 0; on < 2; on++) {
        var rig = new CardioPlayRig();
        var consent = new HealthConsent(rig.store);
        consent.set(on == 1, 0);
        var health = new HealthOutbox(rig.store);
        var source = new FakeHealthSource();
        var recorder = new Recorder(Uuid.v4(), rig.backend);
        recorder.attachHealth(new HealthCapture(recorder.uuid, source, rig.store, consent, health, rig.clock));
        var s = new CardioSession(CardioGoal.free("bike"), rig.clock, new MobilitySignals(rig.signals, new Settings(rig.store)), recorder, rig.journal, rig.outbox, null);
        s.begin();
        rig.go(s, 90);
        s.finish();
        s.answerEffort(null);
        Test.assert(s.save());
        Expect.equal(health.contains(s.uuid), on == 1);
        Expect.equal(source.reads > 0, on == 1);
        Expect.equal(rig.outbox.count(), 1);               // the session itself never waits for the consent
    }
    return true;
}

// ---- The weekday of the strength day (point "rest day") ----

(:test)
function onARestDayTheStartCardNamesTheDayOfTheNextTraining(logger as Logger) as Boolean {
    var rig = new CardioPlayRig();                         // today is a Saturday
    var german = HomeScreen.text(Rez.Strings.CardioBike).equals("Rad");
    var cases = [
        // weekday, last done, the word, which card comes first
        [null, null, german ? "Heute" : "Today", HomeStop.STOP_STRENGTH],
        [6, null, german ? "Heute" : "Today", HomeStop.STOP_STRENGTH],
        [6, "2026-11-07", german ? "Heute" : "Today", HomeStop.STOP_STRENGTH],
        [7, null, german ? "Morgen" : "Tomorrow", HomeStop.STOP_CARDIO],
        [4, null, german ? "Noch offen" : "Still open", HomeStop.STOP_STRENGTH],
        [4, "2026-11-12", german ? "Donnerstag" : "Thursday", HomeStop.STOP_CARDIO],
        [1, "2026-11-09", german ? "Montag" : "Monday", HomeStop.STOP_CARDIO],
        [6, "2026-11-14", german ? "Samstag" : "Saturday", HomeStop.STOP_CARDIO]
    ] as Array;
    var dc = LayoutRig.dc();
    for (var i = 0; i < cases.size(); i++) {
        var c = cases[i] as Array;
        rig.put(null);
        var dir = rig.run.plan.cache.directory() as Dictionary;
        var day = (dir["days"] as Array)[1] as Dictionary;
        if (c[0] != null) {
            day["wd"] = c[0];
        }
        if (c[1] != null) {
            day["ld"] = c[1];
        }
        Test.assert(rig.run.plan.cache.putDirectory(dir, rig.clock.now));
        var picker = new SessionPicker();
        var rows = rig.rows();
        Expect.equal(rows[0].kind, HomeStop.STOP_STRENGTH);
        var face = HomeCards.face(rows[0], rig.run.plan.sync, picker, 0, 0);
        var alone = i >= 4;                       // a long word stands alone
        Expect.equal(face.top[0], alone ? c[2] as String : (c[2] as String) + " · " + HomeScreen.text(Rez.Strings.CardStrength));
        Expect.equal(rig.selected().kind, c[3] as Object or Null);
        Instrument.draw(dc, face);
    }
    // saved on this watch a moment ago: the server's word is not needed
    rig.put(null);
    var loaded = rig.run.plan.cache.directory() as Dictionary;
    var saturday = (loaded["days"] as Array)[1] as Dictionary;
    saturday["wd"] = 6;
    Expect.equal(StrengthDay.due(saturday, 20771, 20771), HomeStop.DUE_LATER);
    return true;
}

(:test)
function theNewCardTextsStayInsideTheRing(logger as Logger) as Boolean {
    var dc = LayoutRig.dc();
    // the free width of the round display at the height of the first line of a card (260 px grid: 122 radius, line at
    // 54 with a title and at 68 without; half a line of text above it)
    var half = dc.getFontHeight(Graphics.FONT_TINY) * 130 / dc.getWidth();
    var strength = HomeScreen.text(Rez.Strings.CardStrength);
    var texts = [] as Array<String>;
    for (var wd = 1; wd <= 7; wd++) {
        texts.add(HomeScreen.text(StrengthDay.name(wd)));
    }
    texts.add(HomeScreen.text(Rez.Strings.DayOpen));
    texts.add(HomeScreen.text(Rez.Strings.DayTomorrow) + " · " + strength);
    texts.add(HomeScreen.text(Rez.Strings.CardioAfter));
    texts.add(HomeScreen.text(Rez.Strings.CardioWeekHead));
    texts.add(HomeScreen.text(Rez.Strings.CardioFree));
    for (var i = 0; i < texts.size(); i++) {
        var y = 130 - ((i < 9 ? 54 : 68) - half);
        var free = 2 * Math.sqrt(118 * 118 - y * y);
        var width = dc.getTextWidthInPixels(texts[i], Graphics.FONT_TINY) * 260 / dc.getWidth();
        logger.debug(texts[i] + ": " + width + " of " + free.toNumber());
        Test.assert(width <= free);
    }
    // the widest the hero of a cardio session gets (minutes up to 99:59, then hours)
    var hero = dc.getTextWidthInPixels("10:00", Instrument.heroFont()) * 260 / dc.getWidth();
    logger.debug("hero " + hero);
    Test.assert(hero <= 228);
    return true;
}
