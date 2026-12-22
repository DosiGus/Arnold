import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.Test;

// A full strength day (W5-04): 12 exercises with 5 sets each, four of them holds, every set adjusted before it is
// done (so the journal is as full as a long day makes it), the effort answered, the upload built and saved. Run in the
// memory build, alone with the app, against the same limits as the three hours of a run (ThreeHours).
(:test)
class StrengthMemRig {
    var clock as FakeClock;
    var store as MemoryStore;
    var journal as Journal;
    var session as TrainingSession;

    function initialize() {
        clock = new FakeClock();
        clock.now = 1700000000;
        store = TestAccount.store();
        journal = new Journal(store);
        var cat = [] as Array;
        var items = [] as Array;
        for (var i = 0; i < 12; i++) {
            cat.add({ "id" => "ex_" + i, "n" => "Übung Nummer " + i, "g" => 2500, "l" => { "b" => "total" }, "s" => [[5, i % 3 == 0 ? 30 : 8, 20000]] });
            var item = { "id" => "it_" + i, "c" => i, "r" => 60, "rr" => [6, 10], "h" => "Heute +2,5 kg", "l" => "Letztes Mal 8 · 8 · 7 · 7 · 6" };
            if (i % 3 == 0) {
                item["hs"] = 30;
            }
            items.add(item);
        }
        var day = { "api_version" => 1, "min_app_version" => "1.0.0", "p" => "plv_1", "id" => "d1", "n" => "Ganzkörper", "cat" => cat, "items" => items };
        session = TrainingSession.start(day, journal, clock, new QuietSignals());
        session.attachRecorder(new Recorder("u_strength", new QuietBackend()));
    }

    function go(seconds as Number) as Void {
        for (var i = 0; i < seconds; i++) {
            clock.now++;
            session.tick();
        }
    }

    // All sets: an adjust (a journal event) before the set; a hold counts down, a set is confirmed; the rests pass.
    // Returns the highest memory seen on the way.
    function run(peak as Number) as Number {
        var highest = peak;
        var guard = 0;
        while (!session.isFinished() && guard < 2000) {
            guard++;
            var state = session.state;
            if (state == TrainingSession.STATE_PREVIEW) {
                session.confirmPreview();
            } else if (state == TrainingSession.STATE_SET) {
                var planned = session.currentSet() as PlannedSet;
                session.adjustSet(planned.reps as Number, 20000, false);
                SetScreen.face(session, 120, 0);
                if (session.isHoldSet()) {
                    session.startHold();
                    go(10);
                    SetScreen.face(session, 120, 0);
                    go(20);
                } else {
                    session.confirmSet();
                }
            } else {
                session.endRest();
            }
            var used = System.getSystemStats().usedMemory;
            highest = used > highest ? used : highest;
        }
        return highest;
    }
}

(:test)
function aFullStrengthDayWithAFullJournalStaysWithinTheMemory(logger as Logger) as Boolean {
    var dc = MemoryDisplay.dc();
    var baseline = System.getSystemStats().usedMemory;
    var rig = new StrengthMemRig();
    logger.debug("strength: after the rig " + System.getSystemStats().usedMemory);
    var peak = rig.run(baseline);
    logger.debug("strength: after the day " + System.getSystemStats().usedMemory + " peak " + peak + " events " + rig.session.events.size());
    Test.assert(rig.session.isFinished());
    Test.assertEqual(rig.session.setsDone(), 60);
    Test.assert(rig.session.events.size() >= 120);       // an adjust and a set for each of the 60 sets
    rig.session.answerEffort(7);
    var body = WorkoutUpload.build(rig.session, rig.clock.now);
    Test.assertEqual((body["exercises"] as Array).size(), 12);
    Test.assertEqual(body["srpe"] as Number, 7);
    var held = ((body["exercises"] as Array)[0] as Dictionary)["sets"] as Array;
    Test.assertEqual((held[0] as Dictionary)["d"] as Number, 30);
    logger.debug("strength: after the upload " + System.getSystemStats().usedMemory);
    Test.assert(rig.session.save(new Outbox(rig.store)));
    logger.debug("strength: after saving " + System.getSystemStats().usedMemory);
    SummaryScreen.workoutFace(rig.session, "x");
    EffortScreen.lines(dc, rig.session, new EffortFlow());
    peak = System.getSystemStats().usedMemory > peak ? System.getSystemStats().usedMemory : peak;
    // the journal still reads after all of it was written
    var again = rig.journal.events(rig.session.uuid);
    Test.assert(again.size() >= 121);
    var limit = ThreeHours.LIMIT;
    logger.debug("strength: peak " + peak + " of " + limit + " (before " + baseline + ")");
    // A strength day keeps its events, the request and the saved copy in memory (the test's store is memory too, so it
    // counts what the watch's storage would not): 120 events, 12 exercises with 60 sets. What counts is the 90 % peak;
    // the growth only guards against a leak of its own.
    Test.assertMessage(peak - baseline < limit * 40 / 100, "grew by " + (peak - baseline));
    Test.assertMessage(peak * 100 / limit < ThreeHours.PEAK_PERCENT, "peak " + peak);
    return true;
}
